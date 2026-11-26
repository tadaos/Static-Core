import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { edgeConnections } from './connections'
import { sessionServices } from './session-services'
import { Dispatcher } from './dispatcher'
import { coalesceLinkActivity } from './link-activity'

const terminal = (id: string, sessionId: string) => ({ id, type: 'terminal', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: id.slice(-4), sessionId } })

it('authorizes saved edges and reports successful note RPCs using layout node IDs', async () => {
  const store = new Store(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(store.db)
  const workspace = store.create('p', process.cwd()), other = store.create('q', process.cwd())
  const a = registry.create(workspace.id, 'pwsh'), b = registry.create(workspace.id, 'codex'), c = registry.create(workspace.id, 'claude'), elsewhere = registry.create(other.id, 'codex')
  const A = randomUUID(), B = randomUUID(), C = randomUUID(), NOTE = randomUUID(), PORTAL = randomUUID(), LONE = randomUUID(), FOREIGN = randomUUID()
  const layout = {
    nodes: [terminal(A, a.id), terminal(B, b.id), terminal(C, c.id), { id: NOTE, type: 'note', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'Nota' } }, { id: PORTAL, type: 'portal', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'Portal' } }, { id: LONE, type: 'note', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'Solta' } }],
    edges: [{ id: 'ab', source: A, target: B }, { id: 'an', source: NOTE, target: A }, { id: 'bp', source: B, target: PORTAL }]
  }
  store.saveLayout(workspace.id, layout)
  store.saveLayout(other.id, { nodes: [terminal(FOREIGN, elsewhere.id)], edges: [{ id: 'x', source: FOREIGN, target: FOREIGN }] })
  const { connected, resolve } = edgeConnections(store, registry)
  requests.connections = connected
  try {
    // Terminals, both ways; the note regardless of the edge's direction; the Portal only from the card linked to it.
    expect(connected(a.id, b.id)).toBe(true); expect(connected(b.id, a.id)).toBe(true)
    expect(connected(a.id, NOTE)).toBe(true); expect(connected(b.id, NOTE)).toBe(false)
    expect(connected(b.id, PORTAL)).toBe(true); expect(connected(a.id, PORTAL)).toBe(false)
    expect(connected(a.id, c.id)).toBe(false); expect(connected(c.id, NOTE)).toBe(false); expect(connected(a.id, LONE)).toBe(false)
    // Never itself, never a session of another workspace, never an unknown id.
    expect(connected(a.id, a.id)).toBe(false); expect(connected(a.id, elsewhere.id)).toBe(false); expect(connected(elsewhere.id, a.id)).toBe(false); expect(connected(randomUUID(), b.id)).toBe(false)
    // An invocation typed in a card is that card: it inherits the card's connections both ways.
    const invocation = registry.create(workspace.id, 'claude'); invocation.shellId = a.id
    expect(connected(invocation.id, b.id)).toBe(true); expect(connected(b.id, invocation.id)).toBe(true); expect(connected(invocation.id, NOTE)).toBe(true); expect(connected(invocation.id, a.id)).toBe(false)
    // v2 V5: a component node may be the origin (its dispatch), over the same edge; a note or Portal never is.
    const COMPONENT = randomUUID()
    store.saveLayout(workspace.id, { ...layout, nodes: [...layout.nodes, { id: COMPONENT, type: 'component', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'Trello', componentId: 'trello' } }], edges: [...layout.edges, { id: 'cb', source: COMPONENT, target: B }] })
    expect(connected(COMPONENT, b.id)).toBe(true); expect(connected(COMPONENT, a.id)).toBe(false); expect(connected(COMPONENT, COMPONENT)).toBe(false)
    expect(connected(NOTE, a.id)).toBe(false); expect(connected(PORTAL, b.id)).toBe(false)
    store.saveLayout(workspace.id, layout)
    expect(connected(COMPONENT, b.id)).toBe(false)
    // The request layer and the note services read the same answer.
    expect(requests.connected(a.id, b.id)).toBe(true)
    const services = sessionServices(store, requests, () => [])
    expect(services(a, 'note.read', { noteId: NOTE })).toEqual({ content: '', revision: 0 })
    expect(() => services(b, 'note.read', { noteId: NOTE })).toThrow('No connection to note')
    let time = 0
    const send = vi.fn(), emit = coalesceLinkActivity(send, () => time)
    requests.linkActivity = (from, to) => {
      const edge = resolve(from, to)
      if (edge) emit(edge)
    }
    const dispatcher = new Dispatcher(registry, requests, {}, services, () => [{ nodeId: NOTE, title: 'Nota', type: 'note' }])
    await expect(dispatcher.rpc(b, 'note.read', { noteId: 'Nota' })).rejects.toThrow('No connection to note')
    await expect(dispatcher.rpc(invocation, 'note.edit', { noteId: 'Nota', old: 'missing', new: 'value' })).rejects.toThrow('old text not found')
    expect(send).not.toHaveBeenCalled()
    await expect(dispatcher.rpc(invocation, 'note.read', { noteId: 'Nota' })).resolves.toEqual({ content: '', revision: 0 })
    expect(send.mock.calls).toEqual([[{ workspace: workspace.id, from: A, to: NOTE }]])
    const request = requests.send(invocation.id, b.id, 'prompt')
    expect(send).toHaveBeenCalledTimes(1)
    requests.delivery.transition(request.id, 'prepare')
    requests.delivery.transition(request.id, 'write')
    requests.delivery.transition(request.id, 'confirm')
    expect(send).toHaveBeenLastCalledWith({ workspace: workspace.id, from: A, to: B })
    time = 400
    await dispatcher.rpc(b, 'reply', { requestId: request.id, result: 'answer' })
    expect(send).toHaveBeenLastCalledWith({ workspace: workspace.id, from: B, to: A })
    expect(send).toHaveBeenCalledTimes(3)
    // A layout save takes effect at once; a closed workspace connects nothing.
    store.saveLayout(workspace.id, { ...layout, edges: layout.edges.filter(edge => edge.id !== 'ab') })
    expect(connected(a.id, b.id)).toBe(false); expect(connected(a.id, NOTE)).toBe(true)
    store.setClosed(workspace.id, true)
    expect(connected(a.id, NOTE)).toBe(false)
  } finally { registry.close(); store.close() }
})
