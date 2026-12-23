import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { edgeConnections } from './connections'
import { sessionServices } from './session-services'
import { Dispatcher } from './dispatcher'
import { coalesceLinkActivity } from './link-activity'
import { testAgent } from './test-agent'

const card = (id: string, type: string, data: object = {}) => ({ id, type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: id.slice(-4), ...data } })

it('authorizes saved edges and reports the use of a connection by layout node ids', async () => {
  const store = new Store(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(store.db)
  const workspace = store.create('p', process.cwd()), other = store.create('q', process.cwd())
  const [A, B, C, TERM, NOTE, PORTAL, LONE, FOREIGN, COMPONENT] = Array.from({ length: 9 }, () => randomUUID())
  const a = testAgent(registry, workspace.id, A), b = testAgent(registry, workspace.id, B), c = testAgent(registry, workspace.id, C), elsewhere = testAgent(registry, other.id, FOREIGN), shell = registry.createTerminal(workspace.id)
  const layout = {
    nodes: [card(A, 'agent'), card(B, 'agent'), card(C, 'agent'), card(TERM, 'terminal', { sessionId: shell.id }), card(NOTE, 'note', { title: 'Nota' }), card(PORTAL, 'portal'), card(LONE, 'note')],
    edges: [{ id: 'ab', source: A, target: B }, { id: 'an', source: NOTE, target: A }, { id: 'bp', source: B, target: PORTAL }, { id: 'at', source: TERM, target: A }]
  }
  store.saveLayout(workspace.id, layout)
  store.saveLayout(other.id, { nodes: [card(FOREIGN, 'agent')], edges: [{ id: 'x', source: FOREIGN, target: FOREIGN }] })
  const { connected, resolve } = edgeConnections(store, registry)
  requests.connections = connected
  try {
    // Both ways; the note regardless of the edge's direction; the Portal only from the card linked to it.
    expect(connected(a.id, b.id)).toBe(true); expect(connected(b.id, a.id)).toBe(true)
    expect(connected(a.id, NOTE)).toBe(true); expect(connected(b.id, NOTE)).toBe(false)
    expect(connected(b.id, PORTAL)).toBe(true); expect(connected(a.id, PORTAL)).toBe(false)
    expect(connected(a.id, c.id)).toBe(false); expect(connected(c.id, NOTE)).toBe(false); expect(connected(a.id, LONE)).toBe(false)
    // A terminal, by its node or its shell's session.
    expect(connected(a.id, TERM)).toBe(true); expect(connected(a.id, shell.id)).toBe(true); expect(connected(b.id, TERM)).toBe(false)
    // Never itself, never a session of another workspace, never an unknown id.
    expect(connected(a.id, a.id)).toBe(false); expect(connected(a.id, elsewhere.id)).toBe(false); expect(connected(elsewhere.id, a.id)).toBe(false); expect(connected(randomUUID(), b.id)).toBe(false)
    // v2 V5: a component node may be the origin (its dispatch), over the same edge; a note or Portal never is.
    store.saveLayout(workspace.id, { nodes: [...layout.nodes, card(COMPONENT, 'component')], edges: [...layout.edges, { id: 'cb', source: COMPONENT, target: B }] })
    expect(connected(COMPONENT, b.id)).toBe(true); expect(connected(COMPONENT, a.id)).toBe(false); expect(connected(COMPONENT, COMPONENT)).toBe(false)
    expect(connected(NOTE, a.id)).toBe(false); expect(connected(PORTAL, b.id)).toBe(false)
    store.saveLayout(workspace.id, layout)
    expect(connected(COMPONENT, b.id)).toBe(false)
    let time = 0
    const send = vi.fn(), emit = coalesceLinkActivity(send, () => time)
    requests.linkActivity = (from, to) => { const edge = resolve(from, to); if (edge) emit(edge) }
    const dispatcher = new Dispatcher(registry, requests, { services: sessionServices(store, requests), names: () => [{ nodeId: NOTE, title: 'Nota', type: 'note' }] })
    await expect(dispatcher.rpc(b, 'note.read', { noteId: 'Nota' })).rejects.toThrow('No connection to note')
    await expect(dispatcher.rpc(a, 'note.edit', { noteId: 'Nota', old: 'missing', new: 'value' })).rejects.toThrow('old text not found')
    expect(send).not.toHaveBeenCalled()
    await expect(dispatcher.rpc(a, 'note.read', { noteId: 'Nota' })).resolves.toEqual({ content: '', revision: 0 })
    expect(send.mock.calls).toEqual([[{ workspace: workspace.id, from: A, to: NOTE }]])
    time = 400
    const request = requests.send(a.id, b.id, 'prompt')
    requests.engineStarted(request.id, 'engine-task:1'); requests.engineReply(request.id, 'answer')
    expect(send).toHaveBeenLastCalledWith({ workspace: workspace.id, from: B, to: A })
    expect(send).toHaveBeenCalledTimes(2)
    // A layout save takes effect at once; a closed workspace connects nothing.
    store.saveLayout(workspace.id, { ...layout, edges: layout.edges.filter(edge => edge.id !== 'ab') })
    expect(connected(a.id, b.id)).toBe(false); expect(connected(a.id, NOTE)).toBe(true)
    store.setClosed(workspace.id, true)
    expect(connected(a.id, NOTE)).toBe(false)
  } finally { registry.close(); store.close() }
})
