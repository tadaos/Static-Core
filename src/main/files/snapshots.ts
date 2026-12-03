import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { link, lstat, mkdir, open, readdir, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { FILE_MAX_BYTES, type FileRef } from '../../../packages/protocol/file'
import { FileProblem, fileProblem, fingerprint, inspectLocal, inspectSource, requireFallbackLocal } from './paths'
import { pendingProposals, type FileRecord, type FileSnapshot } from './records'
import type { FileCopyHelper, WindowsFileCopy } from './windows-copy'

const quota = 1024 * 1024 * 1024
const ownedName = /^(?:(?:stage|base)-[a-f0-9-]{36}|(?:proposal-)?[a-f0-9-]{36}\.[a-f0-9-]{36}\.[a-f0-9]{64})$/i
const snapshotName = (ref: FileRef, hash: string) => ref.workspaceId + '.' + ref.nodeId + '.' + hash
type Stage = FileSnapshot & { path: string }
const drop = (path: string) => unlink(path).catch(() => {})

export class FileSnapshots {
  private initialized: Promise<void>
  private serial: Promise<unknown> = Promise.resolve()

  constructor(private root: string, private helper: FileCopyHelper, saved: Array<{ workspace_id: string; node_id: string } & FileRecord>) {
    const keep = new Set(saved.flatMap(row => {
      const ref = { workspaceId: row.workspace_id, nodeId: row.node_id }
      return [...(row.revision ? [snapshotName(ref, row.revision)] : []),
        ...pendingProposals(row).map(proposal => 'proposal-' + snapshotName(ref, proposal.hash))]
    }))
    this.initialized = this.initialize(keep)
    void this.initialized.catch(() => {})
  }

  private async initialize(keep: Set<string>): Promise<void> {
    await inspectLocal(dirname(this.root), true)
    await mkdir(this.root, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
    await inspectLocal(this.root, true)
    for (const item of await readdir(this.root)) if (ownedName.test(item) && !keep.has(item)) await drop(join(this.root, item))
  }

  private async storedBytes(): Promise<number> {
    let total = 0
    for (const item of await readdir(this.root)) {
      if (!ownedName.test(item)) continue
      const stat = await lstat(join(this.root, item)).catch(error => { if (error.code !== 'ENOENT') throw error })
      if (stat?.isFile()) total += stat.size
    }
    return total
  }

  async inspect(path: string, signal: AbortSignal, enforceSize: boolean): Promise<string> {
    signal.throwIfAborted()
    const stat = await (enforceSize ? inspectSource(path) : inspectLocal(path))
    const checked = await this.helper.run(path, null, FILE_MAX_BYTES, signal)
    if (checked === 'unavailable') requireFallbackLocal(path)
    else if (checked !== 'ok') throw new FileProblem(checked)
    signal.throwIfAborted()
    return fingerprint(stat)
  }

  capture(source: string, signal: AbortSignal, singleLink = false): Promise<Stage> {
    const task = this.serial.then(() => this.captureOne(source, signal, singleLink))
    this.serial = task.catch(() => {})
    return task
  }

  private async captureOne(source: string, signal: AbortSignal, singleLink: boolean): Promise<Stage> {
    signal.throwIfAborted()
    await this.initialized
    await inspectLocal(this.root, true)
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      const path = join(this.root, 'stage-' + randomUUID())
      try {
        const before = await inspectSource(source)
        if (singleLink && before.nlink !== 1n) throw new FileProblem('denied')
        if ((await this.storedBytes()) + Number(before.size) > quota) throw new FileProblem('error')
        const result = await this.helper.run(source, path, FILE_MAX_BYTES, signal, singleLink)
        if (result === 'unavailable') {
          if (singleLink && process.platform === 'win32') throw new FileProblem('denied')
          requireFallbackLocal(source)
          requireFallbackLocal(path)
          await copyUnverified(source, path, fingerprint(before), signal)
        } else if (result !== 'ok') throw new FileProblem(result)
        const digest = createHash('sha256')
        let bytes = 0
        for await (const chunk of createReadStream(path, { signal })) {
          bytes += chunk.length
          if (bytes > FILE_MAX_BYTES) throw new FileProblem('too_large')
          digest.update(chunk)
        }
        if (BigInt(bytes) !== before.size || fingerprint(await inspectSource(source)) !== fingerprint(before)) throw new FileProblem('busy')
        if (await this.storedBytes() > quota) throw new FileProblem('error')
        signal.throwIfAborted()
        return { path, hash: digest.digest('hex'), bytes, verified: result === 'ok', fingerprint: fingerprint(before) }
      } catch (error) {
        await drop(path)
        signal.throwIfAborted()
        const failure = fileProblem(error)
        if (failure.status !== 'busy' || attempt >= 2) throw failure
        await delay(120 * (attempt + 1), undefined, { signal })
      }
    }
  }

  async install(ref: FileRef, stage: Stage, prefix = ''): Promise<boolean> {
    const path = join(this.root, prefix + snapshotName(ref, stage.hash))
    await inspectLocal(this.root, true)
    try { await link(stage.path, path); return true }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const stat = await inspectLocal(path)
      if (stat.size !== BigInt(stage.bytes)) throw new Error('file_not_ready')
      return false
    }
  }

  async open(ref: FileRef, hash: string, bytes: number, prefix = '') {
    await this.initialized
    return this.openPath(join(this.root, prefix + snapshotName(ref, hash)), bytes)
  }

  async publishWindows(ref: FileRef, hash: string, bytes: number, prefix: string, target: string, zone: string | null,
      signal: AbortSignal, current: () => void, publish: WindowsFileCopy['publish']): Promise<void> {
    await this.initialized
    await inspectLocal(this.root, true)
    const parent = dirname(target)
    const identity = await inspectLocal(parent, true).catch(() => { throw new Error('file_invalid_path') })
    const exists = () => lstat(target).then(() => true, error => {
      if (error.code === 'ENOENT') return false
      throw new Error('file_invalid_path')
    })
    if (await exists()) throw new Error('file_destination_exists')
    const source = join(this.root, prefix + snapshotName(ref, hash))
    const temporary = join(parent, '.stcore-' + randomUUID() + '.tmp')
    let result: string | undefined
    try {
      result = await publish(source, temporary, target, zone, bytes, signal, current)
      if (result === 'exists' || result !== 'ok' && await exists()) throw new Error('file_destination_exists')
      if (result === 'denied') throw new Error('file_invalid_path')
      if (result !== 'ok') throw new Error('file_copy_failed')
    } finally {
      if (signal.aborted || result === '') {
        const checked = await inspectLocal(parent, true).catch(() => undefined)
        if (checked?.dev === identity.dev && checked.ino === identity.ino) await drop(temporary)
      }
    }
  }

  async pinBase(ref: FileRef, hash: string, bytes: number, id: string): Promise<Stage> {
    await this.initialized
    await inspectLocal(this.root, true)
    const path = join(this.root, 'base-' + id)
    await link(join(this.root, snapshotName(ref, hash)), path)
    return { path, hash, bytes, verified: true, fingerprint: '' }
  }

  openStage(stage: Stage) {
    return this.openPath(stage.path, stage.bytes)
  }

  private async openPath(path: string, bytes: number) {
    const before = await inspectLocal(path)
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const opened = await handle.stat({ bigint: true })
      if (fingerprint(opened) !== fingerprint(before) || opened.size !== BigInt(bytes)) throw new Error('file_not_ready')
      return handle
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  async discard(stage: Stage): Promise<void> {
    await this.unlink(stage.path)
  }

  async remove(ref: FileRef, hash: string | null, prefix = ''): Promise<void> {
    if (hash) await this.unlink(join(this.root, prefix + snapshotName(ref, hash)))
  }

  private async unlink(path: string): Promise<void> {
    try { await inspectLocal(this.root, true); await drop(path) } catch { /* Startup can sweep orphaned revisions. */ }
  }
}

async function copyUnverified(source: string, target: string, expected: string, signal: AbortSignal): Promise<void> {
  const input = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const current = await input.stat({ bigint: true })
    if (!current.isFile() || fingerprint(current) !== expected || fingerprint(await inspectSource(source)) !== expected)
      throw new FileProblem('busy')
    const output = await open(target, 'wx', 0o600)
    try {
      const buffer = Buffer.allocUnsafe(65536)
      let total = 0
      for (;;) {
        signal.throwIfAborted()
        const { bytesRead } = await input.read(buffer, 0, buffer.length, null)
        if (!bytesRead) break
        total += bytesRead
        if (total > FILE_MAX_BYTES) throw new FileProblem('too_large')
        for (let written = 0; written < bytesRead;) {
          const { bytesWritten } = await output.write(buffer, written, bytesRead - written)
          if (!bytesWritten) throw new FileProblem('error')
          written += bytesWritten
        }
      }
      if (fingerprint(await input.stat({ bigint: true })) !== expected) throw new FileProblem('busy')
    } finally { await output.close() }
  } finally { await input.close() }
}
