import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises'
import type { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import {
  ComponentId, ComponentManifest, STUDIO_FILES, STUDIO_FILE_BYTES, STUDIO_IMPORT_BYTES, STUDIO_PACKAGE_BYTES,
  StudioCreate, StudioExportFile, StudioFileCreate, StudioFileRename, StudioFileTarget, StudioFileWrite, StudioImport, StudioTarget,
  type StudioEncoding, type StudioFileContent, type StudioFileInfo, type StudioImportPreview, type StudioPackage
} from '../../../packages/protocol/components'
import { loadInstalledPackage, readContained, types } from './packages'

const MANIFEST = 'component.json'
const BINARY = new Set(['.png', '.jpg', '.webp', '.woff2'])
// Windows device names, with or without an extension (con.js opens the console on Windows).
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const fail = (code: string): never => { throw new Error(code) }

// A flat name the studio may write (§6.4 §11, plan decisions 7 and 8): component.json, or a name the host serves
// (packages.ts types, the extension case included), with no folder, traversal, absolute path, control character,
// Windows device name, __sdk prefix (the SDK's own paths) or case variant of component.json.
export function studioFileName(name: unknown): string {
  if (typeof name !== 'string' || name.length < 1 || name.length > 128) return fail('component_forbidden')
  if (name === MANIFEST) return name
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(name) || name.includes('..')) return fail('component_forbidden')
  if (name.toLowerCase().startsWith('__sdk') || name.toLowerCase() === MANIFEST) return fail('component_forbidden')
  if (RESERVED.test(name.split('.')[0])) return fail('component_forbidden')
  if (!Object.hasOwn(types, path.extname(name))) return fail('component_forbidden')
  return name
}
export const studioFileKind = (name: string) => BINARY.has(path.extname(name)) ? 'binary' as const : 'text' as const

// Strict base64: canonical padding, no whitespace or URL alphabet, and the decoded bytes encode back to the same text.
export function strictBase64(data: string, limit = STUDIO_FILE_BYTES): Buffer {
  if (data.length > Math.ceil(limit / 3) * 4) return fail('component_limit_exceeded')
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return fail('component_import_invalid')
  const bytes = Buffer.from(data, 'base64')
  if (bytes.toString('base64') !== data) return fail('component_import_invalid')
  return bytes
}
function decode(name: string, encoding: StudioEncoding, data: string): Buffer {
  if (encoding === 'base64') return strictBase64(data)
  // utf8 only for text: a binary as utf8 would be lossy.
  if (studioFileKind(name) === 'binary') return fail('component_import_invalid')
  if (data.length > STUDIO_FILE_BYTES) return fail('component_limit_exceeded')
  return Buffer.from(data, 'utf8')
}
function encode(name: string, data: Buffer): { encoding: StudioEncoding, data: string } {
  if (studioFileKind(name) === 'text') {
    try { return { encoding: 'utf8', data: new TextDecoder('utf-8', { fatal: true }).decode(data) } } catch { /* Not utf-8: base64. */ }
  }
  return { encoding: 'base64', data: data.toString('base64') }
}
// The package quotas, checked on every write and on every installation (import, create, duplicate), and on the
// preview's effective view (disk plus draft, B1).
export function quota(files: { name: string, bytes: number }[]) {
  if (files.length > STUDIO_FILES) fail('component_limit_exceeded')
  if (files.some(file => file.bytes > STUDIO_FILE_BYTES)) fail('component_limit_exceeded')
  if (files.reduce((total, file) => total + file.bytes, 0) > STUDIO_PACKAGE_BYTES) fail('component_limit_exceeded')
}
// A package's valid flat files (anything else, a folder, a link or a name the host would not serve, is ignored).
export async function packageFiles(root: string): Promise<StudioFileInfo[]> {
  const result: StudioFileInfo[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    try { studioFileName(entry.name) } catch { continue }
    const stat = await lstat(path.join(root, entry.name))
    if (stat.isFile()) result.push({ name: entry.name, bytes: stat.size, kind: studioFileKind(entry.name) })
  }
  return result.sort((a, b) => a.name === MANIFEST ? -1 : b.name === MANIFEST ? 1 : a.name.localeCompare(b.name))
}
const parse = <T>(schema: { safeParse(value: unknown): { success: true, data: T } | { success: false } }, value: unknown): T => {
  const result = schema.safeParse(value)
  return result.success ? result.data : fail('component_protocol_invalid')
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

// Every decision and credential profile of a component, all hashes and workspaces: a new package under an id (import,
// create, duplicate, delete) must not inherit them, since swapping only the JS/HTML keeps the manifest's hash. Settings
// and secrets stay: they are the user's values, not authorizations.
// Both tables or neither (a savepoint, so it also nests in a caller's transaction).
export function forgetComponentGrants(db: DatabaseSync, componentId: string) {
  ComponentId.parse(componentId)
  db.exec('SAVEPOINT studio_forget')
  try {
    db.prepare('DELETE FROM component_action_grants WHERE component_id=?').run(componentId)
    db.prepare('DELETE FROM component_action_intents WHERE component_id=?').run(componentId)
    db.prepare('DELETE FROM component_decisions WHERE component_id=?').run(componentId)
    db.prepare('DELETE FROM component_credential_profiles WHERE component_id=?').run(componentId)
    db.exec('RELEASE studio_forget')
  } catch (error) {
    db.exec('ROLLBACK TO studio_forget')
    db.exec('RELEASE studio_forget')
    throw error
  }
}

// Reservations of a component across a studio transaction (import, create, duplicate, delete). A reservation takes a
// ticket before it reads the package and is valid only if no transaction began or ended since and none is running;
// while one runs, no reservation starts. hold() ends the live instances (invalidate) and the returned release bumps
// the generation again, so a reservation that read the package mid-swap is refused too.
export class ComponentReservationGate {
  private generations = new Map<string, number>()
  private held = new Map<string, number>()
  constructor(private invalidate: (componentId: string) => void) {}
  private bump(componentId: string) { this.generations.set(componentId, (this.generations.get(componentId) ?? 0) + 1) }
  ticket(componentId: string) {
    if (this.held.has(componentId)) throw new Error('component_document_changed')
    return this.generations.get(componentId) ?? 0
  }
  valid(componentId: string, ticket: number) {
    return !this.held.has(componentId) && (this.generations.get(componentId) ?? 0) === ticket
  }
  hold(componentId: string) {
    this.held.set(componentId, (this.held.get(componentId) ?? 0) + 1)
    this.bump(componentId)
    this.invalidate(componentId)
    let released = false
    return () => {
      if (released) return
      released = true
      this.bump(componentId)
      const count = (this.held.get(componentId) ?? 1) - 1
      if (count > 0) this.held.set(componentId, count)
      else this.held.delete(componentId)
      // Nothing could reserve meanwhile; a second sweep costs nothing.
      this.invalidate(componentId)
    }
  }
}

export type StudioDeps = {
  // <userData>/components: the only folder the studio writes.
  directory: string
  // The factory packages (read only); they always win an id.
  factory?: string
  // The Olá template (factory/hello by default).
  template?: string
  // Blocks the component's reservations and ends its live instances until the returned release (a
  // ComponentReservationGate); called before a swap or a delete.
  hold: (componentId: string) => () => void
  // forgetComponentGrants on the store's database (atomic: both tables or neither).
  forget: (componentId: string) => void
  // Tests: a rename that fails on purpose.
  rename?: typeof rename
}
type Source = { root: string, readonly: boolean }

// The studio's backend (§6.4 §11): files of the user's packages, the template, duplicate, export and import. One
// operation at a time (the quotas are read and then written). Writes are atomic (a temp file in the staging folder,
// then a rename); installations are staged in full and swapped, with rollback.
export class ComponentStudio {
  private queue: Promise<unknown> = Promise.resolve()
  constructor(private deps: StudioDeps) {}
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => {})
    return next
  }
  private async rename(from: string, to: string) {
    const move = this.deps.rename ?? rename
    for (let attempt = 0; ; attempt++) {
      try { return await move(from, to) } catch (error) {
        // Windows: a reader (the protocol, the watcher, an antivirus) can hold the file for a moment.
        if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        await new Promise(resolve => setTimeout(resolve, 40 * (attempt + 1)))
      }
    }
  }
  private async factoryHas(id: string) {
    if (!this.deps.factory) return false
    try { await lstat(path.join(this.deps.factory, id)); return true } catch (error) { if (missing(error)) return false; throw error }
  }
  private async staging() {
    await mkdir(this.deps.directory, { recursive: true })
    const staging = path.join(this.deps.directory, '.staging')
    await mkdir(staging, { recursive: true })
    if ((await lstat(this.deps.directory)).isSymbolicLink() || (await lstat(staging)).isSymbolicLink()) fail('component_forbidden')
    return staging
  }
  // A plain folder (never a link), else component_not_found.
  private async folder(base: string, id: string) {
    const root = path.join(base, id)
    try {
      if ((await lstat(base)).isSymbolicLink()) fail('component_forbidden')
      const stat = await lstat(root)
      if (stat.isSymbolicLink()) fail('component_forbidden')
      if (!stat.isDirectory()) fail('component_not_found')
    } catch (error) {
      if (missing(error)) fail('component_not_found')
      throw error
    }
    return root
  }
  private async source(componentId: unknown): Promise<Source> {
    const id = parse(ComponentId, componentId)
    if (await this.factoryHas(id)) return { root: await this.folder(this.deps.factory!, id), readonly: true }
    return { root: await this.folder(this.deps.directory, id), readonly: false }
  }
  private async writable(componentId: unknown) {
    const source = await this.source(componentId)
    if (source.readonly) fail('component_readonly')
    return source.root
  }
  private async taken(id: string) {
    if (await this.factoryHas(id)) return true
    try { await lstat(path.join(this.deps.directory, id)); return true } catch (error) { if (missing(error)) return false; throw error }
  }
  // The package's valid flat files (anything else, a folder, a link or a name the host would not serve, is ignored).
  private async files(root: string): Promise<StudioFileInfo[]> {
    return packageFiles(root)
  }
  private async read(root: string, name: string) {
    return (await readContained(root, name, name === MANIFEST)).data
  }
  // Temp file in the staging folder (same volume), flushed, then renamed over the target.
  private async atomic(root: string, name: string, data: Buffer) {
    const temp = path.join(await this.staging(), `${randomUUID()}.tmp`)
    const handle = await open(temp, 'wx')
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally { await handle.close() }
    try {
      const target = path.join(root, name)
      try { if ((await lstat(target)).isSymbolicLink()) fail('component_forbidden') } catch (error) { if (!missing(error)) throw error }
      await this.rename(temp, target)
    } catch (error) {
      await rm(temp, { force: true })
      throw error
    }
  }
  // The quotas with one file added or replaced (by name, case-insensitively).
  private async fits(root: string, name: string, bytes: number, replacing?: string) {
    const others = (await this.files(root)).filter(file => file.name.toLowerCase() !== (replacing ?? name).toLowerCase())
    quota([...others, { name, bytes }])
  }

  // Every public method is async: a malformed input rejects, never throws synchronously.
  async list(componentId: unknown) {
    return this.serial(async () => this.files((await this.source(componentId)).root))
  }
  async readFile(input: unknown) {
    const { componentId, name } = parse(StudioFileTarget, input)
    return this.serial(async (): Promise<StudioFileContent> => {
      const { root } = await this.source(componentId)
      const valid = studioFileName(name)
      const data = await this.read(root, valid).catch(error => { throw new Error(missing(error) ? 'component_not_found' : error.message) })
      return { name: valid, kind: studioFileKind(valid), ...encode(valid, data) }
    })
  }
  // An existing file (create makes new ones). component.json is saved as text even when it does not parse: the card
  // shows the manifest error, and the studio can still fix it.
  async writeFile(input: unknown) {
    const { componentId, name, encoding, data } = parse(StudioFileWrite, input)
    return this.serial(async () => {
      const root = await this.writable(componentId), valid = studioFileName(name), bytes = decode(valid, encoding, data)
      if (!(await this.files(root)).some(file => file.name === valid)) fail('component_not_found')
      await this.fits(root, valid, bytes.length)
      await this.atomic(root, valid, bytes)
      return { name: valid, bytes: bytes.length, kind: studioFileKind(valid) } satisfies StudioFileInfo
    })
  }
  async createFile(input: unknown) {
    const { componentId, name, encoding, data } = parse(StudioFileCreate, input)
    return this.serial(async () => {
      const root = await this.writable(componentId), valid = studioFileName(name), bytes = decode(valid, encoding, data)
      if (valid === MANIFEST) fail('component_exists')
      if (await this.collides(root, valid)) fail('component_exists')
      await this.fits(root, valid, bytes.length)
      await this.atomic(root, valid, bytes)
      return { name: valid, bytes: bytes.length, kind: studioFileKind(valid) } satisfies StudioFileInfo
    })
  }
  // Any entry with the same name in another case (also one the listing ignores): Windows would merge them.
  private async collides(root: string, name: string, except?: string) {
    return (await readdir(root)).some(entry => entry !== except && entry.toLowerCase() === name.toLowerCase())
  }
  async renameFile(input: unknown) {
    const { componentId, from, to } = parse(StudioFileRename, input)
    return this.serial(async () => {
      const root = await this.writable(componentId), source = studioFileName(from), target = studioFileName(to)
      if (source === MANIFEST || target === MANIFEST) fail('component_forbidden')
      const file = (await this.files(root)).find(each => each.name === source) ?? fail('component_not_found')
      if (source === target) return file
      // A change of case only is the same file.
      if (await this.collides(root, target, source)) fail('component_exists')
      await this.rename(path.join(root, source), path.join(root, target))
      return { name: target, bytes: file.bytes, kind: studioFileKind(target) } satisfies StudioFileInfo
    })
  }
  async deleteFile(input: unknown) {
    const { componentId, name } = parse(StudioFileTarget, input)
    return this.serial(async () => {
      const root = await this.writable(componentId), valid = studioFileName(name)
      if (valid === MANIFEST) fail('component_forbidden')
      if (!(await this.files(root)).some(file => file.name === valid)) fail('component_not_found')
      await rm(path.join(root, valid))
    })
  }

  // Stage the whole package (files plus the component.json the main writes from the manifest), then, with the
  // component's reservations held (its live instances ended, none can start, so no grant can be made meanwhile): the
  // id's decisions and credential profiles are forgotten first (atomic), and only then the old folder moves aside and
  // the staged one takes its place. The new files are never published while the old grants exist, whatever fails
  // after, a restart included: a failed reset changes nothing; a failed swap puts the old package back, without grants
  // (fail closed: the user authorizes again).
  private async install(manifest: ComponentManifest, files: Map<string, Buffer>, replace: boolean) {
    const json = manifestJson(manifest)
    quota([{ name: MANIFEST, bytes: json.length }, ...[...files].map(([name, data]) => ({ name, bytes: data.length }))])
    if (await this.factoryHas(manifest.id)) fail('component_readonly')
    const target = path.join(this.deps.directory, manifest.id), staging = await this.staging()
    const exists = await this.taken(manifest.id)
    if (exists && !replace) fail('component_exists')
    const staged = path.join(staging, randomUUID())
    try {
      await mkdir(staged)
      for (const [name, data] of files) await writeNew(path.join(staged, name), data)
      await writeNew(path.join(staged, MANIFEST), json)
    } catch (error) {
      await rm(staged, { recursive: true, force: true })
      throw error
    }
    const release = this.deps.hold(manifest.id)
    try {
      const old = exists ? path.join(staging, randomUUID()) : undefined
      try {
        this.deps.forget(manifest.id)
        if (old) await this.rename(target, old)
      } catch (error) {
        await rm(staged, { recursive: true, force: true })
        throw error
      }
      try {
        await this.rename(staged, target)
      } catch (error) {
        if (old) await this.rename(old, target).catch(() => {})
        await rm(staged, { recursive: true, force: true })
        throw error
      }
      if (old) await rm(old, { recursive: true, force: true }).catch(() => {})
      return { id: manifest.id, replaced: exists }
    } finally { release() }
  }
  // A package's files and manifest (factory or user), for duplicate and export; the manifest must be valid now.
  private async contents(componentId: unknown) {
    const id = parse(ComponentId, componentId)
    const pkg = await loadInstalledPackage(this.deps.directory, id, this.deps.factory).catch(() => fail('component_manifest_invalid'))
    const files = new Map<string, Buffer>()
    for (const file of await this.files(pkg.root)) if (file.name !== MANIFEST) files.set(file.name, await this.read(pkg.root, file.name))
    return { manifest: pkg.manifest, files }
  }

  // A new package from the Olá template, under an id that is valid and free (also of the factory's ids).
  async create(input: unknown) {
    const { id, name } = parse(StudioCreate, input)
    return this.serial(async () => {
      if (await this.taken(id)) fail('component_exists')
      const template = this.deps.template ?? (this.deps.factory ? path.join(this.deps.factory, 'hello') : fail('component_not_found'))
      const parent = path.dirname(template), templateId = path.basename(template)
      const { manifest: { origin: _origin, ...manifest }, files } = await this.contentsAt(parent, templateId)
      // A new component, not a copy: no origin (decision 3).
      return this.install(ComponentManifest.parse({ ...manifest, id, name }), files, false)
    })
  }
  private async contentsAt(base: string, id: string) {
    const root = await this.folder(base, id)
    const manifest = ComponentManifest.parse(JSON.parse((await this.read(root, MANIFEST)).toString('utf8')))
    const files = new Map<string, Buffer>()
    for (const file of await this.files(root)) if (file.name !== MANIFEST) files.set(file.name, await this.read(root, file.name))
    return { manifest, files }
  }
  // The editable copy of a package (a factory one above all): <id>-copy, then <id>-copy-2, and so on, in the user's
  // folder. Cards keep the original. origin (v1.4, decision 3): the factory id the copy descends from (the factory
  // package itself, or the origin a copy of a copy carries); a user package with none gives none.
  async duplicate(componentId: unknown) {
    return this.serial(async () => {
      const { manifest: { origin: carried, ...manifest }, files } = await this.contents(componentId)
      const origin = await this.factoryHas(manifest.id) ? manifest.id : carried
      let id: string | undefined
      for (let n = 1; n <= 99 && !id; n++) {
        const candidate = `${manifest.id}-copy${n === 1 ? '' : `-${n}`}`
        if (ComponentId.safeParse(candidate).success && !(await this.taken(candidate))) id = candidate
      }
      if (!id) fail('component_exists')
      const name = `${manifest.name} (cópia)`.slice(0, 80)
      return this.install(ComponentManifest.parse({ ...manifest, id, name, ...(origin ? { origin } : {}) }), files, false)
    })
  }
  // The share file: the manifest and the files, never component.json, settings, secrets or decisions.
  async export(componentId: unknown) {
    return this.serial(async () => {
      const { manifest, files } = await this.contents(componentId)
      const out: StudioPackage = { format: 'stcore-component', version: 1, manifest, files: {} }
      for (const [name, data] of files) out.files[name] = encode(name, data)
      return JSON.stringify(out)
    })
  }
  // The raw text, checked in full: size before parsing, the format, the manifest (the only authority), every name
  // (from the raw keys, so __proto__ cannot hide one), case collisions, strict base64, quotas, an index.html.
  private parsePackage(text: unknown) {
    if (typeof text !== 'string') return fail('component_protocol_invalid')
    if (text.length > STUDIO_IMPORT_BYTES || Buffer.byteLength(text, 'utf8') > STUDIO_IMPORT_BYTES) return fail('component_limit_exceeded')
    let raw: unknown
    try { raw = JSON.parse(text) } catch { return fail('component_import_invalid') }
    const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    if (!object(raw) || raw.format !== 'stcore-component' || raw.version !== 1 || !object(raw.files)) return fail('component_import_invalid')
    if (Object.keys(raw).some(key => !['format', 'version', 'manifest', 'files'].includes(key))) return fail('component_import_invalid')
    const manifest = ComponentManifest.safeParse(raw.manifest)
    if (!manifest.success) return fail('component_manifest_invalid')
    const entries = Object.entries(raw.files)
    if (entries.length >= STUDIO_FILES) return fail('component_limit_exceeded')
    const files = new Map<string, Buffer>(), names = new Set<string>()
    for (const [name, value] of entries) {
      const valid = studioFileName(name)
      if (valid === MANIFEST) return fail('component_import_invalid')
      if (names.has(valid.toLowerCase())) return fail('component_import_invalid')
      names.add(valid.toLowerCase())
      const file = StudioExportFile.safeParse(value)
      if (!file.success) return fail('component_import_invalid')
      files.set(valid, decode(valid, file.data.encoding, file.data.data))
    }
    if (!files.has('index.html')) return fail('component_import_invalid')
    // C1 (decision 3): an imported package never brings provenance; only studio:duplicate writes origin, so a package
    // from elsewhere cannot present itself as a copy of a factory component.
    const { origin: droppedOrigin, ...kept } = manifest.data
    const installed = ComponentManifest.parse(kept)
    // The component.json the main will write counts too (install checks the same).
    quota([{ name: MANIFEST, bytes: manifestJson(installed).length }, ...[...files].map(([name, data]) => ({ name, bytes: data.length }))])
    return { manifest: installed, files, droppedOrigin }
  }
  // The review before installing: nothing is written.
  async inspect(text: unknown) {
    return this.serial(async (): Promise<StudioImportPreview> => {
      const { manifest, files, droppedOrigin } = this.parsePackage(text)
      if (await this.factoryHas(manifest.id)) fail('component_readonly')
      return { manifest, files: [...files].map(([name, data]) => ({ name, bytes: data.length })), replaces: await this.taken(manifest.id), ...(droppedOrigin ? { droppedOrigin } : {}) }
    })
  }
  async import(input: unknown) {
    const { text, replace } = parse(StudioImport, input)
    return this.serial(async () => {
      const { manifest, files } = this.parsePackage(text)
      return this.install(manifest, files, replace)
    })
  }
  // A user package (never a factory one): instances ended, the folder moved aside and removed, its grants forgotten.
  async delete(componentId: unknown) {
    return this.serial(async () => {
      const id = parse(ComponentId, componentId)
      const root = await this.writable(id), staging = await this.staging()
      const release = this.deps.hold(id)
      try {
        // Grants first (atomic): a failed reset leaves everything as it was; a failed move leaves the package without
        // grants (fail closed). A later package under this id never finds them.
        this.deps.forget(id)
        const old = path.join(staging, randomUUID())
        await this.rename(root, old)
        await rm(old, { recursive: true, force: true }).catch(() => {})
      } finally { release() }
    })
  }
}
const manifestJson = (manifest: ComponentManifest) => Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
async function writeNew(filename: string, data: Buffer) {
  const handle = await open(filename, 'wx')
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally { await handle.close() }
}

const studioGuard = (closed: () => boolean) => <A extends unknown[], R>(run: (...args: A) => Promise<R>) => async (...args: A) => {
  if (closed()) fail('component_shutdown')
  try { return await run(...args) } catch (error) {
    const message = error instanceof Error && /^component_[a-z_]+$/.test(error.message) ? error.message : 'component_studio_failed'
    throw new Error(message)
  }
}

// The studio's native file dialogs (plan T7), main frame only: the renderer never names a path nor hands main bytes to
// write. Export saves the component's share file where the user chose; import-open reads the one file the user
// picked, refused above the raw import limit before reading (inspect checks it again on the text). null: canceled.
export type StudioDialogs = {
  save(defaultName: string): Promise<string | null>
  open(): Promise<string | null>
  size(filename: string): Promise<number>
  read(filename: string): Promise<string>
  write(filename: string, text: string): Promise<void>
}
export function studioDialogHandlers(studio: Pick<ComponentStudio, 'export'>, dialogs: StudioDialogs, closed: () => boolean) {
  const guard = studioGuard(closed)
  return {
    'studio:export-save': guard(async (input: unknown) => {
      const { componentId } = parse(StudioTarget, input)
      const text = await studio.export(componentId)
      const filename = await dialogs.save(`${componentId}.stcore-component.json`)
      if (!filename) return { saved: false }
      try { await dialogs.write(filename, text) } catch { fail('component_file_failed') }
      return { saved: true }
    }),
    'studio:import-open': guard(async () => {
      const filename = await dialogs.open()
      if (!filename) return null
      let bytes: number
      try { bytes = await dialogs.size(filename) } catch { return fail('component_file_failed') }
      if (bytes > STUDIO_IMPORT_BYTES) fail('component_limit_exceeded')
      let text: string
      try { text = await dialogs.read(filename) } catch { return fail('component_file_failed') }
      // A BOM (Notepad's UTF-8) is not JSON.
      return { name: path.basename(filename), text: text.replace(/^﻿/, '') }
    })
  }
}

// The studio's IPC (main frame only, core.handle). Every error is a closed code.
export function studioHandlers(studio: ComponentStudio, closed: () => boolean) {
  const guard = studioGuard(closed)
  return {
    'studio:files-list': guard((input: unknown) => studio.list(parse(StudioTarget, input).componentId)),
    'studio:file-read': guard((input: unknown) => studio.readFile(input)),
    'studio:file-write': guard((input: unknown) => studio.writeFile(input)),
    'studio:file-create': guard((input: unknown) => studio.createFile(input)),
    'studio:file-rename': guard((input: unknown) => studio.renameFile(input)),
    'studio:file-delete': guard((input: unknown) => studio.deleteFile(input)),
    'studio:duplicate': guard((input: unknown) => studio.duplicate(parse(StudioTarget, input).componentId)),
    'studio:create': guard((input: unknown) => studio.create(input)),
    'studio:export': guard((input: unknown) => studio.export(parse(StudioTarget, input).componentId)),
    'studio:import-inspect': guard((input: unknown) => studio.inspect(parse(StudioImport.pick({ text: true }), input).text)),
    'studio:import': guard((input: unknown) => studio.import(input)),
    'studio:delete': guard((input: unknown) => studio.delete(parse(StudioTarget, input).componentId))
  }
}
