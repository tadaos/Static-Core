import { open, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { SHOWCASE_MAX_ITEMS, type ShowcaseKind } from '../../../packages/protocol/showcase'
import { localPath } from '../files/paths'

const MiB = 1024 * 1024
export const MAX_BYTES: Record<ShowcaseKind, number> = { html: 32 * MiB, image: 32 * MiB, media: 512 * MiB, markdown: MiB, text: MiB }
const IMAGES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml'
}
const MEDIA: Record<string, string> = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg' }
// All that a page may load from its own folder; anything else there is refused.
const WEB: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.map': 'application/json',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', ...IMAGES, '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', ...MEDIA
}
const extension = (path: string) => extname(path).toLowerCase()
export const contentType = (path: string): string | undefined => WEB[extension(path)]
export function kindOf(path: string): ShowcaseKind {
  const ext = extension(path)
  return ext === '.html' || ext === '.htm' ? 'html' : ext in IMAGES ? 'image' : ext in MEDIA ? 'media' : ext === '.md' || ext === '.markdown' ? 'markdown' : 'text'
}

const inside = (root: string, path: string) => {
  const rest = relative(root, path)
  return rest !== '' && !isAbsolute(rest) && rest.split(sep)[0] !== '..'
}
const same = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b

// Opens a file main already resolved. One that became a link to somewhere else since is refused, not followed.
export async function openFile(path: string, limit: number): Promise<{ handle: FileHandle; size: number }> {
  let handle: FileHandle | undefined
  try {
    if (!same(await realpath(path), path)) throw new Error()
    handle = await open(path, 'r')
    const info = await handle.stat()
    if (!info.isFile()) throw new Error()
    if (info.size > limit) throw new Error('showcase_file_too_large')
    return { handle, size: info.size }
  } catch (error) {
    await handle?.close()
    throw error instanceof Error && error.message === 'showcase_file_too_large' ? error : new Error('showcase_file_missing')
  }
}
export async function readText(path: string): Promise<string> {
  const { handle } = await openFile(path, MiB)
  try {
    // The limit again on what is read: the file may be growing.
    const bytes = Buffer.alloc(MiB + 1)
    let length = 0
    for (let read = 1; read && length < bytes.length; length += read) ({ bytesRead: read } = await handle.read(bytes, length, bytes.length - length, length))
    if (length > MiB) throw new Error('showcase_file_too_large')
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)) } catch { throw new Error('showcase_not_text') }
    if (text.includes('\0')) throw new Error('showcase_not_text')
    return text
  } finally { await handle.close() }
}

// What an agent asked to show: its real path, inside one of the folders of its work, and its kind. The refusals are for
// the agent to read.
export async function inspectItem(raw: string, folder: string, roots: string[]): Promise<{ path: string; kind: ShowcaseKind; name: string }> {
  let path: string
  // Before the file system sees it: a network or device path would be reached just by looking at it.
  try { path = localPath(resolve(folder, raw)) } catch { throw new Error('Not a plain local path: use the absolute path of a file in the project') }
  try { path = await realpath(path) } catch { throw new Error('File not found: check the path, or save the file first') }
  const real = (await Promise.all(roots.map(root => realpath(root).catch(() => undefined)))).filter(root => root !== undefined)
  if (!real.some(root => inside(root, path))) throw new Error(`Outside the project: save the file inside ${folder} and show it from there`)
  const kind = kindOf(path)
  try {
    if (kind === 'markdown' || kind === 'text') await readText(path)
    else await (await openFile(path, MAX_BYTES[kind])).handle.close()
  } catch (error) {
    const code = (error as Error).message
    throw new Error(code === 'showcase_file_too_large' ? `Too large: the limit for this kind of file is ${MAX_BYTES[kind] / MiB} MiB`
      : code === 'showcase_not_text' ? 'Not a kind a showcase shows (HTML, images, video, audio, Markdown, UTF-8 text). Put a PDF or Office document (DOCX, PPTX, XLSX) in a File card with file_open'
        : 'Not a readable file')
  }
  return { path, kind, name: basename(path) }
}
export const LIMIT_REACHED = `The showcase already has ${SHOWCASE_MAX_ITEMS} items, the most it takes: use mode "replace"`

// A file a page asks for, by its URL path from the page's folder: the real path and type of one it may have, else
// undefined. The rules hold for the real path too, so neither a link nor a short name (GIT~1) gets around them.
export async function resolveAsset(page: string, urlPath: string): Promise<{ path: string; type: string } | undefined> {
  let parts: string[]
  try { parts = urlPath.split('/').map(decodeURIComponent) } catch { return undefined }
  const root = dirname(page), plain = (part: string) => !!part && !part.startsWith('.') && !/[<>:"|?*\\/\p{Cc}]/u.test(part) && !/[. ]$/.test(part)
  // The page itself is what the agent showed, whatever its name.
  if (parts.length === 1 && parts[0] === basename(page)) return { path: page, type: contentType(page)! }
  if (!parts.every(plain) || !contentType(parts.at(-1)!)) return undefined
  const path = await realpath(join(root, ...parts)).catch(() => undefined)
  if (!path || !inside(root, path) || !relative(root, path).split(sep).every(plain)) return undefined
  const type = contentType(path)
  return type ? { path, type } : undefined
}
