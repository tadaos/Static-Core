import { createHash } from 'node:crypto'
import { lstat, realpath, readdir, open } from 'node:fs/promises'
import path from 'node:path'
import { ComponentId, ComponentManifest } from '../../../packages/protocol/components'

export type ComponentPackage = { root: string, manifest: ComponentManifest, manifestHash: string }
// factoryDirectory is the read-only extraResources/components root (checkout/components in dev).
// Even an invalid factory package reserves its id: user files cannot shadow or disable it.
export async function listPackages(directories: string[], factoryDirectory?: string) {
  const packages = new Map<string, ComponentPackage>()
  const rejected = new Set<string>()
  const factoryIds = new Set<string>()
  for (const directory of [...(factoryDirectory ? [factoryDirectory] : []), ...directories.filter(value => value !== factoryDirectory)]) {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!ComponentId.safeParse(entry.name).success) continue
      if (directory !== factoryDirectory && factoryIds.has(entry.name)) continue
      if (directory === factoryDirectory) factoryIds.add(entry.name)
      if (!entry.isDirectory()) {
        if (directory === factoryDirectory) rejected.add(entry.name)
        continue
      }
      if (packages.has(entry.name) || rejected.has(entry.name)) {
        packages.delete(entry.name)
        rejected.add(entry.name)
        continue
      }
      try {
        packages.set(entry.name, await loadPackage(directory, entry.name))
      } catch {
        rejected.add(entry.name)
      }
    }
  }
  return { packages: [...packages.values()], rejected: [...rejected] }
}
export async function loadInstalledPackage(directory: string, id: string, factoryDirectory?: string) {
  ComponentId.parse(id)
  if (factoryDirectory) {
    try {
      await lstat(path.join(factoryDirectory, id))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return loadPackage(directory, id)
    }
    return loadPackage(factoryDirectory, id)
  }
  return loadPackage(directory, id)
}
// What the host serves (readContained); the studio edits exactly these plus component.json.
export const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2'
}
export async function loadPackage(directory: string, id: string): Promise<ComponentPackage> {
  ComponentId.parse(id)
  const root = path.resolve(directory, id)
  await noLinks(directory, [id])
  const bytes = await readContained(root, 'component.json', true)
  const manifest = ComponentManifest.parse(JSON.parse(bytes.data.toString('utf8')))
  if (manifest.id !== id) throw new Error('component_manifest_invalid')
  return { root, manifest, manifestHash: createHash('sha256').update(bytes.data).digest('hex') }
}
async function noLinks(root: string, segments: string[]) {
  let current = root
  if ((await lstat(current)).isSymbolicLink()) throw new Error('component_forbidden')
  for (const segment of segments) {
    current = path.join(current, segment)
    if ((await lstat(current)).isSymbolicLink()) throw new Error('component_forbidden')
  }
}
export async function readContained(root: string, relative: string, manifest = false) {
  const segments = relative.split('/')
  if (!segments.length || segments.some(segment => !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(segment) || segment.includes('..'))) throw new Error('component_forbidden')
  const mime = types[path.extname(relative)]
  if (!manifest && (!mime || relative === 'component.json')) throw new Error('component_forbidden')
  await noLinks(root, segments)
  const canonicalRoot = await realpath(root)
  const filename = await realpath(path.join(root, ...segments))
  if (!filename.startsWith(canonicalRoot + path.sep)) throw new Error('component_forbidden')
  const before = await lstat(filename)
  const handle = await open(filename, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024 || stat.ino !== before.ino || stat.dev !== before.dev) throw new Error('component_limit_exceeded')
    const buffer = Buffer.alloc(2 * 1024 * 1024 + 1)
    let length = 0
    while (length < buffer.length) {
      const result = await handle.read(buffer, length, buffer.length - length, length)
      if (result.bytesRead === 0) break
      length += result.bytesRead
    }
    const data = buffer.subarray(0, length)
    if (data.length > 2 * 1024 * 1024) throw new Error('component_limit_exceeded')
    await noLinks(root, segments)
    return { data, mime: mime ?? 'application/json' }
  } finally {
    await handle.close()
  }
}
