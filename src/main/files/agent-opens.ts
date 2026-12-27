import { realpath } from 'node:fs/promises'
import { FILE_MAX_BYTES, FILE_OPENS_PER_MINUTE, FILE_OPEN_CARDS, FileCliOpen, fileCliError, type FileCliError, type FileCliResult } from '../../../packages/protocol/file'
import type { CanvasNode } from '../../../packages/protocol'
import type { Requests } from '../requests'
import type { ManagedSession, SessionRegistry } from '../session-registry'
import type { Store } from '../store'
import { publicCard } from './agent-reads'
import { agentSelection } from './paths'
import type { FileRecords } from './records'
import type { FileCards } from './service'

type Actor = { workspaceId: string; agentId: string; generation: number }
type Dependencies = {
  store: Pick<Store, 'workspace'>
  registry: Pick<SessionRegistry, 'get'>
  requests: Pick<Requests, 'connected' | 'linkActivity'>
  records: Pick<FileRecords, 'list'>
  cards: Pick<FileCards, 'create' | 'state'>
  live(actor: Actor): boolean
  // The folder the conversation works in: its worktree, else the project's.
  folder(session: ManagedSession): string
  now?(): number
}
const WIDTH = 460, HEIGHT = 560, GAP = 40
const HINTS: Partial<Record<FileCliError, string>> = {
  file_invalid_path: 'Not a plain local file: give the path of a regular file in your project folder, with no direction marks in its name.',
  file_outside_project: 'Only files inside your project folder or worktree: save or copy the file there and open that one, or ask the user to open it in a File card.',
  file_path_not_found: 'No such file: check the path (a relative one starts at your folder), or save the file first.',
  file_unsupported: 'A File card opens PDF, TXT, DOCX, PPTX and XLSX. For HTML, images, audio, video, Markdown or other text use show.',
  file_limit_exceeded: `Too large: a File card takes up to ${FILE_MAX_BYTES / 1024 / 1024} MiB.`,
  file_card_limit: `No room for another File card: the most is ${FILE_OPEN_CARDS} linked to your card, and 100 cards on the canvas. Ask the user to remove some.`,
  file_rate_limited: `The most is ${FILE_OPENS_PER_MINUTE} per minute: wait a minute, and do not retry in a loop.`,
  file_unauthorized: 'Your card is not on the canvas of an open project.'
}
const refused = (error: FileCliError): FileCliResult => ({ ...fileCliError(error), ...(HINTS[error] ? { hint: HINTS[error] } : {}) })

// Contrato 6.6, file.open: an agent puts a file of its folder on the canvas, in a File card linked to its own.
export class FileAgentOpens {
  private asked = new Map<string, number[]>()

  constructor(private deps: Dependencies) {}

  async run(actor: Actor, input: unknown): Promise<FileCliResult> {
    try { return await this.open(actor, input) }
    catch (error) {
      const code = error instanceof Error ? error.message as FileCliError : 'file_failed'
      return Object.hasOwn(HINTS, code) ? refused(code) : fileCliError('file_failed')
    }
  }

  private async open(actor: Actor, input: unknown): Promise<FileCliResult> {
    const { store, registry, requests, records, cards } = this.deps, { workspaceId } = actor
    if (!this.deps.live(actor)) return refused('file_unauthorized')
    // Before anything else is looked at: refused ones count too.
    if (!this.allowed(actor.agentId)) return refused('file_rate_limited')
    const parsed = FileCliOpen.safeParse(input)
    if (!parsed.success) return fileCliError('file_invalid_arguments')
    // Before the disk: the answers about a file are only for an agent with a card.
    if (!this.placed(actor)) return refused('file_unauthorized')
    const folder = this.deps.folder(registry.get(actor.agentId))
    const source = await agentSelection(parsed.data.path, folder, [folder, store.workspace(workspaceId).cwd])
    // A card the person opened keeps the case they gave: its real path says whether it is this file, or another one in a
    // case-sensitive folder.
    const respelled = new Set<string>()
    for (const { source_path } of records.list(workspaceId))
      if (source_path !== source.source_path && source_path.toLowerCase() === source.source_path.toLowerCase() &&
        await realpath(source_path).catch(() => undefined) === source.source_path) respelled.add(source_path)
    // From here on nothing waits: what is linked now is counted, and the card and its edge are written, together.
    if (!this.deps.live(actor)) return refused('file_unauthorized')
    const placed = this.placed(actor)
    if (!placed) return refused('file_unauthorized')
    const { layout, caller } = placed
    const linked = layout.nodes.filter(node => node.type === 'file' && requests.connected(actor.agentId, node.id))
    const known = new Set(records.list(workspaceId).filter(row => row.source_path === source.source_path || respelled.has(row.source_path)).map(row => row.node_id))
    const existing = linked.find(node => known.has(node.id))
    if (!existing && (linked.length >= FILE_OPEN_CARDS || layout.nodes.length >= 100)) return refused('file_card_limit')
    const node = existing ?? cards.create({ workspaceId, position: beside(caller, layout.nodes), width: WIDTH, height: HEIGHT }, source, caller.id).node
    const state = cards.state({ workspaceId, nodeId: node.id })
    if (!state) return fileCliError('file_failed')
    requests.linkActivity?.(actor.agentId, node.id)
    return { ok: true, untrusted: true, file: publicCard({ nodeId: node.id, title: String(node.data.title) }, state), created: !existing }
  }

  // The card the conversation is on now, in the saved layout.
  private placed({ workspaceId, agentId }: Actor) {
    const { layout } = this.deps.store.workspace(workspaceId), { engineNode } = this.deps.registry.get(agentId)
    const caller = layout.nodes.find(node => node.type === 'agent' && node.id === engineNode)
    return caller && { layout, caller }
  }

  private allowed(agentId: string): boolean {
    const now = (this.deps.now ?? Date.now)()
    for (const [id, times] of this.asked) {
      const recent = times.filter(at => at > now - 60_000)
      if (recent.length) this.asked.set(id, recent); else this.asked.delete(id)
    }
    const recent = this.asked.get(agentId) ?? []
    if (recent.length >= FILE_OPENS_PER_MINUTE) return false
    this.asked.set(agentId, [...recent, now])
    return true
  }
}

// To the right of the agent's card, below whatever is already there.
function beside(caller: CanvasNode, nodes: CanvasNode[]): { x: number; y: number } {
  const x = caller.position.x + (caller.width ?? 480) + GAP
  let y = caller.position.y
  for (;;) {
    const hit = nodes.find(({ position, width, height }) => position.x < x + WIDTH && position.x + (width ?? WIDTH) > x && position.y < y + HEIGHT && position.y + (height ?? HEIGHT) > y)
    if (!hit) return { x, y }
    y = hit.position.y + (hit.height ?? HEIGHT) + GAP
  }
}
