import { randomUUID } from 'node:crypto'
import { chmod, link, open, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { inspectLocal } from './paths'
import type { FileSnapshots } from './snapshots'

export async function readZone(source: string): Promise<string | null> {
  if (process.platform !== 'win32') return null
  let handle
  try {
    await inspectLocal(source)
    handle = await open(source + ':Zone.Identifier', 'r')
    const buffer = Buffer.alloc(16 * 1024 + 1)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead === buffer.length) throw new Error('file_limit_exceeded')
    return buffer.subarray(0, bytesRead).toString('base64')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  } finally { await handle?.close() }
}

export async function removeOutput(path: string): Promise<void> {
  await unlink(path).catch(() => {})
}

export async function removePreview(path: string): Promise<void> {
  try {
    if ((await inspectLocal(path)).nlink !== 1n) return
    await chmod(path, 0o600)
    await removeOutput(path)
  } catch { /* Retry on next startup. */ }
}

export async function publishCopy(target: string, source: () => ReturnType<FileSnapshots['open']>,
    current: () => void, signal: AbortSignal): Promise<void> {
  const parent = dirname(target)
  const identity = await inspectLocal(parent, true)
  const temporary = join(parent, '.stcore-' + randomUUID() + '.tmp')
  let created = false
  try {
    const input = await source()
    try {
      const output = await open(temporary, 'wx', 0o600)
      created = true
      try {
        const buffer = Buffer.allocUnsafe(65536)
        for (;;) {
          signal.throwIfAborted()
          const { bytesRead } = await input.read(buffer, 0, buffer.length, null)
          if (!bytesRead) break
          for (let written = 0; written < bytesRead;) {
            const { bytesWritten } = await output.write(buffer, written, bytesRead - written, null)
            if (!bytesWritten) throw new Error('file_copy_failed')
            written += bytesWritten
          }
        }
        await output.sync()
      } finally { await output.close() }
    } finally { await input.close() }
    const checked = await inspectLocal(parent, true)
    if (checked.dev !== identity.dev || checked.ino !== identity.ino) throw new Error('file_invalid_path')
    current()
    signal.throwIfAborted()
    await link(temporary, target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('file_destination_exists')
    throw error
  } finally { if (created) await removeOutput(temporary) }
}
