import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { format } from 'node:util'

export function installMainLog(userData: string, limit = 5 * 1024 * 1024) {
  const directory = join(userData, 'logs'), file = join(directory, 'main.log')
  mkdirSync(directory, { recursive: true })
  const original = { log: console.log, warn: console.warn, error: console.error }
  for (const level of ['log','warn','error'] as const) {
    console[level] = (...args: unknown[]) => {
      try {
        const line = `${new Date().toISOString()} ${level.toUpperCase()} ${format(...args)}\n`
        if (existsSync(file) && statSync(file).size + Buffer.byteLength(line) > limit) {
          rmSync(file + '.1', { force: true }); renameSync(file, file + '.1')
        }
        appendFileSync(file, line, 'utf8')
      } catch { /* Logging must never stop the main process. */ }
      original[level](...args)
    }
  }
  return () => { Object.assign(console, original) }
}
