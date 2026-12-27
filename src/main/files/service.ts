import { watch, type FSWatcher } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { officeStatusErrors, type FileOpenInput, type FileRef, type FileState, type FileStatus } from '../../../packages/protocol/file'
import { FileProblem, fileProblem, fingerprint, inspectLocal, inspectSource, officeExtension } from './paths'
import { fileKey, pendingProposals, type FileRecord, type FileRecords, type SavedFile, type SavedProposal } from './records'
import type { FileSnapshots } from './snapshots'
import type { FileCopyHelper } from './windows-copy'

type Stage = Awaited<ReturnType<FileSnapshots['capture']>>
type Entry = {
  ref: FileRef
  generation: number
  record: FileRecord
  status: FileStatus
  state: FileState
  abort: AbortController
  watcher?: FSWatcher
  debounce?: NodeJS.Timeout
  verifying?: Promise<void>
  refresh?: Promise<FileState>
  locating: boolean
}
type Dependencies = {
  records: FileRecords
  snapshots: FileSnapshots
  helper: FileCopyHelper
  open(workspaceId: string): boolean
  changed(state: FileState): void
  requestChanged?(ref: FileRef): void
  revoke(ref: FileRef): void
  revokeRevision?(ref: FileRef): void
  validate(format: SavedFile['format'], stage: Stage, signal: AbortSignal): Promise<void>
}

export class FileCards {
  private entries = new Map<string, Entry>()
  private sequence = 0
  private generation = 0
  private closed = false

  constructor(private deps: Dependencies) {}

  create(input: FileOpenInput, source: SavedFile, linkTo?: string) {
    this.requireWorkspace(input.workspaceId)
    const node = this.deps.records.create(input, source, linkTo)
    const ref = { workspaceId: input.workspaceId, nodeId: node.id }
    const entry = this.require(ref)
    return { node, state: entry.state }
  }

  state(ref: FileRef): FileState | null {
    return this.entry(ref)?.state ?? null
  }

  activate(workspaceId: string): void {
    if (!this.workspaceOpen(workspaceId)) return
    for (const row of this.deps.records.list(workspaceId)) this.entry({ workspaceId, nodeId: row.node_id })
  }

  private entry(ref: FileRef): Entry | undefined {
    if (!this.workspaceOpen(ref.workspaceId)) return
    const key = fileKey(ref)
    const existing = this.entries.get(key)
    if (existing) return existing
    const record = this.deps.records.get(ref)
    if (!record) return
    const blocked = officeExtension(record.source_path)?.status
    const status = blocked ?? (record.revision ? 'changed' : 'capturing')
    const entry: Entry = { ref, record, generation: ++this.generation, status, state: this.buildState(ref, record, status), abort: new AbortController(), locating: false }
    this.entries.set(key, entry)
    this.arm(entry)
    if (record.revision || blocked) this.verify(entry)
    else void this.refresh(ref).catch(() => {})
    return entry
  }

  refresh(ref: FileRef): Promise<FileState> {
    const entry = this.require(ref)
    if (entry.refresh) return entry.refresh
    if (entry.locating) throw new Error('file_not_ready')
    this.setStatus(entry, 'capturing')
    entry.refresh = (entry.verifying ?? Promise.resolve()).then(() => this.capture(entry)).finally(() => {
      entry.refresh = undefined
      this.arm(entry)
    })
    return entry.refresh
  }

  private async capture(entry: Entry): Promise<FileState> {
    let stage: Stage | undefined
    try {
      const source = entry.record
      if (!officeExtension(source.source_path)) stage = await this.deps.snapshots.capture(source.source_path, entry.abort.signal)
      await this.publish(entry, source, stage, false)
    } catch (error) {
      this.requireCurrent(entry)
      this.setStatus(entry, fileProblem(error).status)
    } finally {
      if (stage) await this.deps.snapshots.discard(stage)
    }
    return entry.state
  }

  async locate(ref: FileRef, pick: () => Promise<SavedFile | null>, confirm: (name: string, comparison: 'same' | 'different' | 'unknown') => Promise<boolean>, expectedFingerprint?: string): Promise<FileState | null> {
    const entry = this.require(ref)
    if (entry.locating || entry.refresh) throw new Error('file_not_ready')
    entry.locating = true
    let stage: Stage | undefined
    try {
      const selected = await pick()
      this.requireCurrent(entry)
      if (!selected) return null
      if (!officeExtension(selected.source_path))
        stage = await this.deps.snapshots.capture(selected.source_path, entry.abort.signal).catch(error => {
          this.requireCurrent(entry)
          throw locateError(fileProblem(error))
        })
      if (expectedFingerprint !== undefined && stage?.fingerprint !== expectedFingerprint) throw new Error('file_not_ready')
      const previous = entry.record.revision
      const comparison = previous === null || !stage ? 'unknown' : previous === stage.hash ? 'same' : 'different'
      const confirmed = await confirm(basename(selected.source_path), comparison)
      this.requireCurrent(entry)
      if (!confirmed) return null
      try {
        const inspected = await this.deps.snapshots.inspect(selected.source_path, entry.abort.signal, !!stage)
        if (stage && inspected !== stage.fingerprint)
          throw new Error('file_not_ready')
        await this.publish(entry, selected, stage, true)
      } catch (error) {
        this.requireCurrent(entry)
        throw locateError(fileProblem(error))
      }
      return entry.state
    } finally {
      if (stage) await this.deps.snapshots.discard(stage)
      entry.locating = false
      this.arm(entry)
      this.verify(entry)
    }
  }

  private async publish(entry: Entry, source: SavedFile, stage: Stage | undefined, locate: boolean): Promise<void> {
    const previous = entry.record
    let blocked: keyof typeof officeStatusErrors | undefined = officeExtension(source.source_path)?.status
    if ((source.format === 'docx' || source.format === 'pptx' || source.format === 'xlsx') && stage &&
        (stage.hash !== previous.revision || source.format !== previous.format)) {
      try { await this.deps.validate(source.format, stage, entry.abort.signal) }
      catch (error) {
        if (!(error instanceof Error)) throw error
        blocked = (Object.keys(officeStatusErrors) as Array<keyof typeof officeStatusErrors>)
          .find(status => officeStatusErrors[status] === error.message)
        if (!blocked) throw error
      }
    }
    this.requireCurrent(entry)
    const approved = blocked ? undefined : stage
    const created = approved && await this.deps.snapshots.install(entry.ref, approved)
    try {
      if (stage) {
        if (fingerprint(await inspectSource(source.source_path)) !== stage.fingerprint) throw new FileProblem('busy')
      } else await this.deps.snapshots.inspect(source.source_path, entry.abort.signal, false)
      this.requireCurrent(entry)
      this.deps.records.publish(entry.ref, source, approved ?? null, locate)
    } catch (error) {
      if (created && approved) await this.deps.snapshots.remove(entry.ref, approved.hash)
      throw error
    }
    entry.record = { ...entry.record, source_path: source.source_path, format: source.format, revision: approved?.hash ?? null,
      fingerprint: approved?.fingerprint ?? null, bytes: approved?.bytes ?? null, verified: approved ? Number(approved.verified) : null }
    if (entry.record.revision !== previous.revision || source.format !== previous.format) this.revokeRevision(entry)
    if (source.source_path !== previous.source_path) this.disarm(entry)
    this.setStatus(entry, blocked ?? (approved?.verified ? 'ready' : 'unverified'), true)
    if (entry.record.revision !== previous.revision) await this.deps.snapshots.remove(entry.ref, previous.revision)
  }

  snapshot(ref: FileRef, hash: string): { bytes: number; format: SavedFile['format'] } | undefined {
    const revision = this.extractRevision(ref, hash)
    if (revision) return { bytes: revision.bytes, format: revision.format }
  }

  editing(ref: FileRef) {
    const entry = this.require(ref)
    return { record: entry.record, signal: entry.abort.signal, status: entry.status }
  }

  updateProposals(ref: FileRef, proposals: SavedProposal[]): FileState {
    const entry = this.require(ref)
    const previous = new Set(pendingProposals(entry.record).flatMap(proposal => proposal.requestId ? [proposal.requestId] : []))
    const next = new Set(proposals.flatMap(proposal => proposal.requestId ? [proposal.requestId] : []))
    entry.record.proposals = this.deps.records.saveProposals(ref, proposals)
    this.setStatus(entry, entry.status, true)
    if (previous.size !== next.size || [...next].some(id => !previous.has(id))) this.deps.requestChanged?.(ref)
    return entry.state
  }

  extractRevision(ref: FileRef, hash: string) {
    if (!this.workspaceOpen(ref.workspaceId)) return
    const entry = this.entries.get(fileKey(ref))
    const record = entry?.record
    if (entry && record?.revision === hash && record.bytes !== null)
      return { ...ref, hash, bytes: record.bytes, format: record.format, generation: entry.generation }
  }

  async externalPath(ref: FileRef): Promise<string> {
    const entry = this.require(ref), record = entry.record
    try { await this.deps.snapshots.inspect(record.source_path, entry.abort.signal, false) }
    catch {
      this.requireCurrent(entry)
      throw new Error('file_invalid_path')
    }
    this.requireCurrent(entry)
    if (entry.record.source_path !== record.source_path) throw new Error('file_not_ready')
    return record.source_path
  }

  revalidate(): void {
    for (const entry of this.entries.values()) {
      this.arm(entry)
      this.verify(entry)
    }
  }

  private verify(entry: Entry): void {
    if (!this.current(entry) || entry.refresh || entry.locating || entry.verifying) return
    const record = entry.record
    entry.verifying = (async () => {
      if (record.revision && record.bytes !== null) {
        try { await (await this.deps.snapshots.open(entry.ref, record.revision, record.bytes)).close() }
        catch {
          if (!this.canVerify(entry, record)) return
          this.deps.records.clearRevision(entry.ref)
          entry.record = { ...record, revision: null, bytes: null, verified: null, fingerprint: null }
          this.revokeRevision(entry)
          this.setStatus(entry, 'error', true)
          await this.deps.snapshots.remove(entry.ref, record.revision)
          return
        }
      }
      let status: FileStatus
      try {
        const blocked = officeExtension(record.source_path)?.status
        const current = await this.deps.snapshots.inspect(record.source_path, entry.abort.signal, !blocked)
        status = blocked ?? (Object.hasOwn(officeStatusErrors, entry.status) ? entry.status
          : record.fingerprint === current ? record.verified ? 'ready' : 'unverified' : 'changed')
      } catch (error) { status = fileProblem(error).status }
      if (this.canVerify(entry, record)) this.setStatus(entry, status)
    })().catch(() => {}).finally(() => { entry.verifying = undefined })
  }

  private canVerify(entry: Entry, record: FileRecord): boolean {
    return this.current(entry) && entry.record === record && !entry.refresh && !entry.locating
  }

  private arm(entry: Entry): void {
    if (!this.current(entry) || entry.watcher) return
    const source = entry.record.source_path
    const parent = dirname(source), name = basename(source).toLowerCase()
    void inspectLocal(parent, true).then(folder => {
      if (!this.current(entry) || source !== entry.record.source_path || entry.watcher) return
      let checking = false
      const watcher = watch(parent, { persistent: false }, (event, leaf) => {
        // On Windows a deleted watched folder makes fs.watch repeat 'rename' without end, a core at 100%. One check at a
        // time says whether this is still the folder; the next focus or refresh arms again once it is back.
        if (event === 'rename' && !checking) {
          checking = true
          void lstat(parent, { bigint: true }).then(now => now.dev === folder.dev && now.ino === folder.ino, () => false).then(same => {
            checking = false
            if (same || entry.watcher !== watcher) return
            this.disarm(entry)
            this.verifySoon(entry)
          })
        }
        if (leaf && leaf.toLowerCase() !== name) return
        this.verifySoon(entry)
      })
      entry.watcher = watcher
      watcher.on('error', () => {
        if (entry.watcher === watcher) this.disarm(entry)
        this.verify(entry)
      })
    }).catch(() => {})
  }

  private verifySoon(entry: Entry): void {
    clearTimeout(entry.debounce)
    entry.debounce = setTimeout(() => this.verify(entry), 200)
  }

  private disarm(entry: Entry): void {
    entry.watcher?.close()
    entry.watcher = undefined
    clearTimeout(entry.debounce)
  }

  private dispose(entry: Entry): void {
    this.entries.delete(fileKey(entry.ref))
    entry.abort.abort()
    this.disarm(entry)
    this.deps.revoke(entry.ref)
  }

  private revokeRevision(entry: Entry): void {
    entry.generation = ++this.generation
    const revoke = this.deps.revokeRevision ?? this.deps.revoke
    revoke(entry.ref)
  }

  async remove(ref: FileRef): Promise<void> {
    const entry = this.require(ref)
    this.deps.records.remove(ref)
    this.dispose(entry)
    await this.deps.snapshots.remove(ref, entry.record.revision)
    await Promise.all(pendingProposals(entry.record).map(proposal => this.deps.snapshots.remove(ref, proposal.hash, 'proposal-')))
  }

  deactivate(workspaceId: string): void {
    for (const entry of this.entries.values()) if (entry.ref.workspaceId === workspaceId) this.dispose(entry)
  }

  async cleanupWorkspace(workspaceId: string, rows: ReturnType<FileRecords['list']>): Promise<void> {
    this.deactivate(workspaceId)
    await Promise.all(rows.flatMap(row => {
      const ref = { workspaceId, nodeId: row.node_id }
      return [this.deps.snapshots.remove(ref, row.revision),
        ...pendingProposals(row).map(proposal => this.deps.snapshots.remove(ref, proposal.hash, 'proposal-'))]
    }))
  }

  close(): void {
    this.closed = true
    for (const entry of this.entries.values()) this.dispose(entry)
    this.deps.helper.close()
  }

  requireWorkspace(workspaceId: string): void {
    if (!this.workspaceOpen(workspaceId)) throw new Error('file_not_found')
  }

  private workspaceOpen(workspaceId: string): boolean {
    return !this.closed && this.deps.open(workspaceId)
  }

  private require(ref: FileRef): Entry {
    const entry = this.entry(ref)
    if (!entry) throw new Error('file_not_found')
    return entry
  }

  private current(entry: Entry): boolean {
    return this.entries.get(fileKey(entry.ref)) === entry && this.workspaceOpen(entry.ref.workspaceId)
  }

  private requireCurrent(entry: Entry): void {
    if (!this.current(entry)) throw new Error('file_not_found')
  }

  private buildState(ref: FileRef, record: FileRecord, status: FileStatus): FileState {
    const proposals = pendingProposals(record).map(({ zone: _zone, workId: _workId, workFile: _workFile, source, ...proposal }) => ({
      ...proposal, stale: source !== record.source_path || proposal.base !== record.revision || proposal.format !== record.format ||
        !['ready', 'unverified', 'capturing'].includes(status)
    }))
    return { ...ref, seq: ++this.sequence, status, name: basename(record.source_path), format: record.format, proposals,
      revision: record.revision && record.bytes !== null ? { hash: record.revision, bytes: record.bytes, verified: record.verified === 1 } : null }
  }

  private setStatus(entry: Entry, status: FileStatus, force = false): void {
    if (entry.status === status && !force) return
    entry.status = status
    entry.state = this.buildState(entry.ref, entry.record, status)
    this.deps.changed(entry.state)
  }
}

function locateError(problem: FileProblem): Error {
  if (problem.status === 'denied' || problem.status === 'missing') return new Error('file_invalid_path')
  if (problem.status === 'too_large') return new Error('file_limit_exceeded')
  return new Error('file_not_ready')
}
