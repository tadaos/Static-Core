import type { CanvasNode, CardArea, TerminalOptions as Options } from '../../../packages/protocol'
import { cleanName, uniqueName } from '../../../packages/protocol/card-names'
import { api } from '../api'
import { normalizeTitle } from '../card-title'
import type { Layouts } from '../card-actions'
import type { AgentStart } from '../engine/agent-start'
import { startupMessage } from '../startup-message'
import { AgentOptions } from './AgentOptions'
import { ADAPTER_NAMES } from './conversations-view'
import { NoteOptions } from './NoteOptions'
import { TerminalOptions, type Named } from './TerminalOptions'

// Where the options modal belongs: it acts on that workspace's card even if the user switched workspaces meanwhile.
// area: a Terminal (or an agent card, agent) still to be created in that drawn area (A1c); cwd: in that worktree, picked in
// the worktrees panel, so the new card is then shown; cancelled: called when it closes without making the card.
export type OptionsTarget = { workspaceId: string; nodeId: string } | { workspaceId: string; area: CardArea; agent?: true; cwd?: string; cancelled?: () => void }
const DRAFT = { title: 'Terminal', startup: '', autoRun: false }
// The options modal of a card (A1b): a Terminal's go to main (card:configure, after the card itself was saved); a
// note's name and color are the renderer's own data. A drawn Terminal is created by main with its options
// (terminal:create), which also runs its startup; the card joins the local layout as main saved it.
export function CardOptions({ target, workspaceCwd, layouts, warn, addAgent, onCreated, onClose }: { target: OptionsTarget; workspaceCwd: string; layouts: Layouts; warn(message: string): void; addAgent(area: CardArea, title: string, start: AgentStart, cwd: string): string | undefined; onCreated(nodeId: string): void; onClose(): void }) {
  const titles = (except?: string) => (layouts.get(target.workspaceId)?.nodes ?? []).filter(other => other.id !== except).map(other => String(other.data.title))
  // A new Terminal's name is explicit (terminal:create exact): it starts as a free default; a repeated one is refused.
  if ('area' in target && target.agent) return <AgentOptions suggest={adapter => uniqueName(ADAPTER_NAMES[adapter], titles())} warn={warn} workspace={target.workspaceId} cwd={target.cwd} onClose={onClose} normalize={input => normalizeTitle(input, titles())} save={(title, start, cwd, note) => {
    const nodeId = addAgent(target.area, title, start, cwd)
    if (nodeId) onCreated(nodeId)
    if (note) warn(note)
  }}/>
  if ('area' in target) return <TerminalOptions data={{ ...DRAFT, title: uniqueName(DRAFT.title, titles()), cwd: target.cwd }} workspace={target.workspaceId} workspaceCwd={workspaceCwd} onClose={onClose} normalize={input => normalizeTitle(input, titles())} save={async (options, note) => {
    const { workspaceId, area } = target
    await layouts.settled()
    const created = await api.createTerminal(workspaceId, options, area)
    const layout = layouts.get(workspaceId)
    const node: CanvasNode = { id: created.nodeId, type: 'terminal', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { ...options, title: created.title, program: 'pwsh', sessionId: created.sessionId } }
    if (layout) layouts.set(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
    onCreated(created.nodeId)
    const message = startupMessage(created.startup), notices = [note, message && `${created.title}: ${message}`].filter(Boolean)
    if (notices.length) warn(notices.join(' '))
  }}/>
  const { workspaceId, nodeId } = target
  const node = layouts.get(workspaceId)?.nodes.find(node => node.id === nodeId)
  if (!node) return null
  const normalize = (input: string): Named => normalizeTitle(input, titles(nodeId))
  const change = (data: (node: CanvasNode) => Record<string, unknown>) => {
    const layout = layouts.get(workspaceId)
    if (layout) layouts.set(workspaceId, { ...layout, nodes: layout.nodes.map(node => node.id === nodeId ? { ...node, data: data(node) as CanvasNode['data'] } : node) })
  }
  if (node.type === 'terminal') return <TerminalOptions data={node.data} workspaceCwd={workspaceCwd} normalize={normalize} onClose={onClose} save={async (options: Options) => {
    await layouts.settled()
    await api.configureCard(workspaceId, nodeId, options)
    // The local copy follows what main saved (title cleaned as main does); a later layout save keeps main's values anyway.
    change(node => { const { cwd: _, ...data } = node.data; return { ...data, ...options, title: cleanName(options.title) } })
  }}/>
  // The name is main's (card:rename, only when it changed); the color is the renderer's. A refused name changes nothing
  // and its error stays in the modal (NoteOptions shows what save throws).
  return <NoteOptions data={node.data} normalize={normalize} onClose={onClose} save={async ({ title, color }) => {
    await layouts.settled()
    const saved = title === node.data.title ? title : (await api.renameCard(workspaceId, nodeId, title)).title
    change(node => {
      const { color: _, ...data }: Record<string, unknown> = { ...node.data, title: saved }
      return color ? { ...data, color } : data
    })
  }}/>
}
