import { afterEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { edgeCapabilities } from './capabilities'
import type { CanvasNode } from '../../packages/protocol'

const stores: Store[] = []
afterEach(() => stores.splice(0).forEach(store => store.close()))
function setup() {
  const store = new Store(':memory:'); stores.push(store)
  const requests = new Requests(store.db), registry = new SessionRegistry('\\\\.\\pipe\\stcore-test')
  const workspace = store.create('A', 'C:\\projeto'), other = store.create('B', 'C:\\outro')
  const claude = registry.create(workspace.id, 'claude'), codex = registry.create(workspace.id, 'codex'), shell = registry.create(workspace.id, 'pwsh'), foreign = registry.create(other.id, 'codex')
  const terminal = (sessionId: string): CanvasNode => ({ id: randomUUID(), type: 'terminal', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 't', sessionId } })
  const nodes = { claude: terminal(claude.id), codex: terminal(codex.id), shell: terminal(shell.id), foreign: terminal(foreign.id), note: { id: randomUUID(), type: 'note', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 'Nota' } } as CanvasNode }
  const edges: { id: string; source: string; target: string }[] = []
  const connect = (source: CanvasNode, target: CanvasNode) => { const edge = { id: randomUUID(), source: source.id, target: target.id }; edges.push(edge); store.saveLayout(workspace.id, { nodes: Object.values(nodes), edges }); return edge.id }
  return { store, requests, registry, workspace, sessions: { claude, codex, shell, foreign }, nodes, connect, caps: edgeCapabilities(store, registry, requests) }
}

describe('edge capabilities', () => {
  it('rebinds both shell endpoints, revokes ended identities, and removes a binding after its layout edge vanished', () => {
    const s=setup(), source=s.sessions.shell, target=s.registry.create(s.workspace.id,'pwsh')
    s.nodes.claude.data.sessionId=target.id
    const edge=s.connect(s.nodes.shell,s.nodes.claude)
    const a=s.registry.reserveInvocation(source.id,'claude',process.cwd()), b=s.registry.reserveInvocation(target.id,'codex',process.cwd())
    s.caps.authorize(s.workspace.id,edge,['ask'])
    expect(s.caps.status(s.workspace.id)[edge].binding).toEqual({originId:a.id,targetId:b.id})
    s.registry.revoke(a.id)
    expect(s.requests.permits(a.id,b.id,'ask')).toBe(false)
    const next=s.registry.reserveInvocation(source.id,'codex',process.cwd())
    expect(s.caps.status(s.workspace.id)[edge]).toMatchObject({binding:null,granted:[]})
    s.caps.authorize(s.workspace.id,edge,['ask'])
    expect(s.caps.status(s.workspace.id)[edge].binding).toEqual({originId:next.id,targetId:b.id})
    s.store.saveLayout(s.workspace.id,{nodes:Object.values(s.nodes),edges:[]})
    s.caps.revoke(s.workspace.id,edge)
    expect(s.requests.permits(next.id,b.id,'ask')).toBe(false)
  })
  it('grants nothing on connect and only what the user selected, per direction', () => {
    const s = setup(), edge = s.connect(s.nodes.claude, s.nodes.codex)
    expect(s.caps.status(s.workspace.id)[edge]).toEqual({ granted: [], allowed: ['ask'], problem: null, binding:null })
    expect(s.caps.authorize(s.workspace.id, edge, ['ask'])).toEqual(['ask'])
    expect(s.caps.status(s.workspace.id)[edge].binding).toEqual({originId:s.sessions.claude.id,targetId:s.sessions.codex.id})
    expect(s.requests.permits(s.sessions.claude.id, s.sessions.codex.id, 'ask')).toBe(true)
    expect(s.requests.permits(s.sessions.codex.id, s.sessions.claude.id, 'ask')).toBe(false)
    expect(s.caps.authorize(s.workspace.id, edge, [])).toEqual([])
    expect(s.requests.permits(s.sessions.claude.id, s.sessions.codex.id, 'ask')).toBe(false)
  })
  it('keeps note read and edit as separate opt-ins', () => {
    const s = setup(), edge = s.connect(s.nodes.codex, s.nodes.note)
    expect(s.caps.authorize(s.workspace.id, edge, ['read-note'])).toEqual(['read-note'])
    expect(s.requests.permits(s.sessions.codex.id, s.nodes.note.id, 'edit-note')).toBe(false)
    expect(() => s.caps.authorize(s.workspace.id, edge, ['ask'])).toThrow('não se aplica')
  })
  it('refuses a shell target, a note origin, other workspaces, ended sessions and duplicates', () => {
    const s = setup()
    expect(() => s.caps.authorize(s.workspace.id, s.connect(s.nodes.claude, s.nodes.shell), ['ask'])).toThrow('não se aplica')
    expect(() => s.caps.authorize(s.workspace.id, s.connect(s.nodes.note, s.nodes.claude), ['ask'])).toThrow('origem precisa ser um terminal')
    expect(() => s.caps.authorize(s.workspace.id, s.connect(s.nodes.claude, s.nodes.foreign), ['ask'])).toThrow('outro workspace')
    const toCodex = s.connect(s.nodes.shell, s.nodes.codex)
    s.registry.revoke(s.sessions.shell.id)
    expect(() => s.caps.authorize(s.workspace.id, toCodex, ['ask'])).toThrow('encerrada')
    const first = s.connect(s.nodes.codex, s.nodes.claude); s.connect(s.nodes.codex, s.nodes.claude)
    expect(() => s.caps.authorize(s.workspace.id, first, ['ask'])).toThrow('duplicata')
    expect(s.caps.status(s.workspace.id)[toCodex].problem).toMatch('encerrada')
  })
  it('revokes on removal even after the sessions ended', () => {
    const s = setup(), edge = s.connect(s.nodes.claude, s.nodes.codex)
    s.caps.authorize(s.workspace.id, edge, ['ask'])
    s.registry.revoke(s.sessions.claude.id)
    expect(s.requests.permits(s.sessions.claude.id, s.sessions.codex.id, 'ask')).toBe(false)
    expect(s.caps.status(s.workspace.id)[edge].binding).toBeNull()
    s.caps.revoke(s.workspace.id, edge)
    expect(s.requests.permits(s.sessions.claude.id, s.sessions.codex.id, 'ask')).toBe(false)
  })
  it('never grants anything from a layout save alone', () => {
    const s = setup()
    s.store.saveLayout(s.workspace.id, { nodes: Object.values(s.nodes), edges: [{ id: 'e1', source: s.nodes.claude.id, target: s.nodes.codex.id, data: { capabilities: ['ask'] } } as never] })
    expect(s.requests.permits(s.sessions.claude.id, s.sessions.codex.id, 'ask')).toBe(false)
  })
})
