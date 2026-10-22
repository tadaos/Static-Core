import type { CanvasNode, TerminalOptions as Options } from '../../../packages/protocol'
import { api } from '../api'
import { normalizeTitle, renamedData } from '../card-title'
import type { Layouts } from '../card-actions'
import { NoteOptions } from './NoteOptions'
import { TerminalOptions, type Named } from './TerminalOptions'

// Where the options modal belongs: it acts on that workspace's card even if the user switched workspaces meanwhile.
export type OptionsTarget = { workspaceId: string; nodeId: string }
// The options modal of a card (A1b): a Terminal's go to main (card:configure, after the card itself was saved); a
// note's name and color are the renderer's own data.
export function CardOptions({ target, workspaceCwd, layouts, warn, onClose }: { target: OptionsTarget; workspaceCwd: string; layouts: Layouts; warn(message: string): void; onClose(): void }) {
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
    // The local copy follows what main saved; a later layout save keeps main's values anyway.
    change(node => { const { cwd: _, ...data } = node.data; return { ...data, ...options } })
  }}/>
  return <NoteOptions data={node.data} normalize={normalize} onClose={onClose} save={({ title, color }) => change(node => {
    const { color: _, ...data } = renamedData(node.type, node.data, title)
    return color ? { ...data, color } : data
  })}/>
}
