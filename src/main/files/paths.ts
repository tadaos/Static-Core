import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, parse, resolve, sep, win32 } from 'node:path'
import type { BigIntStats } from 'node:fs'
import { FileFormat, FILE_MAX_BYTES, type FileStatus } from '../../../packages/protocol/file'

const device = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:[ .]*\.|$)/i
type Failure = Exclude<FileStatus, 'capturing' | 'ready' | 'unverified' | 'changed'>
export class FileProblem extends Error {
  constructor(readonly status: Failure) { super(status) }
}

export function fileProblem(error: unknown): FileProblem {
  if (error instanceof FileProblem) return error
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') return new FileProblem('missing')
  if (code === 'EACCES' || code === 'EPERM' || code === 'ELOOP') return new FileProblem('denied')
  if (code === 'EBUSY' || code === 'ETXTBSY') return new FileProblem('busy')
  return new FileProblem('error')
}

export function localPath(raw: string, platform = process.platform): string {
  if (!raw || raw.length > 4096 || /\p{Cc}/u.test(raw)) throw new FileProblem('denied')
  if (platform === 'win32') {
    const path = raw.replaceAll('/', '\\')
    if (!/^[a-z]:\\/i.test(path)) throw new FileProblem('denied')
    const parts = path.slice(3).split('\\')
    if (path.length !== 3 && parts.some(part => !part || /[<>:"|?*]/.test(part) || /[. ]$/.test(part) || device.test(part)))
      throw new FileProblem('denied')
    return path
  }
  if (!isAbsolute(raw) || raw.startsWith('//') || (raw !== sep && raw.slice(1).split(sep).some(part => !part || part === '.' || part === '..')))
    throw new FileProblem('denied')
  return raw
}

const officeExtensions = new Map([
  ['doc', { format: 'docx', status: 'legacy_format' }],
  ['ppt', { format: 'pptx', status: 'legacy_format' }],
  ['docm', { format: 'docx', status: 'active_content' }],
  ['pptm', { format: 'pptx', status: 'active_content' }],
  ['xls', { format: 'xlsx', status: 'legacy_format' }],
  ['xlsm', { format: 'xlsx', status: 'active_content' }],
  ['xlsb', { format: 'xlsx', status: 'active_content' }]
] as const)
type OfficeExtension = 'doc' | 'ppt' | 'docm' | 'pptm' | 'xls' | 'xlsm' | 'xlsb'
export const officeExtension = (path: string) => officeExtensions.get(extname(path).slice(1).toLowerCase() as OfficeExtension)

export function selectedSource(raw: string) {
  let source_path: string
  try { source_path = localPath(raw) } catch { throw new Error('file_invalid_path') }
  const format = FileFormat.safeParse(officeExtension(source_path)?.format ?? extname(source_path).slice(1).toLowerCase())
  if (!format.success) throw new Error('file_unsupported')
  if (basename(source_path).length > 255) throw new Error('file_invalid_path')
  return { source_path, format: format.data }
}

export async function validateSelection(raw: string): Promise<ReturnType<typeof selectedSource>> {
  const source = selectedSource(raw)
  try { await inspectLocal(source.source_path) } catch { throw new Error('file_invalid_path') }
  return source
}

// Whether a real path is a real root or below it, by exact names: realpath gives them as they are on disk, and a Windows
// folder may be case sensitive, where `Docs` and `docs` are two (node's relative() takes them for one).
export function within(root: string, path: string): boolean {
  const names = path.split(sep).filter(Boolean)
  return root.split(sep).filter(Boolean).every((name, index) => name === names[index])
}
// The real path of the nearest existing folder above a path that could not be resolved. undefined when an entry on the way
// is there but leads nowhere (a link to something missing): saying so would tell what exists at its target.
async function nearestReal(path: string): Promise<string | undefined> {
  for (let current = path; ; current = dirname(current)) {
    const real = await realpath(current).catch(() => undefined)
    if (real !== undefined) return real
    if (dirname(current) === current || await lstat(current).then(() => true, () => false)) return undefined
  }
}
// The real path of what an agent named (file_open, show), inside one of the folders of its work. What is outside is refused
// the same way whether it exists or not.
export async function realInside(path: string, roots: string[]): Promise<string> {
  const real = (await Promise.all(roots.map(root => realpath(root).catch(() => undefined)))).filter(root => root !== undefined)
  const found = await realpath(path).catch(() => undefined)
  const place = found ?? await nearestReal(path)
  if (place === undefined || !real.some(root => within(root, place))) throw new Error('file_outside_project')
  if (found === undefined) throw new Error('file_path_not_found')
  return found
}
// A name with these could show the person another extension than the file's.
const DIRECTION = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/

// The file an agent asked to open in a card: its real path, inside one of the folders of its work (as a Vitrine's item,
// showcase/paths.ts), then what validateSelection asks of a file the person picks, on that real path. A file outside is
// refused with the same code whether it exists or not.
export async function agentSelection(raw: string, folder: string, roots: string[]): Promise<ReturnType<typeof selectedSource>> {
  let path: string
  // Before the file system sees it: a network or device path would be reached just by looking at it.
  try { path = localPath(resolve(folder, raw)) } catch { throw new Error('file_invalid_path') }
  const source = await validateSelection(await realInside(path, roots))
  if (DIRECTION.test(basename(source.source_path))) throw new Error('file_invalid_path')
  try { await inspectSource(source.source_path) }
  catch (error) { throw new Error(fileProblem(error).status === 'too_large' ? 'file_limit_exceeded' : 'file_invalid_path') }
  return source
}

export async function inspectLocal(raw: string, directory = false): Promise<BigIntStats> {
  const path = localPath(raw)
  const root = parse(path).root
  const parts = path === root ? [] : path.slice(root.length).split(sep)
  let current = root
  let stat = await lstat(root, { bigint: true })
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new FileProblem('denied')
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    stat = await lstat(current, { bigint: true })
    const mustBeDir = index < parts.length - 1 || directory
    if (stat.isSymbolicLink() || (mustBeDir ? !stat.isDirectory() : !stat.isFile())) throw new FileProblem('denied')
  }
  if (!directory && !stat.isFile()) throw new FileProblem('denied')
  const resolved = await realpath(path)
  if (process.platform === 'win32' ? resolved.toLowerCase() !== path.toLowerCase() : resolved !== path)
    throw new FileProblem('denied')
  return stat
}

export function requireFallbackLocal(path: string): void {
  // Without the helper's drive check, scope Windows fallback to the OS volume.
  if (process.platform === 'win32' && win32.parse(path).root.toLowerCase() !== (process.env.SystemDrive || 'C:').toLowerCase() + '\\')
    throw new FileProblem('denied')
}

export function fingerprint(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

export async function inspectSource(path: string): Promise<BigIntStats> {
  const stat = await inspectLocal(path)
  if (stat.size > BigInt(FILE_MAX_BYTES)) throw new FileProblem('too_large')
  return stat
}
