import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { digest } from './requests'
export type Role = { name: string; source: 'global' | 'project'; path: string; hash: string; instructions: string }
export function roles(project: string, globalRoot: string): Role[] {
  const found = new Map<string, Role>()
  for (const [directory, source] of [[globalRoot, 'global'], [join(project, '.stcore', 'roles'), 'project']] as const) {
    if (!existsSync(directory)) continue
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[a-zA-Z0-9_-]{1,64}\.md$/.test(entry.name)) continue
      const path = join(directory, entry.name)
      if (statSync(path).size > 65536) continue
      const instructions = readFileSync(path, 'utf8')
      if (Buffer.byteLength(instructions) > 65536) continue
      const name = entry.name.slice(0, -3)
      found.set(name, { name, source, path, instructions, hash: digest(instructions) })
    }
  }
  return [...found.values()]
}
