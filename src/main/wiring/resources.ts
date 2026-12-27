import type { Input, WebContents } from 'electron'
import { z } from 'zod'
import type { CanvasNode } from '../../../packages/protocol'
import { ResourceMeter, summarize, type CardProcesses } from '../resources'
import { unloadBlock, type CardWork } from '../unload'
import { UnloadedCards } from '../unloaded-cards'
import type { ComponentInstance } from '../components/bridge'
import type { Dispatcher } from '../dispatcher'
import { agentPids, type EngineLink } from '../engine-client'
import type { Components } from './components'
import type { Core } from './core'
import type { FileWiring } from './files'
import type { Edges } from './portal'
import type { ShowcaseWiring } from './showcase'

// A page's processes: its own and those of the frames Chromium isolated from it.
const pagePids = (guest: WebContents | undefined) => guest && !guest.isDestroyed() ? [...new Set(guest.mainFrame.framesInSubtree.map(frame => frame.osProcessId))] : []

// The app's own chords, the ones the command palette takes on the window: Ctrl/Cmd+Shift+P and Ctrl/Cmd+K.
const appShortcut = (input: Input) => {
  if (input.type !== 'keyDown' || input.alt || !(input.control || input.meta)) return null
  const key = input.key.toLowerCase()
  return key === 'p' && input.shift || key === 'k' && !input.shift ? { key, shiftKey: input.shift } : null
}
// Pressed inside an embedded page (a component's frame, or the <webview> of a Portal, a Vitrine or an Arquivo), the page
// would keep them: main takes them before it and the preload repeats them on the window. Only real keys come through
// before-input-event; an event a page's script makes never leaves the page, and an agent's portal keys carry no modifier.
export function forwardShortcuts(embedder: WebContents) {
  // A site in a guest keeps its own Ctrl+K (search in many web apps): from a guest only the palette chord is taken.
  const forward = (event: { preventDefault(): void }, input: Input, paletteOnly = false) => {
    const shortcut = appShortcut(input)
    if (!shortcut || paletteOnly && shortcut.key !== 'p') return
    event.preventDefault()
    if (input.isAutoRepeat || embedder.isDestroyed()) return
    embedder.focus()
    embedder.send('app:shortcut', shortcut)
  }
  embedder.on('before-input-event', (event, input) => {
    const frame = embedder.focusedFrame
    if (frame && frame !== embedder.mainFrame) forward(event, input)
  })
  embedder.on('did-attach-webview', (_event, guest) => { if (!guest.isDestroyed()) guest.on('before-input-event', (event, input) => forward(event, input, true)) })
}

// The Recursos panel: what each card's processes use (F2), read only when the panel asks, and whether a card can be
// unloaded now (F1). The renderer unloads it by unmounting its page.
export function wireResources(core: Core, { portals }: Edges, files: FileWiring, showcases: ShowcaseWiring, components: Components, dispatcher: Dispatcher, engine: EngineLink) {
  const { store, terminals, window, id, handle } = core
  const meter = new ResourceMeter()
  const portalGuest = (workspaceId: string, portalId: string) => { try { return portals.guest(portals.lifecycle.snapshot({ workspaceId, portalId }).binding) } catch { return undefined } }
  // The conversations with an open session on a card, or (null) on none. Not connected, the mirror's pids may be of
  // processes that ended.
  const sessions = (workspaceId: string, nodeId: string | null) => !engine.connected ? [] : core.conversations.list(workspaceId).filter(each => each.nodeId === nodeId)
    .map(each => ({ id: each.id, title: each.title ?? 'Conversa sem título', pids: agentPids(engine.mirror, each.engineAgent) })).filter(each => each.pids.length)
  const processes = (workspaceId: string, node: CanvasNode): Pick<CardProcesses, 'roots' | 'pids' | 'conversations'> => {
    if (node.type === 'terminal') { const pid = terminals.pid(String(node.data.sessionId)); return { roots: pid ? [pid] : [], pids: [] } }
    if (node.type === 'portal') return { roots: [], pids: pagePids(portalGuest(workspaceId, node.id)) }
    if (node.type === 'file') return { roots: [], pids: pagePids(files.guest({ workspaceId, nodeId: node.id })) }
    if (node.type === 'showcase') return { roots: [], pids: pagePids(showcases.guest({ workspaceId, nodeId: node.id })) }
    if (node.type === 'component') {
      const frame = components.instance(workspaceId, node.id)?.frame?.frameTreeNodeId
      const pid = window.webContents.mainFrame.framesInSubtree.find(each => each.frameTreeNodeId === frame)?.osProcessId
      return { roots: [], pids: pid ? [pid] : [] }
    }
    if (node.type === 'agent') { const open = sessions(workspaceId, node.id); return { roots: open.flatMap(each => each.pids), pids: [], conversations: open.map(({ id, pids }) => ({ id, pids })) } }
    return { roots: [], pids: [] }
  }
  handle('resources:sample', async () => {
    const table = await meter.sample()
    return summarize({
      ...table, main: process.pid, renderer: window.webContents.getOSProcessId(),
      workspaces: store.list().filter(workspace => !workspace.closed).map(workspace => ({
        id: workspace.id, name: workspace.name,
        cards: workspace.layout.nodes.filter(node => node.type !== 'note').map(node => ({ id: node.id, title: String(node.data.title ?? node.type), type: node.type, ...processes(workspace.id, node) } as CardProcesses))
          .concat(sessions(workspace.id, null).map(({ id, title, pids }) => ({ id, title, type: 'conversation', roots: pids, pids: [] })))
      }))
    })
  })
  forwardShortcuts(window.webContents)
  // Typing in a component's page: the window's keys while the focus is in its frame.
  const typed = new WeakSet<ComponentInstance>()
  window.webContents.on('before-input-event', (_event, input) => {
    if (input.type !== 'keyDown' || input.key.length !== 1) return
    const frame = window.webContents.focusedFrame
    if (!frame || frame === window.webContents.mainFrame) return
    const card = components.cards().find(each => each.frame?.frameTreeNodeId === frame.frameTreeNodeId)
    if (card) typed.add(card)
  })
  const unloaded = new UnloadedCards({
    kind: (workspaceId, nodeId) => store.workspace(workspaceId).layout.nodes.find(node => node.id === nodeId)?.type,
    connected: (agentId, nodeId) => core.requests.connected(agentId, nodeId),
    reload: nodeIds => { if (!window.isDestroyed()) window.webContents.send('card:load', nodeIds) },
    // A Portal's binding changes as its saved address commits: ready only after that.
    ready: (workspaceId, nodeId) => {
      const node = store.workspace(workspaceId).layout.nodes.find(each => each.id === nodeId)
      if (node?.type === 'component') return components.instance(workspaceId, nodeId)?.connected === true
      try { const state = portals.lifecycle.snapshot({ workspaceId, portalId: nodeId }); return state.attached && (!node?.data.url || /^https?:/.test(state.url)) } catch { return false }
    }
  })
  dispatcher.useUnloaded(unloaded)
  handle('card:unloaded', ids => unloaded.set(z.array(z.string().uuid()).parse(ids)))
  // A reloaded window mounts every card again.
  window.webContents.on('did-navigate', () => unloaded.set([]))
  const work = (workspaceId: string, nodeId: string): CardWork => {
    const { nodes, edges } = store.workspace(workspaceId).layout, type = nodes.find(node => node.id === nodeId)?.type
    const users = new Set(nodes.filter(node => node.type === 'agent').map(node => node.id))
    const linked = edges.some(edge => (edge.source === nodeId && users.has(edge.target)) || (edge.target === nodeId && users.has(edge.source)))
    if (type === 'component') { const instance = components.instance(workspaceId, nodeId); return { linked, typed: !!instance && typed.has(instance), ...components.work(workspaceId, nodeId) } }
    if (type === 'showcase') return { linked, audible: showcases.guest({ workspaceId, nodeId })?.isCurrentlyAudible() }
    if (type !== 'portal') return { linked }
    const portal = { workspaceId, portalId: nodeId }
    let driven = false
    try { const state = portals.lifecycle.snapshot(portal); driven = state.driving || state.driver !== null } catch { /* Never opened. */ }
    return { linked, driven, typed: portals.typed(portal), downloading: portals.downloads(portal).some(download => download.state === 'progressing'), audible: portalGuest(workspaceId, nodeId)?.isCurrentlyAudible() }
  }
  handle('card:unload-block', (workspace, node, idle) => unloadBlock(work(id.parse(workspace), id.parse(node)), z.boolean().parse(idle)))
}
