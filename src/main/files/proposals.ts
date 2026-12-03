import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir, rmdir } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { FILE_PROPOSAL_AUTHOR_LIMIT, FILE_RETRY_AFTER_MS, FileExtractionError, fileCliError, type FileCliError, type FileCliResult,
  type FileFormat, type FileProposalInput, type FileRef, type FileSavedCopyInput } from '../../../packages/protocol/file'
import type { FileExtractor } from './extractor'
import { fileProblem, fingerprint, inspectLocal, inspectSource, localPath, validateSelection } from './paths'
import { publishCopy, readZone, removeOutput, removePreview } from './proposal-output'
import { fileKey, pendingProposals, type SavedProposal } from './records'
import type { FileCards } from './service'
import type { FileSnapshots } from './snapshots'
import type { WindowsFileCopy } from './windows-copy'

const proposalPrefix = 'proposal-'
const limit = 8
const workName = /^edit-[a-f0-9-]{36}$/
const previewName = /^proposal-[a-f0-9-]{36}\.(txt|docx|pptx|xlsx)$/
type Stage = Awaited<ReturnType<FileSnapshots['capture']>>
type Actor = { workspaceId: string; agentId: string; generation: number }
type Grant = { root: string; author: SavedProposal['author'] }
type Work = {
  ref: FileRef; id: string; actor: string; path: string; format: FileFormat; base: string
  source: string; initial: string; zone: string | null; pinned?: Stage
}
type Job = { actor: string; ref: FileRef; pair: string; abort: AbortController; result?: FileCliResult }
type Dependencies = {
  cards: FileCards
  snapshots: FileSnapshots
  extractor: Pick<FileExtractor, 'validateProposal'>
  grant(actor: Actor): Grant | undefined
  revokeView(ref: FileRef, id: string): void
  previewRoot: string
  publishWindows: WindowsFileCopy['publish']
  validateRequest?(ref: FileRef, agentId: string, requestId: string): void
}
type ProposalInput = { path: string; summary?: string; requestId?: string }

const comparable = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path
const samePath = (left: string, right: string) => comparable(left) === comparable(right)
const invalidPath = () => new Error('file_invalid_path')
const actorKey = (actor: Actor) => actor.agentId + ':' + actor.generation

function cliFailure(error: unknown): FileCliResult {
  const code = error instanceof Error ? error.message : ''
  const extraction = FileExtractionError.safeParse(code)
  if (extraction.success) return fileCliError(extraction.data)
  const known = ['file_not_ready', 'file_not_connected', 'file_unsupported', 'file_invalid_path', 'file_work_not_found',
    'file_format_mismatch', 'file_limit_exceeded', 'work_root_not_granted', 'file_request_not_found'] as const
  const matched = known.find(value => value === code)
  if (matched) return fileCliError(matched)
  const status = fileProblem(error).status
  const mapped: FileCliError = status === 'too_large' ? 'file_limit_exceeded' : status === 'denied' || status === 'missing'
    ? 'file_invalid_path' : status === 'busy' ? 'file_not_ready' : 'file_failed'
  return fileCliError(mapped)
}

export class FileProposals {
  private work = new Map<string, Work>()
  private jobs = new Map<string, Job>()
  private active = new Set<string>()
  private roots = new Map<string, Promise<void>>()
  private opening = 0
  private previewsReady?: Promise<void>
  private receipts = new Map<string, { ref: FileRef; path: string; source: string; fingerprint: string }>()
  private actions = new Set<string>()
  private updates: Promise<unknown> = Promise.resolve()

  constructor(private deps: Dependencies) {}

  edit(actor: Actor, ref: FileRef, input: ProposalInput | undefined, authorized: () => boolean): FileCliResult {
    try {
      const grant = this.deps.grant(actor)
      if (!grant) return { ok: false, untrusted: true, error: 'work_root_not_granted',
        hint: 'Reinicie o agente com acesso aos arquivos. Se a sessão estiver em modo somente leitura, escolha um modo que permita editar a cópia.' }
      const { record, signal, status } = this.deps.cards.editing(ref)
      if (!input && !record.revision && status === 'capturing') return this.processing(null)
      if (input && extname(input.path).toLowerCase() === '.pdf')
        return fileCliError('file_unsupported')
      if (input?.requestId) {
        if (!this.deps.validateRequest) return fileCliError('file_request_not_found')
        this.deps.validateRequest(ref, actor.agentId, input.requestId)
      }
      const owner = actorKey(actor)
      const pair = JSON.stringify([owner, fileKey(ref)])
      const key = JSON.stringify([owner, fileKey(ref), input?.path, input?.summary, input?.requestId, input ? null : record.revision])
      const pending = this.jobs.get(key)
      if (pending) {
        if (pending.result) { this.jobs.delete(key); return pending.result }
        return this.processing(record.revision)
      }
      if (this.active.has(pair)) return this.processing(record.revision)
      if (this.active.size >= limit) return fileCliError('file_queue_full')
      const abort = new AbortController()
      const deadline = AbortSignal.any([signal, abort.signal, AbortSignal.timeout(60_000)])
      const current = () => {
        deadline.throwIfAborted()
        if (!authorized()) throw new Error('file_not_connected')
      }
      const job: Job = { actor: actor.agentId, ref, pair, abort }
      this.jobs.set(key, job)
      this.active.add(pair)
      setImmediate(async () => {
        try {
          current()
          job.result = input
            ? await this.propose(pair, ref, grant, input, deadline, current)
            : await this.copy(pair, owner, ref, grant.root, deadline, current)
        } catch (error) { job.result = cliFailure(error) }
        finally { this.active.delete(pair) }
        for (const [oldKey, old] of this.jobs) {
          if (this.jobs.size <= 64) break
          if (old.result && old !== job) this.jobs.delete(oldKey)
        }
        const expire = setTimeout(() => { if (this.jobs.get(key) === job) this.jobs.delete(key) }, 60_000)
        expire.unref()
      })
      return this.processing(record.revision)
    } catch (error) { return cliFailure(error) }
  }

  private processing(revision: string | null): FileCliResult {
    return { ok: true, untrusted: true, status: 'processing', revision, retry_after_ms: FILE_RETRY_AFTER_MS }
  }

  private async copy(pair: string, actor: string, ref: FileRef, root: string, signal: AbortSignal, current: () => void): Promise<FileCliResult> {
    const { record } = this.deps.cards.editing(ref)
    const { revision: base, bytes, format, source_path: source } = record
    if (!base || bytes === null) throw new Error('file_not_ready')
    const previous = this.work.get(pair)
    if (previous?.base === base && previous.source === source && previous.format === format) {
      const stat = await inspectSource(previous.path).catch(() => undefined)
      current()
      if (stat?.nlink === 1n && fingerprint(stat) === previous.initial)
        return { ok: true, untrusted: true, path: previous.path, revision: base }
    }
    const id = randomUUID()
    const directory = join(root, 'edit-' + id)
    const path = join(directory, 'trabalho.' + format)
    let pinned: Stage | undefined
    let created = false
    let complete = false
    try {
      let ready = this.roots.get(root)
      if (!ready) {
        ready = this.cleanRoot(root)
        this.roots.set(root, ready)
      }
      await ready
      await inspectLocal(root, true)
      await mkdir(directory, { mode: 0o700 })
      created = true
      if (format === 'docx' || format === 'pptx' || format === 'xlsx') pinned = await this.deps.snapshots.pinBase(ref, base, bytes, id)
      const zone = await readZone(source).catch(error => {
        if (fileProblem(error).status === 'missing') return null
        throw error
      })
      await publishCopy(path, () => this.deps.snapshots.open(ref, base, bytes), current, signal)
      const initial = fingerprint(await inspectSource(path))
      current()
      const latest = this.deps.cards.editing(ref).record
      if (latest.revision !== base || latest.format !== format || latest.source_path !== source) throw new Error('file_not_ready')
      this.work.set(pair, { ref, id, actor, path, format, base, source, zone, pinned, initial })
      complete = true
      if (previous) await this.retire(pair, previous)
      return { ok: true, untrusted: true, path, revision: base }
    } finally {
      if (!complete && pinned) await this.deps.snapshots.discard(pinned)
      if (!complete && created) await this.cleanWorkDir(directory)
    }
  }

  private async propose(pair: string, ref: FileRef, grant: Grant, input: ProposalInput,
      signal: AbortSignal, current: () => void): Promise<FileCliResult> {
    const path = localPath(input.path)
    const directory = dirname(path)
    if (!samePath(dirname(directory), grant.root)) throw invalidPath()
    const work = this.work.get(pair)
    if (!work || !samePath(dirname(work.path), directory)) {
      const { record } = this.deps.cards.editing(ref)
      const directoryName = comparable(basename(directory))
      const existing = pendingProposals(record).find(saved => saved.author.id === grant.author.id &&
        workName.test(directoryName) && saved.workId === directoryName.slice('edit-'.length) &&
        saved.workFile !== undefined && samePath(saved.workFile, basename(path)) &&
        saved.summary === (input.summary ?? '') && saved.requestId === input.requestId)
      if (existing) return { ok: true, untrusted: true, proposal: this.deps.cards.state(ref)!.proposals!.find(p => p.id === existing.id)! }
      if (extname(path).toLowerCase() === '.pdf' || this.deps.cards.editing(ref).record.format === 'pdf')
        throw new Error('file_unsupported')
      throw new Error('file_work_not_found')
    }
    const { format } = work
    if (format === 'pdf') throw new Error('file_unsupported')
    if (extname(path).toLowerCase() !== '.' + format) throw new Error('file_format_mismatch')
    if ((await inspectSource(path)).nlink !== 1n) throw invalidPath()
    const stage = await this.deps.snapshots.capture(path, signal, true)
    try {
      if ((await inspectSource(path)).nlink !== 1n) throw invalidPath()
      const base = work.pinned
      const xlsxDiff = await this.deps.extractor.validateProposal({ format, bytes: stage.bytes }, signal,
        () => this.deps.snapshots.openStage(stage), { base: base && { bytes: base.bytes, open: () => this.deps.snapshots.openStage(base) } })
      if (format === 'xlsx' && !xlsxDiff) throw new Error('file_extraction_failed')
      const result: FileCliResult = await this.update(async () => {
        current()
        const { record } = this.deps.cards.editing(ref)
        const proposals = pendingProposals(record)
        const summary = input.summary ?? ''
        let saved = proposals.find(p => p.workId === work.id && p.hash === stage.hash && p.summary === summary && p.requestId === input.requestId)
        if (!saved) {
          if (proposals.length >= limit || proposals.filter(proposal => proposal.author.id === grant.author.id).length >= FILE_PROPOSAL_AUTHOR_LIMIT)
            throw new Error('file_limit_exceeded')
          const installed = await this.deps.snapshots.install(ref, stage, proposalPrefix)
          saved = { id: randomUUID(), hash: stage.hash, bytes: stage.bytes, format, base: work.base,
            summary, author: grant.author, zone: work.zone, source: work.source, workId: work.id, workFile: basename(path),
            ...(input.requestId ? { requestId: input.requestId } : {}), ...(xlsxDiff ? { xlsxDiff } : {}) }
          try {
            current()
            this.deps.cards.updateProposals(ref, [...proposals, saved])
          } catch (error) {
            if (installed) await this.deps.snapshots.remove(ref, stage.hash, proposalPrefix)
            throw error
          }
        }
        return { ok: true, untrusted: true, proposal: this.deps.cards.state(ref)!.proposals!.find(p => p.id === saved.id)! }
      })
      this.work.delete(pair)
      await this.retire(pair, work)
      return result
    } finally { await this.deps.snapshots.discard(stage) }
  }

  private require({ workspaceId, nodeId, proposalId }: FileProposalInput) {
    const ref = { workspaceId, nodeId }
    const editing = this.deps.cards.editing(ref)
    const proposal = pendingProposals(editing.record).find(value => value.id === proposalId)
    if (!proposal) throw new Error('file_proposal_not_found')
    return { ...editing, ref, proposal }
  }

  snapshot(ref: FileRef, hash: string, proposalId: string) {
    const proposal = this.deps.cards.state({ workspaceId: ref.workspaceId, nodeId: ref.nodeId })
      ?.proposals?.find(p => p.id === proposalId && p.hash === hash)
    if (proposal) return { format: proposal.format, bytes: proposal.bytes }
  }

  async discard(input: FileProposalInput): Promise<void> {
    await this.update(async () => {
      const { ref, proposal, record } = this.require(input)
      if (this.actions.has(fileKey(ref))) throw new Error('file_not_ready')
      const remaining = pendingProposals(record).filter(value => value.id !== proposal.id)
      this.deps.cards.updateProposals(ref, remaining)
      this.deps.revokeView(ref, proposal.id)
      if (!remaining.some(value => value.hash === proposal.hash)) await this.deps.snapshots.remove(ref, proposal.hash, proposalPrefix)
    })
  }

  private update<T>(action: () => Promise<T>): Promise<T> {
    const task = this.updates.then(action)
    this.updates = task.catch(() => {})
    return task
  }

  async save(input: FileProposalInput, pick: (path: string, format: string) => Promise<string | null>) {
    const { ref, proposal, record, signal } = this.require(input)
    const key = fileKey(ref)
    if (this.actions.has(key)) throw new Error('file_not_ready')
    this.actions.add(key)
    try {
      const source = record.source_path
      const name = basename(source, extname(source)).slice(0, 200)
      const picked = await pick(join(dirname(source), name + ' - proposta.' + proposal.format), proposal.format)
      if (!picked) return null
      let target: string
      try { target = localPath(picked) } catch { throw invalidPath() }
      const current = () => {
        const latest = this.require(input)
        if (latest.record.source_path !== source) throw new Error('file_not_ready')
        if (samePath(target, latest.record.source_path) || samePath(target, proposal.source)) throw invalidPath()
      }
      current()
      if (extname(target).toLowerCase() !== '.' + proposal.format) throw new Error('file_format_mismatch')
      await this.output(ref, proposal, target, current, signal)
      const receipt = randomUUID()
      if (!signal.aborted) {
        this.receipts.set(receipt, { ref, path: target, source, fingerprint: fingerprint(await inspectSource(target)) })
        if (this.receipts.size > 100) this.receipts.delete(this.receipts.keys().next().value!)
      }
      return { receipt, name: basename(target) }
    } finally { this.actions.delete(key) }
  }

  async follow(input: FileSavedCopyInput) {
    const { workspaceId, nodeId, receipt } = input
    const ref = { workspaceId, nodeId }
    const saved = this.receipts.get(receipt)
    if (!saved || fileKey(saved.ref) !== fileKey(ref) || this.deps.cards.editing(ref).record.source_path !== saved.source)
      throw new Error('file_not_ready')
    const state = await this.deps.cards.locate(ref, async () => {
      const target = await validateSelection(saved.path)
      if (fingerprint(await inspectSource(saved.path)) !== saved.fingerprint) throw new Error('file_not_ready')
      return target
    }, async () => true, saved.fingerprint)
    this.receipts.delete(receipt)
    return state
  }

  async openExternal(input: FileProposalInput, launch: (path: string) => Promise<string>) {
    const { ref, proposal, signal } = this.require(input)
    const path = join(this.deps.previewRoot, 'proposal-' + randomUUID() + '.' + proposal.format)
    if (this.opening >= limit) throw new Error('file_limit_exceeded')
    this.opening++
    let created = false
    try {
      await (this.previewsReady ??= this.cleanPreviews())
      await this.output(ref, proposal, path, () => this.require(input), signal)
      created = true
      await chmod(path, 0o400)
      this.require(input)
      signal.throwIfAborted()
      if (await launch(path)) throw new Error('file_shell_failed')
    } catch (error) {
      if (created) await removePreview(path)
      throw error
    } finally { this.opening-- }
  }

  open(ref: FileRef, hash: string, bytes: number) {
    return this.deps.snapshots.open(ref, hash, bytes, proposalPrefix)
  }

  private async output(ref: FileRef, proposal: SavedProposal, target: string, current: () => void, signal: AbortSignal) {
    const zone = await readZone(proposal.source) ?? proposal.zone
    current()
    if (process.platform === 'win32') {
      return this.deps.snapshots.publishWindows(ref, proposal.hash, proposal.bytes, proposalPrefix, target, zone, signal, current, this.deps.publishWindows)
    }
    return publishCopy(target, () => this.open(ref, proposal.hash, proposal.bytes), current, signal)
  }

  revokeAgent(agentId: string): void {
    this.revoke(job => job.actor === agentId, work => work.actor.startsWith(agentId + ':'))
  }

  revokeFiles(matches: (ref: FileRef) => boolean): void {
    this.revoke(job => matches(job.ref), work => matches(work.ref))
    for (const [id, value] of this.receipts) if (matches(value.ref)) this.receipts.delete(id)
  }

  private revoke(jobMatches: (job: Job) => boolean, workMatches: (work: Work) => boolean): void {
    for (const [key, job] of this.jobs) {
      if (!jobMatches(job)) continue
      this.jobs.delete(key)
      job.abort.abort()
    }
    for (const [key, work] of this.work) {
      if (!workMatches(work)) continue
      this.work.delete(key)
      void this.removeWork(work)
    }
  }

  close(): void {
    this.revokeFiles(() => true)
  }

  private async retire(pair: string, work: Work): Promise<void> {
    for (const [key, job] of this.jobs) {
      if (job.pair === pair && job.result && 'path' in job.result && job.result.path === work.path) this.jobs.delete(key)
    }
    await this.removeWork(work)
  }

  private async cleanPreviews() {
    await inspectLocal(dirname(this.deps.previewRoot), true)
    await mkdir(this.deps.previewRoot, { recursive: true, mode: 0o700 })
    await inspectLocal(this.deps.previewRoot, true)
    for (const name of await readdir(this.deps.previewRoot)) {
      if (previewName.test(name)) await removePreview(join(this.deps.previewRoot, name))
    }
  }

  private async cleanRoot(root: string) {
    await inspectLocal(root, true)
    for (const name of await readdir(root)) if (workName.test(name)) await this.cleanWorkDir(join(root, name))
  }

  private async cleanWorkDir(directory: string) {
    try {
      await inspectLocal(directory, true)
      for (const name of await readdir(directory)) await removeOutput(join(directory, name))
      await rmdir(directory)
    } catch { /* Startup can sweep abandoned work directories. */ }
  }

  private async removeWork(work: Work) {
    if (work.pinned) await this.deps.snapshots.discard(work.pinned)
    await this.cleanWorkDir(dirname(work.path))
  }
}
