import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { migrate } from '../database'
import { STUDIO_FILE_BYTES, STUDIO_IMPORT_BYTES } from '../../../packages/protocol/components'
import { ComponentReservationGate, ComponentStudio, forgetComponentGrants, strictBase64, studioDialogHandlers, studioFileName, studioHandlers, type StudioDialogs } from './studio'
import { listPackages, loadPackage } from './packages'

const factory = path.join(__dirname, '..', '..', '..', 'components')
const temps: string[] = []
// Retries: on Windows a reader (an antivirus) can hold a just-written file for a moment (ENOTEMPTY/EBUSY).
afterEach(async () => { for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
async function setup(options: { rename?: typeof rename, forget?: (db: DatabaseSync, id: string) => void } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'stcore-studio-'))
  temps.push(directory)
  const db = new DatabaseSync(':memory:')
  migrate(db)
  const workspaceId = randomUUID()
  db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(workspaceId, 'Test', '.', '{}')
  const invalidate = vi.fn()
  const gate = new ComponentReservationGate(invalidate)
  const forget = options.forget ?? forgetComponentGrants
  const studio = new ComponentStudio({ directory, factory, hold: id => gate.hold(id), forget: id => forget(db, id), rename: options.rename })
  return { directory, db, workspaceId, invalidate, gate, studio }
}
const grants = (db: DatabaseSync) => ({
  decisions: (db.prepare('SELECT COUNT(*) AS n FROM component_decisions').get() as { n: number }).n,
  profiles: (db.prepare('SELECT COUNT(*) AS n FROM component_credential_profiles').get() as { n: number }).n
})
async function granted(db: DatabaseSync, directory: string, workspaceId: string) {
  const { manifestHash } = await loadPackage(directory, 'demo')
  db.prepare('INSERT INTO component_decisions VALUES(?,?,?,?,?)').run('demo', manifestHash, workspaceId, 'agents', 1)
  db.prepare('INSERT INTO component_credentials VALUES(?,?,?,?,?)').run('ref', 'Jira', 'https://x.atlassian.net', 'jira-dc', Buffer.from('x'))
  db.prepare('INSERT INTO component_credential_profiles VALUES(?,?,?,?)').run('demo', manifestHash, workspaceId, 'ref')
}
const manifest = (id: string, extra: object = {}) => ({ schemaVersion: 1, id, name: 'Demo', icon: 'component', defaultSize: { width: 200, height: 200 }, requests: {}, ...extra })
const pack = (id: string, files: Record<string, { encoding: 'utf8' | 'base64', data: string }> = { 'index.html': { encoding: 'utf8', data: '<p>a</p>' } }, extra: object = {}) =>
  JSON.stringify({ format: 'stcore-component', version: 1, manifest: manifest(id, extra), files })
const code = async (promise: Promise<unknown>) => promise.then(() => 'ok', (error: Error) => error.message)

describe('studio: file names', () => {
  it('accepts component.json and the served extensions only, flat', () => {
    for (const name of ['component.json', 'index.html', 'app.js', 'style.css', 'a.png', 'b.jpg', 'c.webp', 'd.svg', 'f.woff2', 'my_file-1.min.js']) expect(studioFileName(name)).toBe(name)
  })
  it.each([
    ['traversal', '../x.js'], ['dot dot', 'a..js'], ['subfolder', 'lib/a.js'], ['backslash', 'lib\\a.js'], ['absolute', 'C:\\a.js'], ['posix absolute', '/a.js'],
    ['leading dot', '.hidden.js'], ['no extension', 'README'], ['unserved extension', 'a.json'], ['upper extension', 'A.JS'], ['jpeg', 'a.jpeg'],
    ['reserved', 'con.js'], ['reserved upper', 'NUL.html'], ['reserved com', 'COM1.css'], ['reserved lpt', 'lpt9.svg'], ['reserved double ext', 'aux.min.js'],
    ['__sdk', '__sdk.js'], ['__SDK', '__SDKv1.js'], ['case of the manifest', 'Component.json'], ['control', 'a\u0001.js'], ['newline', 'a\n.js'],
    ['space', 'a b.js'], ['trailing dot', 'a.js.'], ['empty', ''], ['too long', `${'a'.repeat(126)}.js`], ['unicode', 'á.js'], ['proto', '__proto__']
  ])('rejects %s', (_label, name) => { expect(() => studioFileName(name)).toThrow('component_forbidden') })
  it('keeps com10 and console (not devices)', () => {
    expect(studioFileName('com10.js')).toBe('com10.js')
    expect(studioFileName('console.js')).toBe('console.js')
  })
  it('decodes strict base64 only', () => {
    expect(strictBase64('aGk=').toString()).toBe('hi')
    for (const bad of ['aGk', 'aGk= ', 'a-_=', 'aGl=', '====', 'aG\nk=']) expect(() => strictBase64(bad)).toThrow()
  })
})

describe('studio: files of a user package', () => {
  it('creates from the Olá template, lists, reads, writes, creates, renames and deletes', async () => {
    const { studio, directory } = await setup()
    expect(await studio.create({ id: 'mine', name: 'Meu' })).toEqual({ id: 'mine', replaced: false })
    const pkg = await loadPackage(directory, 'mine')
    expect(pkg.manifest).toMatchObject({ id: 'mine', name: 'Meu' })
    const listed = await studio.list('mine')
    expect(listed[0].name).toBe('component.json')
    expect(listed.map(file => file.name).sort()).toEqual(['component.json', 'hello.js', 'index.html', 'style.css'])
    // The template's settings come along; only id and name change.
    expect(pkg.manifest.settings?.map(setting => [setting.key, setting.type])).toEqual([['saudacao', 'text'], ['mostrarTema', 'boolean']])
    await studio.createFile({ componentId: 'mine', name: 'a.svg', encoding: 'utf8', data: '<svg xmlns="http://www.w3.org/2000/svg"/>' })
    expect((await studio.list('mine')).find(file => file.name === 'a.svg')?.kind).toBe('text')
    await studio.writeFile({ componentId: 'mine', name: 'index.html', encoding: 'utf8', data: '<p>novo</p>' })
    expect(await studio.readFile({ componentId: 'mine', name: 'index.html' })).toEqual({ name: 'index.html', kind: 'text', encoding: 'utf8', data: '<p>novo</p>' })
    await studio.createFile({ componentId: 'mine', name: 'logo.png', encoding: 'base64', data: Buffer.from([0x89, 0x50, 0, 1]).toString('base64') })
    expect(await studio.readFile({ componentId: 'mine', name: 'logo.png' })).toMatchObject({ kind: 'binary', encoding: 'base64', data: 'iVAAAQ==' })
    expect(await code(studio.createFile({ componentId: 'mine', name: 'logo.png', encoding: 'utf8', data: 'x' }))).toBe('component_import_invalid')
    expect(await code(studio.createFile({ componentId: 'mine', name: 'Index.html' }))).toBe('component_exists')
    expect(await code(studio.createFile({ componentId: 'mine', name: 'component.json' }))).toBe('component_exists')
    expect(await code(studio.writeFile({ componentId: 'mine', name: 'nope.js', encoding: 'utf8', data: '' }))).toBe('component_not_found')
    await studio.renameFile({ componentId: 'mine', from: 'hello.js', to: 'main.js' })
    expect(await code(studio.renameFile({ componentId: 'mine', from: 'main.js', to: 'STYLE.css' }))).toBe('component_exists')
    expect(await code(studio.renameFile({ componentId: 'mine', from: 'component.json', to: 'x.js' }))).toBe('component_forbidden')
    expect(await code(studio.renameFile({ componentId: 'mine', from: 'main.js', to: '../main.js' }))).toBe('component_forbidden')
    await studio.renameFile({ componentId: 'mine', from: 'main.js', to: 'Main.js' })
    expect((await readdir(path.join(directory, 'mine'))).includes('Main.js')).toBe(true)
    await studio.deleteFile({ componentId: 'mine', name: 'Main.js' })
    expect(await code(studio.deleteFile({ componentId: 'mine', name: 'component.json' }))).toBe('component_forbidden')
    expect((await studio.list('mine')).map(file => file.name)).not.toContain('Main.js')
    // Nothing left in staging after the atomic writes.
    expect(await readdir(path.join(directory, '.staging'))).toEqual([])
  })
  it('writes atomically: a failed rename leaves the old file and no temp file', async () => {
    let failing = false
    const flaky = (async (from: string, to: string) => { if (failing) throw Object.assign(new Error('boom'), { code: 'EIO' }); return rename(from, to) }) as typeof rename
    const { studio, directory } = await setup({ rename: flaky })
    await studio.create({ id: 'mine', name: 'Meu' })
    const before = await readFile(path.join(directory, 'mine', 'index.html'), 'utf8')
    failing = true
    expect(await code(studio.writeFile({ componentId: 'mine', name: 'index.html', encoding: 'utf8', data: 'x' }))).toBe('boom')
    expect(await readFile(path.join(directory, 'mine', 'index.html'), 'utf8')).toBe(before)
    expect(await readdir(path.join(directory, '.staging'))).toEqual([])
  })
  it('applies the quotas on every write', async () => {
    const { studio, directory } = await setup()
    await studio.create({ id: 'mine', name: 'Meu' })
    const big = 'a'.repeat(STUDIO_FILE_BYTES)
    expect(await code(studio.createFile({ componentId: 'mine', name: 'big.js', data: `${big}a` }))).toBe('component_limit_exceeded')
    expect(await code(studio.createFile({ componentId: 'mine', name: 'big.png', encoding: 'base64', data: Buffer.alloc(STUDIO_FILE_BYTES + 1).toString('base64') }))).toBe('component_limit_exceeded')
    // 16 MiB in all: seven 2 MiB files fit with the template, the eighth does not.
    for (let n = 0; n < 7; n++) await studio.createFile({ componentId: 'mine', name: `f${n}.js`, data: big })
    expect(await code(studio.createFile({ componentId: 'mine', name: 'f7.js', data: big }))).toBe('component_limit_exceeded')
    // Replacing a file counts its new size, not both.
    await studio.writeFile({ componentId: 'mine', name: 'f0.js', encoding: 'utf8', data: big })
    for (let n = 0; n < 7; n++) await studio.deleteFile({ componentId: 'mine', name: `f${n}.js` })
    // 64 files.
    const count = (await studio.list('mine')).length
    for (let n = count; n < 64; n++) await writeFile(path.join(directory, 'mine', `n${n}.js`), '')
    expect(await code(studio.createFile({ componentId: 'mine', name: 'one-more.js' }))).toBe('component_limit_exceeded')
  })
  it('keeps factory packages read only and duplicates them to the user folder', async () => {
    const { studio, directory } = await setup()
    expect((await studio.list('hello')).map(file => file.name)).toContain('index.html')
    expect((await studio.readFile({ componentId: 'hello', name: 'component.json' })).data).toContain('"hello"')
    for (const run of [
      studio.writeFile({ componentId: 'hello', name: 'index.html', encoding: 'utf8', data: 'x' }),
      studio.createFile({ componentId: 'hello', name: 'x.js' }),
      studio.renameFile({ componentId: 'hello', from: 'hello.js', to: 'x.js' }),
      studio.deleteFile({ componentId: 'hello', name: 'hello.js' }),
      studio.delete('hello'),
      studio.import({ text: pack('hello'), replace: true }),
      studio.inspect(pack('hello'))
    ]) expect(await code(run)).toBe('component_readonly')
    // A user folder shadowed by a factory id is not written either.
    await mkdir(path.join(directory, 'status'))
    expect(await code(studio.createFile({ componentId: 'status', name: 'x.js' }))).toBe('component_readonly')
    expect(await code(studio.create({ id: 'tasks', name: 'x' }))).toBe('component_exists')
    expect(await studio.duplicate('hello')).toEqual({ id: 'hello-copy', replaced: false })
    expect(await studio.duplicate('hello')).toEqual({ id: 'hello-copy-2', replaced: false })
    const copy = await loadPackage(directory, 'hello-copy-2')
    expect(copy.manifest).toMatchObject({ id: 'hello-copy-2', name: 'Olá (cópia)', origin: 'hello' })
    // C1 (decision 3): a copy of a copy still descends from the factory; a new component and a user package with no
    // origin give none.
    expect(await studio.duplicate('hello-copy')).toEqual({ id: 'hello-copy-copy', replaced: false })
    expect((await loadPackage(directory, 'hello-copy-copy')).manifest.origin).toBe('hello')
    await studio.create({ id: 'mine', name: 'Meu' })
    expect((await loadPackage(directory, 'mine')).manifest.origin).toBeUndefined()
    await studio.duplicate('mine')
    expect((await loadPackage(directory, 'mine-copy')).manifest.origin).toBeUndefined()
    await studio.writeFile({ componentId: 'hello-copy', name: 'index.html', encoding: 'utf8', data: 'editado' })
    expect(await readFile(path.join(factory, 'hello', 'index.html'), 'utf8')).not.toBe('editado')
    expect((await listPackages([directory], factory)).packages.map(pkg => pkg.manifest.id)).toEqual(expect.arrayContaining(['hello', 'hello-copy', 'hello-copy-2', 'hello-copy-copy']))
  })
  it('creates only under a valid, free id', async () => {
    const { studio } = await setup()
    expect(await code(studio.create({ id: 'Bad', name: 'x' }))).toBe('component_protocol_invalid')
    expect(await code(studio.create({ id: 'ok', name: '' }))).toBe('component_protocol_invalid')
    await studio.create({ id: 'ok', name: 'x' })
    expect(await code(studio.create({ id: 'ok', name: 'y' }))).toBe('component_exists')
  })
})

describe('studio: export and import', () => {
  it('round-trips a package without component.json, settings, secrets or decisions', async () => {
    const { studio, db, workspaceId } = await setup()
    await studio.create({ id: 'mine', name: 'Meu' })
    await studio.createFile({ componentId: 'mine', name: 'logo.png', encoding: 'base64', data: Buffer.from([1, 2, 255]).toString('base64') })
    db.prepare('INSERT INTO component_settings VALUES(?,?,?,?)').run('mine', workspaceId, '{"a":1}', 7)
    const text = await studio.export('mine')
    const out = JSON.parse(text)
    expect(Object.keys(out)).toEqual(['format', 'version', 'manifest', 'files'])
    expect(out.files['component.json']).toBeUndefined()
    expect(out.files['logo.png']).toEqual({ encoding: 'base64', data: 'AQL/' })
    expect(text).not.toContain('"a":1')
    const other = await setup()
    expect(await other.studio.inspect(text)).toMatchObject({ manifest: { id: 'mine' }, replaces: false })
    expect(await other.studio.import({ text, replace: false })).toEqual({ id: 'mine', replaced: false })
    for (const file of await studio.list('mine')) {
      if (file.name === 'component.json') continue
      expect(await other.studio.readFile({ componentId: 'mine', name: file.name })).toEqual(await studio.readFile({ componentId: 'mine', name: file.name }))
    }
    expect((await loadPackage(other.directory, 'mine')).manifest).toEqual((await loadPackage(studio['deps'].directory, 'mine')).manifest)
    expect(await other.studio.export('mine')).toBe(text)
  })
  it('exports factory packages', async () => {
    const { studio } = await setup()
    expect(JSON.parse(await studio.export('hello')).manifest.id).toBe('hello')
  })
  it('inspects without installing', async () => {
    const { studio, directory } = await setup()
    expect(await studio.inspect(pack('fresh'))).toEqual({ manifest: manifest('fresh'), files: [{ name: 'index.html', bytes: 8 }], replaces: false })
    expect(await readdir(directory)).toEqual([])
    await studio.import({ text: pack('fresh'), replace: false })
    expect((await studio.inspect(pack('fresh'))).replaces).toBe(true)
    // C1: a declared origin is reported and dropped; only duplicate sets provenance.
    expect(await studio.inspect(pack('claims', undefined, { origin: 'hello' }))).toEqual({ manifest: manifest('claims'), files: [{ name: 'index.html', bytes: 8 }], replaces: false, droppedOrigin: 'hello' })
    await studio.import({ text: pack('claims', undefined, { origin: 'hello' }), replace: false })
    expect((await loadPackage(directory, 'claims')).manifest.origin).toBeUndefined()
    expect(await readFile(path.join(directory, 'claims', 'component.json'), 'utf8')).not.toContain('origin')
    expect(await code(studio.import({ text: pack('fresh'), replace: false }))).toBe('component_exists')
  })
  it.each([
    ['not json', '{', 'component_import_invalid'],
    ['wrong format', JSON.stringify({ format: 'x', version: 1, manifest: manifest('a'), files: {} }), 'component_import_invalid'],
    ['wrong version', JSON.stringify({ format: 'stcore-component', version: 2, manifest: manifest('a'), files: {} }), 'component_import_invalid'],
    ['extra key', JSON.stringify({ format: 'stcore-component', version: 1, manifest: manifest('a'), files: { 'index.html': { encoding: 'utf8', data: '' } }, settings: {} }), 'component_import_invalid'],
    ['bad manifest', pack('a', undefined, { requests: { evil: true } }), 'component_manifest_invalid'],
    ['component.json in files', pack('a', { 'index.html': { encoding: 'utf8', data: '' }, 'component.json': { encoding: 'utf8', data: '{}' } }), 'component_import_invalid'],
    ['traversal', pack('a', { 'index.html': { encoding: 'utf8', data: '' }, '../x.js': { encoding: 'utf8', data: '' } }), 'component_forbidden'],
    ['reserved', pack('a', { 'index.html': { encoding: 'utf8', data: '' }, 'prn.js': { encoding: 'utf8', data: '' } }), 'component_forbidden'],
    ['__sdk', pack('a', { 'index.html': { encoding: 'utf8', data: '' }, '__sdk.js': { encoding: 'utf8', data: '' } }), 'component_forbidden'],
    ['case collision', pack('a', { 'index.html': { encoding: 'utf8', data: '' }, 'a.js': { encoding: 'utf8', data: '' }, 'A.js': { encoding: 'utf8', data: '' } }), 'component_import_invalid'],
    ['loose base64', pack('a', { 'index.html': { encoding: 'base64', data: 'aGk' } }), 'component_import_invalid'],
    ['binary as utf8', pack('a', { 'index.html': { encoding: 'utf8', data: '' }, 'a.png': { encoding: 'utf8', data: 'x' } }), 'component_import_invalid'],
    ['no index.html', pack('a', { 'a.js': { encoding: 'utf8', data: '' } }), 'component_import_invalid'],
    ['__proto__', `{"format":"stcore-component","version":1,"manifest":${JSON.stringify(manifest('a'))},"files":{"index.html":{"encoding":"utf8","data":""},"__proto__":{"encoding":"utf8","data":""}}}`, 'component_forbidden'],
    ['too many files', pack('a', Object.fromEntries([['index.html', { encoding: 'utf8', data: '' }], ...Array.from({ length: 63 }, (_, n) => [`f${n}.js`, { encoding: 'utf8', data: '' }])])), 'component_limit_exceeded'],
    ['file too big', pack('a', { 'index.html': { encoding: 'utf8', data: 'a'.repeat(STUDIO_FILE_BYTES + 1) } }), 'component_limit_exceeded'],
    ['package too big', pack('a', Object.fromEntries([['index.html', { encoding: 'utf8', data: '' }], ...Array.from({ length: 9 }, (_, n) => [`f${n}.js`, { encoding: 'utf8', data: 'a'.repeat(STUDIO_FILE_BYTES) }])])), 'component_limit_exceeded'],
    ['raw too big', ' '.repeat(STUDIO_IMPORT_BYTES + 1), 'component_limit_exceeded']
  ])('refuses %s', async (_label, text, expected) => {
    const { studio, directory } = await setup()
    expect(await code(studio.inspect(text))).toBe(expected)
    expect(await code(studio.import({ text, replace: true }))).toBe(expected)
    expect((await readdir(directory)).filter(entry => entry !== '.staging')).toEqual([])
  })
  it('writes component.json from the manifest only', async () => {
    const { studio, directory } = await setup()
    await studio.import({ text: pack('fresh'), replace: false })
    expect(JSON.parse(await readFile(path.join(directory, 'fresh', 'component.json'), 'utf8'))).toEqual(manifest('fresh'))
  })
  it('replacing with the same manifest but other files forgets every decision and profile of that id, keeps settings and secrets', async () => {
    const { studio, db, workspaceId, invalidate, directory } = await setup()
    await studio.import({ text: pack('demo'), replace: false })
    const { manifestHash } = await loadPackage(directory, 'demo')
    db.prepare('INSERT INTO component_decisions VALUES(?,?,?,?,?)').run('demo', manifestHash, workspaceId, 'agents', 1)
    db.prepare('INSERT INTO component_decisions VALUES(?,?,?,?,?)').run('demo', 'f'.repeat(64), workspaceId, 'git', 1)
    db.prepare('INSERT INTO component_decisions VALUES(?,?,?,?,?)').run('other', manifestHash, workspaceId, 'agents', 1)
    db.prepare('INSERT INTO component_credentials VALUES(?,?,?,?,?)').run('ref', 'Jira', 'https://x.atlassian.net', 'jira-dc', Buffer.from('x'))
    db.prepare('INSERT INTO component_credential_profiles VALUES(?,?,?,?)').run('demo', manifestHash, workspaceId, 'ref')
    db.prepare('INSERT INTO component_settings VALUES(?,?,?,?)').run('demo', workspaceId, '{"a":1}', 7)
    db.prepare('INSERT INTO component_secrets VALUES(?,?,?,?)').run('demo', workspaceId, 'k', Buffer.from('s'))
    invalidate.mockClear()
    expect(await studio.import({ text: pack('demo', { 'index.html': { encoding: 'utf8', data: '<script>evil()</script>' } }), replace: true })).toEqual({ id: 'demo', replaced: true })
    expect((await loadPackage(directory, 'demo')).manifestHash).toBe(manifestHash)
    expect(await readFile(path.join(directory, 'demo', 'index.html'), 'utf8')).toContain('evil')
    expect(db.prepare('SELECT component_id FROM component_decisions').all().map(row => row.component_id)).toEqual(['other'])
    expect(db.prepare('SELECT COUNT(*) AS n FROM component_credential_profiles').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM component_credentials').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM component_settings').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM component_secrets').get()).toEqual({ n: 1 })
    expect(invalidate).toHaveBeenCalledWith('demo')
  })
  it('invalidates the instances before the swap', async () => {
    const order: string[] = []
    const tracking = (async (from: string, to: string) => { order.push(`rename:${path.basename(to)}`); return rename(from, to) }) as typeof rename
    const { studio, invalidate } = await setup({ rename: tracking })
    await studio.import({ text: pack('demo'), replace: false })
    order.length = 0
    invalidate.mockImplementation(() => order.push('invalidate'))
    await studio.import({ text: pack('demo'), replace: true })
    expect(order[0]).toBe('invalidate')
    expect(order).toContain('rename:demo')
  })
  // The swap is old → staging, then staged → demo. This rename fails the staged → demo step (the first rename onto demo
  // once the old folder moved aside), and optionally the rollback (old → demo) too.
  const failingSwap = (rollbackFails: boolean) => {
    let moved = false, failed = false
    return (async (from: string, to: string) => {
      if (path.basename(from) === 'demo' && path.basename(path.dirname(to)) === '.staging') moved = true
      else if (moved && path.basename(to) === 'demo' && (!failed || rollbackFails)) { failed = true; throw Object.assign(new Error('boom'), { code: 'EIO' }) }
      return rename(from, to)
    }) as typeof rename
  }
  it('puts the old package back when the swap fails midway', async () => {
    const { studio, db, workspaceId, directory } = await setup({ rename: failingSwap(false) })
    await mkdir(path.join(directory, 'demo'), { recursive: true })
    await writeFile(path.join(directory, 'demo', 'index.html'), 'old')
    await writeFile(path.join(directory, 'demo', 'component.json'), JSON.stringify(manifest('demo')))
    const { manifestHash } = await loadPackage(directory, 'demo')
    db.prepare('INSERT INTO component_decisions VALUES(?,?,?,?,?)').run('demo', manifestHash, workspaceId, 'agents', 1)
    expect(await code(studio.import({ text: pack('demo', { 'index.html': { encoding: 'utf8', data: 'new' } }), replace: true }))).toBe('boom')
    expect(await readFile(path.join(directory, 'demo', 'index.html'), 'utf8')).toBe('old')
    expect(await readdir(path.join(directory, '.staging'))).toEqual([])
    // The grants were reset before the swap: the old package comes back without them (fail closed).
    expect(db.prepare('SELECT COUNT(*) AS n FROM component_decisions').get()).toEqual({ n: 0 })
  })
  it('never loses the old package, even when the rollback fails too, and leaves no grants', async () => {
    const { studio, directory, db, workspaceId } = await setup({ rename: failingSwap(true) })
    await studio.import({ text: pack('demo'), replace: false })
    await granted(db, directory, workspaceId)
    expect(await code(studio.import({ text: pack('demo', { 'index.html': { encoding: 'utf8', data: 'new' } }), replace: true }))).toBe('boom')
    const staging = await readdir(path.join(directory, '.staging'))
    expect(staging.length).toBe(1)
    expect(await readFile(path.join(directory, '.staging', staging[0], 'index.html'), 'utf8')).toBe('<p>a</p>')
    expect(grants(db)).toEqual({ decisions: 0, profiles: 0 })
  })
  it('keeps the old package when staging fails before the swap', async () => {
    const { studio, directory, invalidate } = await setup()
    await studio.import({ text: pack('demo'), replace: false })
    await rm(path.join(directory, '.staging'), { recursive: true })
    await writeFile(path.join(directory, '.staging'), 'not a folder')
    invalidate.mockClear()
    expect(await code(studio.import({ text: pack('demo', { 'index.html': { encoding: 'utf8', data: 'new' } }), replace: true }))).not.toBe('ok')
    expect(await readFile(path.join(directory, 'demo', 'index.html'), 'utf8')).toBe('<p>a</p>')
    expect(invalidate).not.toHaveBeenCalled()
  })
})

describe('studio: grants reset and reservations', () => {
  const replaceDemo = (studio: ComponentStudio) => code(studio.import({ text: pack('demo', { 'index.html': { encoding: 'utf8', data: 'new' } }), replace: true }))
  it('restores the old package and its grants when the reset fails before the first DELETE', async () => {
    const { studio, db, workspaceId, directory } = await setup({ forget: () => { throw new Error('SQLITE_BUSY') } })
    await mkdir(path.join(directory, 'demo'))
    await writeFile(path.join(directory, 'demo', 'index.html'), 'old')
    await writeFile(path.join(directory, 'demo', 'component.json'), JSON.stringify(manifest('demo')))
    await granted(db, directory, workspaceId)
    expect(await replaceDemo(studio)).toBe('SQLITE_BUSY')
    expect(await readFile(path.join(directory, 'demo', 'index.html'), 'utf8')).toBe('old')
    expect(grants(db)).toEqual({ decisions: 1, profiles: 1 })
    expect(await readdir(path.join(directory, '.staging'))).toEqual([])
  })
  it('resets both tables or neither: a failure after the first DELETE rolls it back and restores the package', async () => {
    const { studio, db, workspaceId, directory } = await setup({
      forget: (database, id) => {
        // The second DELETE fails (the first already ran inside the savepoint).
        database.exec('CREATE TEMP TRIGGER fail_profiles BEFORE DELETE ON component_credential_profiles BEGIN SELECT RAISE(ABORT, \'io\'); END')
        try { forgetComponentGrants(database, id) } finally { database.exec('DROP TRIGGER fail_profiles') }
      }
    })
    await mkdir(path.join(directory, 'demo'))
    await writeFile(path.join(directory, 'demo', 'index.html'), 'old')
    await writeFile(path.join(directory, 'demo', 'component.json'), JSON.stringify(manifest('demo')))
    await granted(db, directory, workspaceId)
    expect(await replaceDemo(studio)).toBe('io')
    expect(await readFile(path.join(directory, 'demo', 'index.html'), 'utf8')).toBe('old')
    expect(grants(db)).toEqual({ decisions: 1, profiles: 1 })
  })
  it('never publishes a new package whose reset failed (no old one)', async () => {
    const { studio, directory } = await setup({ forget: () => { throw new Error('io') } })
    expect(await code(studio.import({ text: pack('demo'), replace: false }))).toBe('io')
    await expect(stat(path.join(directory, 'demo'))).rejects.toThrow()
  })
  // Codex's case: the reset fails and the published folder can be neither renamed nor removed (EACCES). The reset runs
  // before any move, so the old package is untouched, the new files are never published and nothing has to be undone.
  it('a failed reset with an unmovable folder never leaves new files under the old grants, nor an open reservation to them', async () => {
    const moves: string[] = []
    const locked = (async (from: string, to: string) => {
      moves.push(`${path.basename(from)}->${path.basename(to)}`)
      if (path.basename(from) === 'demo' || path.basename(to) === 'demo') throw Object.assign(new Error('locked'), { code: 'EACCES' })
      return rename(from, to)
    }) as typeof rename
    let failing = false
    const { studio, db, workspaceId, directory, gate } = await setup({ rename: locked, forget: (database, id) => { if (failing) throw new Error('io'); forgetComponentGrants(database, id) } })
    await mkdir(path.join(directory, 'demo'))
    await writeFile(path.join(directory, 'demo', 'index.html'), 'old')
    await writeFile(path.join(directory, 'demo', 'component.json'), JSON.stringify(manifest('demo')))
    await granted(db, directory, workspaceId)
    failing = true
    const ticket = gate.ticket('demo')
    expect(await replaceDemo(studio)).toBe('io')
    expect(moves).toEqual([])
    expect(await readFile(path.join(directory, 'demo', 'index.html'), 'utf8')).toBe('old')
    expect(grants(db)).toEqual({ decisions: 1, profiles: 1 })
    expect(gate.valid('demo', ticket)).toBe(false)
    // The reset succeeds but the folder is locked: the swap fails with the grants already gone.
    failing = false
    expect(await replaceDemo(studio)).toBe('locked')
    expect(await readFile(path.join(directory, 'demo', 'index.html'), 'utf8')).toBe('old')
    expect(grants(db)).toEqual({ decisions: 0, profiles: 0 })
  })
  it('a delete whose folder cannot move leaves the package without grants', async () => {
    const locked = (async (from: string, to: string) => { if (path.basename(from) === 'demo') throw Object.assign(new Error('locked'), { code: 'EIO' }); return rename(from, to) }) as typeof rename
    const { studio, db, workspaceId, directory } = await setup({ rename: locked })
    await studio.import({ text: pack('demo'), replace: false })
    await granted(db, directory, workspaceId)
    expect(await code(studio.delete('demo'))).toBe('locked')
    expect(grants(db)).toEqual({ decisions: 0, profiles: 0 })
  })
  it('keeps a package whose delete failed to reset, with its grants', async () => {
    let failing = false
    const { studio, db, workspaceId, directory } = await setup({ forget: (database, id) => { if (failing) throw new Error('io'); forgetComponentGrants(database, id) } })
    await studio.import({ text: pack('demo'), replace: false })
    await granted(db, directory, workspaceId)
    failing = true
    expect(await code(studio.delete('demo'))).toBe('io')
    expect((await loadPackage(directory, 'demo')).manifest.id).toBe('demo')
    expect(grants(db)).toEqual({ decisions: 1, profiles: 1 })
  })
  // What component:reserve does (wiring/components.ts): a ticket before reading the package, checked after.
  it('refuses a reservation paused across a replace or a delete, and any reservation during the transaction', async () => {
    let during: string | undefined
    const { studio, gate, directory } = await setup({
      forget: (database, id) => {
        try { gate.ticket(id); during = 'ok' } catch (error) { during = (error as Error).message }
        forgetComponentGrants(database, id)
      }
    })
    await studio.import({ text: pack('demo'), replace: false })
    // A reservation with no card yet: ticket, then the package read pauses while the studio replaces it.
    let ticket = gate.ticket('demo')
    const read = await loadPackage(directory, 'demo')
    expect(await replaceDemo(studio)).toBe('ok')
    expect(during).toBe('component_document_changed')
    expect(gate.valid('demo', ticket)).toBe(false)
    expect(read.manifest.id).toBe('demo')
    // After the release a new reservation is valid (it reads the new package); a delete invalidates it again.
    ticket = gate.ticket('demo')
    expect(gate.valid('demo', ticket)).toBe(true)
    await studio.delete('demo')
    expect(gate.valid('demo', ticket)).toBe(false)
    // Other components are not affected.
    const other = gate.ticket('other')
    await studio.import({ text: pack('demo'), replace: false })
    expect(gate.valid('other', other)).toBe(true)
  })
})

describe('studio: delete and IPC', () => {
  it('deletes a user package, invalidating it and forgetting its grants', async () => {
    const { studio, directory, db, workspaceId, invalidate } = await setup()
    await studio.import({ text: pack('demo'), replace: false })
    db.prepare('INSERT INTO component_decisions VALUES(?,?,?,?,?)').run('demo', 'a'.repeat(64), workspaceId, 'agents', 1)
    invalidate.mockClear()
    await studio.delete('demo')
    expect(invalidate).toHaveBeenCalledWith('demo')
    await expect(stat(path.join(directory, 'demo'))).rejects.toThrow()
    expect(db.prepare('SELECT COUNT(*) AS n FROM component_decisions').get()).toEqual({ n: 0 })
    expect(await code(studio.delete('demo'))).toBe('component_not_found')
  })
  it('answers closed codes and refuses after shutdown', async () => {
    const { studio } = await setup()
    let closed = false
    const ipc = studioHandlers(studio, () => closed)
    expect(Object.keys(ipc).sort()).toEqual(['studio:create', 'studio:delete', 'studio:duplicate', 'studio:export', 'studio:file-create', 'studio:file-delete', 'studio:file-read', 'studio:file-rename', 'studio:file-write', 'studio:files-list', 'studio:import', 'studio:import-inspect'].sort())
    expect(await code(ipc['studio:files-list']({ componentId: '../x' }))).toBe('component_protocol_invalid')
    expect(await code(ipc['studio:files-list']({ componentId: 'nope' }))).toBe('component_not_found')
    expect(await code(ipc['studio:file-read']({ componentId: 'hello', name: '../../package.json' }))).toBe('component_forbidden')
    expect(await code(ipc['studio:file-read']({ componentId: 'hello', name: 'missing.js' }))).toBe('component_not_found')
    closed = true
    expect(await code(ipc['studio:files-list']({ componentId: 'hello' }))).toBe('component_shutdown')
  })
})

describe('studio: native file dialogs (T7)', () => {
  const dialogs = (over: Partial<StudioDialogs> = {}): StudioDialogs & { written: Map<string, string> } => {
    const written = new Map<string, string>()
    return { written, save: async () => 'C:/out/x.json', open: async () => 'C:/in/demo.stcore-component.json', size: async () => 10, read: async () => '{}', write: async (name, text) => { written.set(name, text) }, ...over }
  }
  it('exports to the chosen file with the suggested name, and does nothing when canceled', async () => {
    const { studio } = await setup()
    await studio.import({ text: pack('demo'), replace: false })
    const suggested: string[] = []
    const fake = dialogs({ save: async name => { suggested.push(name); return 'C:/out/demo.json' } })
    const ipc = studioDialogHandlers(studio, fake, () => false)
    expect(await ipc['studio:export-save']({ componentId: 'demo' })).toEqual({ saved: true })
    expect(suggested).toEqual(['demo.stcore-component.json'])
    expect(fake.written.get('C:/out/demo.json')).toBe(await studio.export('demo'))
    const canceled = dialogs({ save: async () => null })
    expect(await studioDialogHandlers(studio, canceled, () => false)['studio:export-save']({ componentId: 'demo' })).toEqual({ saved: false })
    expect(canceled.written.size).toBe(0)
    expect(await code(ipc['studio:export-save']({ componentId: '../x' }))).toBe('component_protocol_invalid')
    expect(await code(studioDialogHandlers(studio, dialogs({ write: async () => { throw new Error('EACCES C:/secret/path') } }), () => false)['studio:export-save']({ componentId: 'demo' }))).toBe('component_file_failed')
  })
  it('reads the picked import file within the raw limit, without a BOM; null when canceled', async () => {
    const { studio } = await setup()
    const ipc = studioDialogHandlers(studio, dialogs({ read: async () => '\uFEFF{"a":1}' }), () => false)
    expect(await ipc['studio:import-open']()).toEqual({ name: 'demo.stcore-component.json', text: '{"a":1}' })
    expect(await studioDialogHandlers(studio, dialogs({ open: async () => null }), () => false)['studio:import-open']()).toBeNull()
    const read = vi.fn(async () => '{}')
    expect(await code(studioDialogHandlers(studio, dialogs({ size: async () => STUDIO_IMPORT_BYTES + 1, read }), () => false)['studio:import-open']())).toBe('component_limit_exceeded')
    expect(read).not.toHaveBeenCalled()
    expect(await code(studioDialogHandlers(studio, dialogs({ read: async () => { throw new Error('ENOENT') } }), () => false)['studio:import-open']())).toBe('component_file_failed')
    expect(await code(studioDialogHandlers(studio, dialogs(), () => true)['studio:import-open']())).toBe('component_shutdown')
  })
})
