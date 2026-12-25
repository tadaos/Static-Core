import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { FileProposalInput, FileRef, FileSavedCopyInput } from '../../../packages/protocol/file'
import { fingerprint, inspectLocal, inspectSource, localPath, validateSelection } from './paths'
import { publishCopy, readZone, removePreview } from './proposal-output'
import { fileKey, pendingProposals, type SavedProposal } from './records'
import type { FileCards } from './service'
import type { FileSnapshots } from './snapshots'
import type { WindowsFileCopy } from './windows-copy'

const proposalPrefix = 'proposal-'
const limit = 8
const previewName = /^proposal-[a-f0-9-]{36}\.(txt|docx|pptx|xlsx)$/
type Dependencies = {
  cards: FileCards
  snapshots: FileSnapshots
  revokeView(ref: FileRef, id: string): void
  previewRoot: string
  publishWindows: WindowsFileCopy['publish']
}

const comparable = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path
const samePath = (left: string, right: string) => comparable(left) === comparable(right)
const invalidPath = () => new Error('file_invalid_path')

// Nothing creates a proposal any more (contrato 6.7): the agents that wrote them ran in terminals. The ones already
// saved with a card can still be viewed, exported, opened and discarded.
export class FileProposals {
  private opening = 0
  private previewsReady?: Promise<void>
  private receipts = new Map<string, { ref: FileRef; path: string; source: string; fingerprint: string }>()
  private actions = new Set<string>()
  private updates: Promise<unknown> = Promise.resolve()

  constructor(private deps: Dependencies) {}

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

  revokeFiles(matches: (ref: FileRef) => boolean): void {
    for (const [id, value] of this.receipts) if (matches(value.ref)) this.receipts.delete(id)
  }

  close(): void {
    this.revokeFiles(() => true)
  }

  private async cleanPreviews() {
    await inspectLocal(dirname(this.deps.previewRoot), true)
    await mkdir(this.deps.previewRoot, { recursive: true, mode: 0o700 })
    await inspectLocal(this.deps.previewRoot, true)
    for (const name of await readdir(this.deps.previewRoot)) {
      if (previewName.test(name)) await removePreview(join(this.deps.previewRoot, name))
    }
  }
}
