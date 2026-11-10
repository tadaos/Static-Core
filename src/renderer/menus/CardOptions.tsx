import type { CanvasNode, CardArea, TerminalOptions as Options } from '../../../packages/protocol'
import { cleanName } from '../../../packages/protocol/card-names'
import { api } from '../api'
import { ipcMessage, normalizeTitle, renamedData } from '../card-title'
import type { Layouts } from '../card-actions'
import { startupMessage } from '../startup-message'
import { NoteOptions } from './NoteOptions'
import { TerminalOptions, type Named } from './TerminalOptions'

// Where the options modal belongs: it acts on that workspace's card even if the user switched workspaces meanwhile.
// area: a Terminal still to be created in that drawn area (A1c).
export type OptionsTarget = { workspaceId: string; nodeId: string } | { workspaceId: string; area: CardArea }
const DRAFT = { title: 'Terminal', preset: 'shell', startup: '', autoResume: false }
// The options modal of a card (A1b): a Terminal's go to main (card:configure, after the card itself was saved); a
// note's name and color are the renderer's own data. A drawn Terminal is created by main with its options
// (terminal:create), which also runs its startup; the card joins the local layout as main saved it.
export function CardOptions({ target, workspaceCwd, layouts, warn, onClose }: { target: OptionsTarget; workspaceCwd: string; layouts: Layouts; warn(message: string): void; onClose(): void }) {
  if ('area' in target) return <TerminalOptions data={DRAFT} workspaceCwd={workspaceCwd} onClose={onClose} normalize={input => normalizeTitle(input, (layouts.get(target.workspaceId)?.nodes ?? []).map(other => String(other.data.title)))} save={async options => {
    const { workspaceId, area } = target
    await layouts.settled()
    const created = await api.createTerminal(workspaceId, options, area)
    const layout = layouts.get(workspaceId)
    const node: CanvasNode = { id: created.nodeId, type: 'terminal', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { ...options, title: created.title, program: 'pwsh', sessionId: created.sessionId } }
    if (layout) layouts.set(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
    const message = startupMessage(created.startup)
    if (message) warn(`${created.title}: ${message}`)
  }}/>
  const { workspaceId, nodeId } = target
  const node = layouts.get(workspaceId)?.nodes.find(node => node.id === nodeId)
  if (!node) return null
  let duplicate = ''
  const normalize = (input: string): Named => {
    const result = normalizeTitle(input, (layouts.get(workspaceId)?.nodes ?? []).filter(other => other.id !== nodeId).map(other => String(other.data.title)))
    duplicate = 'warning' in result && result.warning ? result.warning : ''
    return result
  }
  const change = (data: (node: CanvasNode) => Record<string, unknown>) => {
    const layout = layouts.get(workspaceId)
    if (layout) layouts.set(workspaceId, { ...layout, nodes: layout.nodes.map(node => node.id === nodeId ? { ...node, data: data(node) as CanvasNode['data'] } : node) })
    if (duplicate) warn(duplicate)
  }
  if (node.type === 'terminal') return <TerminalOptions data={node.data} workspaceCwd={workspaceCwd} normalize={normalize} onClose={onClose} save={async (options: Options) => {
    await layouts.settled()
    await api.configureCard(workspaceId, nodeId, options)
    // The local copy follows what main saved (title cleaned as main does); a later layout save keeps main's values anyway.
    change(node => { const { cwd: _, ...data } = node.data; return { ...data, ...options, title: cleanName(options.title) } })
  }}/>
  // The name is main's (card:rename, only when it changed); the color is the renderer's. A refused name changes nothing.
  return <NoteOptions data={node.data} normalize={normalize} onClose={onClose} save={({ title, color }) => void (async () => {
    await layouts.settled()
    const saved = title === node.data.title ? title : (await api.renameCard(workspaceId, nodeId, title)).title
    change(node => {
      const { color: _, ...data } = renamedData(node.type, node.data, saved)
      return color ? { ...data, color } : data
    })
  })().catch(error => warn(ipcMessage(error)))}/>
}
