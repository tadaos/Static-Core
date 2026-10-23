import { app, MessageChannelMain, protocol, webContents, type MessagePortMain } from 'electron'
import { join } from 'node:path'
import { ComponentHandshake, ComponentId } from '../../../packages/protocol/components'
import { ComponentBridge, type ComponentPort } from '../components/bridge'
import { componentProtocol, componentScheme } from '../components/protocol'
import { listPackages, loadPackage } from '../components/packages'
import { watchComponent } from '../components/watch'
import type { Core } from './core'

// Before the app is ready: stcore-component is a standard, secure scheme with fetch and CORS (never bypassCSP).
export function registerComponentScheme() { protocol.registerSchemesAsPrivileged([componentScheme]) }

// The theme a component gets in /__sdk/theme.css (§6.4 §6): today's colors until the visual identity (C1).
const theme = () => ({
  '--stcore-bg': '#12151d', '--stcore-surface': '#1b2130', '--stcore-border': '#424e68', '--stcore-fg': '#e0e5f0',
  '--stcore-muted': '#9ba8bd', '--stcore-accent': '#88a6ff', '--stcore-warn': '#e6d9a8', '--stcore-danger': '#ffa3ad',
  '--stcore-font': 'Segoe UI, system-ui, sans-serif', '--stcore-mono': 'Cascadia Mono, Consolas, monospace'
})

// Custom components (§6.4, B2 part 1): the packages installed under <userData>/components, one reserved instance per
// card, its document served by the stcore-component protocol and bound to its iframe on the first authorized
// navigation, and the handshake through the window's main frame. The port goes from main to the preload, which hands
// it only to the iframe of that instance. A change in the package's files invalidates the instance at once and tells
// the card (reload for files; the manifest asks for review).
export function wireComponents(core: Core) {
  const { store, window, id, handle } = core
  const directory = join(app.getPath('userData'), 'components')
  const node = (workspace: unknown, nodeId: unknown) => {
    const workspaceId = id.parse(workspace), saved = store.workspace(workspaceId)
    const card = saved.layout.nodes.find(each => each.id === id.parse(nodeId) && each.type === 'component')
    if (saved.closed || !card) throw new Error('component_not_found')
    return { workspaceId, nodeId: card.id, componentId: ComponentId.parse(card.data.componentId) }
  }
  const send = (channel: string, value: unknown) => { if (!window.isDestroyed()) window.webContents.send(channel, value) }
  // Instances ended by the card's own flow (a new reservation, its unmount, a change in the package, which the card
  // learns from component:changed). Any other end (the component navigating itself, a protocol error) is told to the
  // card: it shows Desconectado.
  const expected = new Set<string>()
  const end = (instance: string) => { expected.add(instance); bridge.destroy(instance); expected.delete(instance) }
  const bridge = new ComponentBridge({
    channel: () => new MessageChannelMain() as unknown as { port1: ComponentPort; port2: ComponentPort },
    transfer: (embedder, message, port) => {
      const contents = webContents.fromId(embedder)
      if (!contents || contents.isDestroyed()) throw new Error('component_transport_failed')
      contents.postMessage('component:port', message, [port as unknown as MessagePortMain])
    },
    escape: binding => send('component:escape', { workspaceId: binding.workspaceId, nodeId: binding.nodeId }),
    destroyed: binding => { if (!expected.has(binding.instance)) send('component:revoked', { node: { workspaceId: binding.workspaceId, nodeId: binding.nodeId }, instance: binding.instance }) }
  })
  bridge.bindWindow(window.webContents)
  protocol.handle(componentScheme.scheme, componentProtocol(bridge, theme))
  // Each card's watcher and its current instance; the watcher lives as long as the card is mounted.
  const cards = new Map<string, { instance: string; stop(): void }>()
  const key = (workspaceId: string, nodeId: string) => `${workspaceId}:${nodeId}`
  const owned = (target: ReturnType<typeof node>, instance: unknown) => {
    const value = typeof instance === 'string' ? bridge.get(instance) : undefined
    if (!value || value.binding.workspaceId !== target.workspaceId || value.binding.nodeId !== target.nodeId) throw new Error('component_handshake_failed')
    return value
  }
  handle('components:list', async () => {
    const { packages, rejected } = await listPackages([directory])
    return [...packages.map(pkg => ({ id: pkg.manifest.id, name: pkg.manifest.name, icon: pkg.manifest.icon })), ...rejected.map(id => ({ id, name: id, icon: 'component', error: 'component_manifest_invalid' }))]
  })
  handle('component:reserve', async (workspace, nodeId) => {
    const target = node(workspace, nodeId)
    const pkg = await loadPackage(directory, target.componentId).catch(() => { throw new Error('component_manifest_invalid') })
    const at = key(target.workspaceId, target.nodeId), card = cards.get(at)
    // reserve ends the card's previous instance itself: an end the card asked for.
    if (card) expected.add(card.instance)
    let reservation
    try { reservation = bridge.reserve(target.workspaceId, target.nodeId, pkg, window.webContents.id) } finally { if (card) expected.delete(card.instance) }
    if (card) card.instance = reservation.binding.instance
    else {
      const entry = { instance: reservation.binding.instance, stop: () => {} }
      entry.stop = watchComponent(pkg.root, { workspaceId: target.workspaceId, nodeId: target.nodeId }, changed => send('component:changed', changed), () => end(entry.instance))
      cards.set(at, entry)
    }
    return { binding: reservation.binding, src: reservation.src, name: pkg.manifest.name }
  })
  handle('component:hello', (workspace, nodeId, instance) => { owned(node(workspace, nodeId), instance); return bridge.hello(window.webContents.id, String(instance)) })
  handle('component:echo', (workspace, nodeId, input) => {
    const message = ComponentHandshake.parse(input), value = owned(node(workspace, nodeId), message.instance)
    // The frame main bound at the authorized navigation, never one the renderer names.
    bridge.echo(window.webContents.id, value.frame!, message)
  })
  handle('component:destroy', (workspace, nodeId) => {
    const at = key(id.parse(workspace), id.parse(nodeId)), card = cards.get(at)
    if (!card) return
    cards.delete(at); card.stop(); end(card.instance)
  })
  return { close() { for (const card of cards.values()) { card.stop(); expected.add(card.instance) } cards.clear(); bridge.close() } }
}
