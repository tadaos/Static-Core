import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ComponentBinding, ComponentManifest, type ComponentAction } from '../../../packages/protocol/components'
import { ComponentExposed } from './exposed'
import { ComponentReads, type ComponentReadActor, type ComponentReadCard, type ComponentReadNode } from './agent-reads'
import { ComponentActions, COMPONENT_ACTION_TTL, actionPath, canonicalParams } from './actions'

// v2 V2 (§6.4 §21): declared actions, the write token's use and agents' proposals (recorded only, nothing sent).
const origin = 'https://api.trello.com'
const base = { schemaVersion: 1 as const, id: 'demo', name: 'Demo', icon: 'component' as const, defaultSize: { width: 200, height: 200 }, requests: { http: [origin] } }
const move = { key: 'move', label: 'Mover', method: 'PUT', origin, path: '/1/cards/{id}', params: { id: { type: 'id', label: 'Card' }, idList: { type: 'id', label: 'Lista' } } }
const comment = { key: 'comment', label: 'Comentar', method: 'POST', origin, path: '/1/cards/{id}/actions/comments', params: { id: { type: 'id', label: 'Card' }, text: { type: 'text', label: 'Texto', max: 100 } } }
const check = { key: 'check', label: 'Checklist', method: 'PUT', origin, path: '/1/cards/{id}/checkItem/{item}', params: { id: { type: 'id', label: 'Card' }, item: { type: 'id', label: 'Item' }, state: { type: 'enum', label: 'Estado', options: ['complete', 'incomplete'] }, notify: { type: 'bool', label: 'Avisar' } } }
const manifest = ComponentManifest.parse({ ...base, actions: [move, comment, check] })
const parse = (extra: object) => ComponentManifest.safeParse({ ...base, ...extra }).success

describe('component actions: manifest', () => {
  it('accepts declared actions and keeps manifests without them valid', () => {
    expect(manifest.actions).toHaveLength(3)
    expect(parse({})).toBe(true)
    expect(parse({ actions: Array.from({ length: 16 }, (_, i) => ({ ...move, key: `a${i}` })) })).toBe(true)
    expect(parse({ actions: Array.from({ length: 17 }, (_, i) => ({ ...move, key: `a${i}` })) })).toBe(false)
  })
  it('refuses what escapes the template, other methods and origins, undeclared or ill-typed params', () => {
    for (const bad of [
      { ...move, method: 'DELETE' }, { ...move, method: 'GET' }, { ...move, method: 'PATCH' },
      { ...move, origin: 'https://evil.test' },
      { ...move, path: '1/cards/{id}' }, { ...move, path: '/1/../cards/{id}' }, { ...move, path: '/1/./{id}' }, { ...move, path: '/1/cards/{id}?x=1' },
      { ...move, path: '/1/cards/{id}#f' }, { ...move, path: '/1/cards/%2e%2e/{id}' }, { ...move, path: '/1/cards/x{id}' }, { ...move, path: '/1//{id}' },
      { ...move, path: '/1/cards/{nope}' }, { ...move, path: '/1/{id}/{id}' }, { ...move, path: '//evil.test/{id}' },
      { ...comment, path: '/1/cards/{text}' },
      { ...move, params: { id: { type: 'id', label: 'x' }, idList: { type: 'json', label: 'x' } } },
      { ...comment, params: { id: { type: 'id', label: 'x' }, text: { type: 'text', label: 'x', max: 5000 } } },
      { ...check, params: { ...check.params, state: { type: 'enum', label: 'x', options: [] } } },
      { ...move, extra: true }
    ]) expect(parse({ actions: [bad] }), JSON.stringify(bad)).toBe(false)
    expect(parse({ actions: [move, move] })).toBe(false)
  })
  it('a write token may share origin and header with the read token; two of the same use may not', () => {
    const secret = (key: string, use?: 'http' | 'actions') => ({ key, label: key, origins: [origin], ...(use ? { use } : {}), inject: { header: 'Authorization', format: 'Bearer {value}' } })
    expect(parse({ secrets: [secret('read'), secret('write', 'actions')] })).toBe(true)
    expect(parse({ secrets: [secret('read'), secret('other', 'http')] })).toBe(false)
    expect(parse({ secrets: [secret('w1', 'actions'), secret('w2', 'actions')] })).toBe(false)
    expect(parse({ secrets: [{ ...secret('x'), use: 'write' }] })).toBe(false)
  })
})

describe('component actions: params and path', () => {
  const action = (key: string) => manifest.actions!.find(each => each.key === key) as ComponentAction
  it('types each declared param, in declaration order, and builds the path from id params only', () => {
    const params = canonicalParams(action('check'), { notify: 'false', state: 'complete', item: 'i1', id: 'c1' })
    expect(Object.keys(params)).toEqual(['id', 'item', 'state', 'notify'])
    expect(params.notify).toBe(false)
    expect(actionPath(action('check'), params)).toBe('/1/cards/c1/checkItem/i1')
  })
  it('refuses unknown, missing and ill-typed params, and ids that would leave the template', () => {
    for (const bad of [
      { id: 'c1' }, { id: 'c1', idList: 'l1', extra: 'x' }, { id: '../x', idList: 'l1' }, { id: 'c1/x', idList: 'l1' }, { id: 'c%2F', idList: 'l1' },
      { id: '', idList: 'l1' }, { id: 'a'.repeat(65), idList: 'l1' }, { id: true, idList: 'l1' }, { id: 'c1?x=1', idList: 'l1' }
    ]) expect(() => canonicalParams(action('move'), bad as Record<string, string>), JSON.stringify(bad)).toThrow('component_action_invalid')
    expect(() => canonicalParams(action('comment'), { id: 'c1', text: 'x'.repeat(101) })).toThrow('component_action_invalid')
    expect(() => canonicalParams(action('comment'), { id: 'c1', text: '  ' })).toThrow('component_action_invalid')
    expect(() => canonicalParams(action('comment'), { id: 'c1', text: 'a\u001b[2J' })).toThrow('component_action_invalid')
    expect(canonicalParams(action('comment'), { id: 'c1', text: 'linha 1\nlinha 2' }).text).toBe('linha 1\nlinha 2')
    for (const control of ['\u0085', '\u009b']) expect(() => canonicalParams(action('comment'), { id: 'c1', text: `antes${control}31mdepois` })).toThrow()
    expect(() => canonicalParams(action('check'), { id: 'c1', item: 'i1', state: 'done', notify: 'false' })).toThrow('component_action_invalid')
    expect(() => canonicalParams(action('check'), { id: 'c1', item: 'i1', state: 'complete', notify: 'yes' })).toThrow('component_action_invalid')
  })
})

function setup() {
  const workspace = randomUUID(), agent = randomUUID()
  const actor: ComponentReadActor = { workspaceId: workspace, agentId: agent, generation: 1 }
  const nodes: ComponentReadNode[] = [], cards: ComponentReadCard[] = [], edges = new Set<string>(), granted = new Set<string>()
  const state = { live: true }, clock = { now: 1_000_000 }
  const exposed = new ComponentExposed()
  const actions = new ComponentActions({ now: () => clock.now })
  const reads = new ComponentReads({
    nodes: id => id === workspace ? nodes : [], cards: () => cards, exposed,
    live: value => state.live && value.agentId === actor.agentId && value.generation === actor.generation && value.workspaceId === actor.workspaceId,
    connected: (agentId, nodeId) => agentId === agent && edges.has(nodeId),
    messages: { status: () => { throw new Error('x') }, send: () => { throw new Error('x') } },
    actions, permits: (_binding, capability) => granted.has(capability)
  })
  const card = (kind: 'card' | 'preview' = 'card') => {
    const nodeId = randomUUID(), binding = ComponentBinding.parse({ workspaceId: workspace, nodeId, componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    nodes.push({ nodeId, title: 'Trello', componentId: 'demo' })
    cards.push({ binding, exposes: [], actions: manifest.actions })
    exposed.open(binding, kind)
    edges.add(nodeId)
    return binding
  }
  const act = (binding: ComponentBinding, action: string, params: Record<string, string>, who = actor) =>
    reads.act(who, 'Codex', { nodeId: binding.nodeId, instance: binding.instance, generation: binding.generation, action, params })
  return { workspace, actor, edges, granted, state, clock, actions, reads, card, act, cards, exposed }
}
const moveParams = { id: 'c1', idList: 'l2' }

describe('component actions: proposals (nothing is sent)', () => {
  it('records an immutable pending proposal with canonical params, digest and idempotency', () => {
    const t = setup(), b = t.card()
    t.granted.add('action:move')
    const first = t.act(b, 'move', { idList: 'l2', id: 'c1' })
    expect(first).toMatchObject({ state: 'pending', duplicate: false, sent: false })
    expect(t.act(b, 'move', moveParams)).toEqual({ ...first, duplicate: true })
    const [row] = t.actions.list(t.workspace)
    expect(row).toMatchObject({ id: first.id, actor: { agentId: t.actor.agentId, generation: 1, name: 'Codex' }, action: { method: 'PUT', origin, path: '/1/cards/c1' }, params: moveParams, digest: first.digest })
    expect(Object.isFrozen(row.params) && Object.isFrozen(row.action) && Object.isFrozen(row.target)).toBe(true)
    expect(t.act(b, 'move', { id: 'c1', idList: 'l3' }).digest).not.toBe(first.digest)
    expect(t.reads.actions(t.actor)).toHaveLength(2)
    expect(t.reads.actions({ ...t.actor, agentId: randomUUID() })).toEqual([])
  })
  it('lists and denies; a denied or expired one is not pending and a new identical proposal is a new one', () => {
    const t = setup(), b = t.card()
    t.granted.add('action:move')
    const first = t.act(b, 'move', moveParams)
    expect(t.actions.deny(t.workspace, first.id)).toEqual({ id: first.id, state: 'denied' })
    expect(() => t.actions.deny(t.workspace, first.id)).toThrow('component_action_unknown')
    expect(() => t.actions.deny(randomUUID(), first.id)).toThrow('component_action_unknown')
    const second = t.act(b, 'move', moveParams)
    expect(second.id).not.toBe(first.id)
    t.clock.now += COMPONENT_ACTION_TTL
    expect(t.actions.list(t.workspace).find(each => each.id === second.id)?.state).toBe('expired')
    expect(() => t.actions.deny(t.workspace, second.id)).toThrow('component_action_unknown')
  })
  it('refuses an undeclared action, a missing grant, a bad param, a removed edge, an old actor or generation, a preview', () => {
    const t = setup(), b = t.card()
    expect(() => t.act(b, 'move', moveParams)).toThrow('component_permission_denied')
    t.granted.add('action:move')
    expect(() => t.act(b, 'delete', moveParams)).toThrow('component_action_unknown')
    expect(() => t.act(b, 'move', { id: '../../x', idList: 'l2' })).toThrow('component_action_invalid')
    expect(() => t.act({ ...b, generation: 2 }, 'move', moveParams)).toThrow('component_document_changed')
    expect(() => t.act({ ...b, instance: randomUUID() }, 'move', moveParams)).toThrow('component_document_changed')
    expect(() => t.act(b, 'move', moveParams, { ...t.actor, generation: 2 })).toThrow('component_not_connected')
    t.state.live = false
    expect(() => t.act(b, 'move', moveParams)).toThrow('component_not_connected')
    t.state.live = true
    t.edges.delete(b.nodeId)
    expect(() => t.act(b, 'move', moveParams)).toThrow('component_not_connected')
    const preview = t.card('preview')
    expect(() => t.act(preview, 'move', moveParams)).toThrow('component_document_changed')
    expect(t.actions.list(t.workspace)).toEqual([])
  })
  it('invalidate ends the matching pending proposals (a revoked grant)', () => {
    const t = setup(), b = t.card()
    t.granted.add('action:move'); t.granted.add('action:comment')
    const moved = t.act(b, 'move', moveParams), said = t.act(b, 'comment', { id: 'c1', text: 'ok' })
    t.actions.invalidate(each => each.action.key === 'move')
    const states = Object.fromEntries(t.actions.list(t.workspace).map(each => [each.id, each.state]))
    expect(states).toEqual({ [moved.id]: 'denied', [said.id]: 'pending' })
  })
})
