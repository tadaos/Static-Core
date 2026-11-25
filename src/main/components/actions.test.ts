import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { migrate } from '../database'
import { ComponentAction, ComponentBinding, ComponentManifest } from '../../../packages/protocol/components'
import { ComponentExposed } from './exposed'
import { ComponentReads, type ComponentReadActor, type ComponentReadCard, type ComponentReadNode } from './agent-reads'
import { ComponentActions, COMPONENT_ACTION_TTL, actionPath, canonicalParams } from './actions'
import { ComponentHttp } from './http'
import { appendToNote, appendedNote, dispatchTargets, linkedNotes } from './exposed-view'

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
    expect(parse({ actions: Array.from({ length: 32 }, (_, i) => ({ ...move, key: `a${i}` })) })).toBe(true)
    expect(parse({ actions: Array.from({ length: 33 }, (_, i) => ({ ...move, key: `a${i}` })) })).toBe(false)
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

// v2 V3 (§22): a journal on a migrated database, a fake service and the host's checks as switches.
export function setup() {
  const workspace = randomUUID(), agent = randomUUID()
  const actor: ComponentReadActor = { workspaceId: workspace, agentId: agent, generation: 1 }
  const nodes: ComponentReadNode[] = [], cards: ComponentReadCard[] = [], edges = new Set<string>(), granted = new Set<string>()
  const state = { live: true, check: null as string | null, version: 0, secret: true as boolean, status: 200, fail: false, hang: false }, clock = { now: 1_000_000 }
  const exposed = new ComponentExposed()
  const db = new DatabaseSync(':memory:')
  migrate(db)
  db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(workspace, 'Test', '.', '{}')
  const sent: { url: string, init: RequestInit }[] = []
  const fetch = async (url: string, init: RequestInit) => {
    sent.push({ url, init })
    if (state.fail) throw new Error('network')
    if (state.hang) await new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))
    return new Response('{"secret":"body never read"}', { status: state.status })
  }
  // The real destination policy of http.request, its DNS answered here (dns: name → addresses; a promise to hold it).
  const dns: { answer: (name: string) => Promise<string[]> } = { answer: async () => ['93.184.216.34'] }
  const http = new ComponentHttp({ fetch: async () => { throw new Error('http.request is not used') }, origins: () => [...httpOrigins], permits: () => true, resolve: name => dns.answer(name) })
  const httpOrigins = new Set<string>([origin])
  const deps = {
    db, now: () => clock.now, fetch, timeout: 50,
    destination: (binding: ComponentBinding, url: string, signal: AbortSignal) => http.destination(binding, url, signal),
    check: () => state.check,
    context: () => String(state.version),
    secret: () => state.secret ? { header: 'Authorization', value: 'OAuth write-token' } : undefined
  }
  const actions = new ComponentActions(deps)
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
  const act = (binding: ComponentBinding, action: string, params: Record<string, string>, who = actor, requestId: string = randomUUID()) =>
    reads.act(who, 'Codex', { nodeId: binding.nodeId, instance: binding.instance, generation: binding.generation, action, requestId, params })
  const pending = () => actions.pending(workspace)
  return { workspace, actor, edges, granted, state, clock, actions, reads, card, act, cards, exposed, db, sent, deps, pending, dns, httpOrigins }
}
const moveParams = { id: 'c1', idList: 'l2' }

const journal = (t: ReturnType<typeof setup>) => t.db.prepare('SELECT * FROM component_action_journal').all() as Record<string, unknown>[]
describe('W1 action contracts', () => {
  const scope = { path: '/1/lists/{idList}', field: 'idBoard', storageKey: 'board', storageField: 'id' }
  const edit = ComponentAction.parse({ ...move, scope, params: {
    ...move.params, desc: { type: 'text', max: 100, label: 'Descrição', allowEmpty: true, optional: true },
    due: { type: 'date', label: 'Prazo', optional: true }, pos: { type: 'position', label: 'Posição', optional: true },
    notify: { type: 'bool', label: 'Avisar', optional: true }
  } })
  it('keeps absent, empty and false distinct and types dates and positions', () => {
    expect(canonicalParams(edit, moveParams)).toEqual(moveParams)
    expect(canonicalParams(edit, { ...moveParams, desc: '', due: '', notify: false, pos: '12.5' }))
      .toEqual({ ...moveParams, desc: '', due: '', notify: false, pos: 12.5 })
    for (const pos of ['top', 'bottom', 0]) expect(canonicalParams(edit, { ...moveParams, pos }).pos).toBe(pos)
    for (const due of ['2024-02-29', '2026-11-25T12:30:00-03:00']) expect(canonicalParams(edit, { ...moveParams, due }).due).toBe(due)
    for (const [key, value] of [['due', '2026-02-29'], ['pos', 'Infinity'], ['pos', true], ['due', 'tomorrow']] as const)
      expect(() => canonicalParams(edit, { ...moveParams, [key]: value })).toThrow('component_action_invalid')
  })
  it('rejects ambiguous placement, optional path IDs, overrides and unsafe scope declarations', () => {
    expect(parse({ actions: [edit] })).toBe(false)
    expect(parse({ requests: { ...base.requests, storage: true }, actions: [edit] })).toBe(true)
    for (const patch of [
      { params: { ...move.params, id: { ...move.params.id, optional: true } } },
      { params: { ...move.params, id: { ...move.params.id, in: 'body' } } },
      { params: { ...move.params, method: { type: 'text', max: 10, label: 'Override', in: 'query' } } },
      { scope: { ...scope, path: '//external.test/{id}' } }, { scope: { ...scope, path: '/{unknown}' } },
      { scope: { ...scope, method: 'POST' } }, { risk: 'safe' }
    ]) expect(ComponentAction.safeParse({ ...move, ...patch }).success).toBe(false)
  })
  it('sends DELETE without a body, encodes query values and keeps them out of the journal', async () => {
    const t = setup(), b = t.card()
    const action = ComponentAction.parse({ ...comment, method: 'DELETE', risk: 'destructive',
      params: { ...comment.params, text: { ...comment.params.text, in: 'query' } } })
    const proposal = t.actions.propose({ kind: 'user', workspaceId: t.workspace }, b, action, randomUUID(), { id: 'c1', text: 'privado &token=#' })
    expect((await t.actions.approve(t.workspace, proposal.id, proposal.digest)).state).toBe('confirmed')
    expect(t.sent[0].url).toBe(origin + '/1/cards/c1/actions/comments?text=privado+%26token%3D%23')
    expect(t.sent[0].init.method).toBe('DELETE')
    expect(t.sent[0].init).not.toHaveProperty('body')
    expect(JSON.stringify(journal(t))).not.toContain('privado')
  })
  it.each(['match', 'foreign', 'missing', 'malformed', 'oversize', 'redirect', 'revoked'])('checks scope before mutation (%s)', async scenario => {
    const t = setup(), b = t.card(), methods: string[] = []
    const actions = new ComponentActions({ ...t.deps, storageValue: () => ({ id: 'board1' }),
      fetch: async (url, init) => {
        methods.push(init.method!)
        if (init.method !== 'GET') return new Response(null, { status: 204 })
        expect(url).toBe(origin + '/1/lists/l2')
        expect(init).toMatchObject({ redirect: 'manual', headers: { Authorization: 'OAuth write-token' } })
        if (scenario === 'revoked') t.state.check = 'component_permission_denied'
        if (scenario === 'redirect') return new Response(null, { status: 302 })
        if (scenario === 'oversize') return new Response(' '.repeat(1048576) + '{"idBoard":"board1"}')
        if (scenario === 'malformed') return new Response('{')
        return Response.json(scenario === 'missing' ? {} : { idBoard: scenario === 'foreign' ? 'board2' : 'board1' })
      } })
    const request = actions.propose({ kind: 'user', workspaceId: t.workspace }, b, edit, randomUUID(), moveParams)
    const result = await actions.approve(t.workspace, request.id, request.digest)
    expect(result.state).toBe(scenario === 'match' ? 'confirmed' : 'failed_unsent')
    expect(methods).toEqual(scenario === 'match' ? ['GET', 'PUT'] : ['GET'])
  })
})
describe('component actions: proposals, idempotency and the journal', () => {
  it('records an immutable pending proposal; the same requestId and digest is the same receipt, another digest is refused', () => {
    const t = setup(), b = t.card(), requestId = randomUUID()
    t.granted.add('action:move')
    const first = t.act(b, 'move', { idList: 'l2', id: 'c1' }, t.actor, requestId)
    expect(first).toMatchObject({ requestId, action: 'move', state: 'pending', duplicate: false, status: null })
    expect(t.act(b, 'move', moveParams, t.actor, requestId)).toEqual({ ...first, duplicate: true })
    expect(() => t.act(b, 'move', { id: 'c1', idList: 'l3' }, t.actor, requestId)).toThrow('component_action_conflict')
    const [row] = t.pending()
    expect(row).toMatchObject({ id: first.id, actor: { kind: 'agent', agentId: t.actor.agentId, generation: 1, name: 'Codex' }, action: { method: 'PUT', origin, path: '/1/cards/c1' }, params: moveParams, digest: first.digest })
    expect(Object.isFrozen(row.params) && Object.isFrozen(row.action) && Object.isFrozen(row.target)).toBe(true)
    expect(t.act(b, 'move', { id: 'c1', idList: 'l3' }).digest).not.toBe(first.digest)
    expect(t.reads.actions(t.actor)).toHaveLength(2)
    expect(t.reads.actions({ ...t.actor, agentId: randomUUID() })).toEqual([])
    expect(t.reads.actStatus(t.actor, { requestId })).toMatchObject({ id: first.id, state: 'pending' })
    expect(() => t.reads.actStatus({ ...t.actor, agentId: randomUUID() }, { requestId })).toThrow()
  })
  it('the journal holds no token and no text param, only ids, digest, path, state and status', async () => {
    const t = setup(), b = t.card()
    t.granted.add('action:comment')
    const receipt = t.act(b, 'comment', { id: 'c1', text: 'texto secreto do comentário' })
    await t.actions.approve(t.workspace, receipt.id, receipt.digest)
    const text = JSON.stringify(journal(t))
    expect(text).not.toMatch(/texto secreto|write-token|OAuth|body never read/)
    expect(journal(t)[0]).toMatchObject({ state: 'confirmed', status: 200, path: '/1/cards/c1/actions/comments', action_key: 'comment' })
  })
  it('denies and expires; neither sends; a new requestId is a new proposal', () => {
    const t = setup(), b = t.card()
    t.granted.add('action:move')
    const first = t.act(b, 'move', moveParams)
    expect(() => t.actions.deny(t.workspace, first.id, 'f'.repeat(64))).toThrow('component_action_unknown')
    expect(t.actions.deny(t.workspace, first.id, first.digest)).toEqual({ id: first.id, state: 'denied' })
    expect(() => t.actions.deny(t.workspace, first.id)).toThrow('component_action_unknown')
    expect(() => t.actions.deny(randomUUID(), first.id)).toThrow('component_action_unknown')
    const second = t.act(b, 'move', moveParams)
    expect(second.id).not.toBe(first.id)
    t.clock.now += COMPONENT_ACTION_TTL
    expect(t.pending()).toEqual([])
    expect(t.reads.actions(t.actor).map(each => each.state).sort()).toEqual(['denied', 'expired'])
    return expect(t.actions.approve(t.workspace, second.id, second.digest)).rejects.toThrow('component_action_unknown').then(() => expect(t.sent).toEqual([]))
  })
})

describe('component actions: approval and execution', () => {
  it('approve sends exactly one request built by the host, with the write token, and is single use', async () => {
    const t = setup(), b = t.card(), requestId = randomUUID()
    t.granted.add('action:check')
    const receipt = t.act(b, 'check', { id: 'c1', item: 'i1', state: 'complete', notify: 'true' }, t.actor, requestId)
    await expect(t.actions.approve(t.workspace, receipt.id, 'a'.repeat(64))).rejects.toThrow('component_action_unknown')
    const done = await t.actions.approve(t.workspace, receipt.id, receipt.digest)
    expect(done).toMatchObject({ state: 'confirmed', status: 200, requestId })
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0].url).toBe(`${origin}/1/cards/c1/checkItem/i1`)
    expect(t.sent[0].init).toMatchObject({ method: 'PUT', redirect: 'manual', credentials: 'omit', body: '{"state":"complete","notify":true}' })
    expect((t.sent[0].init.headers as Record<string, string>).Authorization).toBe('OAuth write-token')
    await expect(t.actions.approve(t.workspace, receipt.id, receipt.digest)).rejects.toThrow('component_action_unknown')
    // The same request again: the same receipt, confirmed, and no second request.
    expect(t.act(b, 'check', { id: 'c1', item: 'i1', state: 'complete', notify: 'true' }, t.actor, requestId)).toMatchObject({ id: receipt.id, state: 'confirmed', duplicate: true })
    expect(t.sent).toHaveLength(1)
  })
  it('two approvals at once: only one send (consumed before the first await)', async () => {
    const t = setup(), b = t.card()
    t.granted.add('action:move')
    const receipt = t.act(b, 'move', moveParams)
    const results = await Promise.allSettled([t.actions.approve(t.workspace, receipt.id, receipt.digest), t.actions.approve(t.workspace, receipt.id, receipt.digest)])
    expect(results.map(each => each.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(t.sent).toHaveLength(1)
  })
  it('fails before sending without the write secret, on a failed check or a changed context (credential, settings, storage)', async () => {
    for (const change of ['secret', 'check', 'version'] as const) {
      const t = setup(), b = t.card()
      t.granted.add('action:move')
      const receipt = t.act(b, 'move', moveParams)
      if (change === 'secret') t.state.secret = false
      if (change === 'check') t.state.check = 'component_not_connected'
      if (change === 'version') t.state.version++
      const result = await t.actions.approve(t.workspace, receipt.id, receipt.digest)
      expect(result.state, change).toBe('failed_unsent')
      expect(result.code).toBe({ secret: 'component_credential_unavailable', check: 'component_not_connected', version: 'component_action_stale' }[change])
      expect(t.sent).toEqual([])
    }
  })
  it('4xx is rejected; 5xx, a network error, a redirect and a timeout are uncertain; nothing is retried', async () => {
    for (const [setupCase, state, code] of [['403', 'rejected', 'component_action_rejected'], ['408', 'uncertain', 'component_action_uncertain'], ['429', 'uncertain', 'component_action_uncertain'], ['503', 'uncertain', 'component_action_uncertain'], ['302', 'uncertain', 'component_action_uncertain'], ['fail', 'uncertain', 'component_action_uncertain'], ['hang', 'uncertain', 'component_timeout']] as const) {
      const t = setup(), b = t.card()
      t.granted.add('action:move')
      if (setupCase === 'fail') t.state.fail = true
      else if (setupCase === 'hang') t.state.hang = true
      else t.state.status = Number(setupCase)
      const receipt = t.act(b, 'move', moveParams)
      const result = await t.actions.approve(t.workspace, receipt.id, receipt.digest)
      expect(result, setupCase).toMatchObject({ state, code })
      expect(t.sent).toHaveLength(1)
    }
  })
  it('recheck ends pending ones that no longer hold; boot turns sending into uncertain and pending into expired', async () => {
    const t = setup(), b = t.card()
    t.granted.add('action:move'); t.granted.add('action:comment')
    const moved = t.act(b, 'move', moveParams)
    t.state.check = 'component_permission_denied'
    t.actions.recheck(t.workspace)
    expect(t.reads.actStatus(t.actor, { requestId: moved.requestId })).toMatchObject({ state: 'denied', code: 'component_permission_denied' })
    t.state.check = null
    const said = t.act(b, 'comment', { id: 'c1', text: 'ok' })
    const waiting = t.act(b, 'move', { id: 'c2', idList: 'l1' })
    t.db.prepare("UPDATE component_action_journal SET state='sending' WHERE id=?").run(said.id)
    const again = new ComponentActions({ ...t.deps })
    const states = Object.fromEntries((t.db.prepare('SELECT id,state FROM component_action_journal').all() as { id: string, state: string }[]).map(row => [row.id, row.state]))
    expect(states).toEqual({ [moved.id]: 'denied', [said.id]: 'uncertain', [waiting.id]: 'expired' })
    expect(again.pending(t.workspace)).toEqual([])
    // After a restart the same requestId still answers its receipt (no second proposal, no send).
    expect(t.act(b, 'comment', { id: 'c1', text: 'ok' }, t.actor, said.requestId)).toMatchObject({ id: said.id, state: 'uncertain', duplicate: true })
  })
  it("uses http.request's destination policy: private IPv4/IPv6, .local and a name resolving to a private address never reach fetch", async () => {
    const cases: [string, string[]][] = [['https://10.0.0.1', []], ['https://[fd00::1]', []], ['https://[fe80::1]', []], ['https://board.local', []], ['https://intra.test', ['127.0.0.2']], ['https://meta.test', ['169.254.169.254']], ['https://mixed.test', ['93.184.216.34', '192.168.0.9']]]
    for (const [where, addresses] of cases) {
      const t = setup(), b = t.card()
      t.httpOrigins.add(where)
      t.dns.answer = async () => addresses
      const action = ComponentAction.parse({ ...move, origin: where })
      const receipt = t.actions.propose({ kind: 'user', workspaceId: t.workspace }, b, action, randomUUID(), moveParams)
      const result = await t.actions.approve(t.workspace, receipt.id, receipt.digest)
      expect(result, where).toMatchObject({ state: 'failed_unsent', code: 'component_http_denied' })
      expect(t.sent, where).toEqual([])
    }
  })
  it('a denial or a revoked grant while the DNS is pending sends nothing; a second Aprovar meanwhile is refused', async () => {
    for (const change of ['deny', 'revoke'] as const) {
      const t = setup(), b = t.card()
      t.granted.add('action:move')
      let release!: () => void
      t.dns.answer = () => new Promise(resolve => { release = () => resolve(['93.184.216.34']) })
      const receipt = t.act(b, 'move', moveParams)
      const approving = t.actions.approve(t.workspace, receipt.id, receipt.digest)
      await Promise.resolve()
      await expect(t.actions.approve(t.workspace, receipt.id, receipt.digest)).rejects.toThrow('component_action_unknown')
      if (change === 'deny') t.actions.deny(t.workspace, receipt.id, receipt.digest)
      else t.state.check = 'component_permission_denied'
      release()
      const result = await approving
      expect(result.state, change).toBe(change === 'deny' ? 'denied' : 'failed_unsent')
      expect(t.sent, change).toEqual([])
    }
  })
  it('v2 V5 dispatch: one delivery after approval, deduplicated by requestId; text without controls, at most 1 KiB', async () => {
    const t = setup(), b = t.card(), requestId = randomUUID(), recipient = { nodeId: randomUUID(), label: 'Codex' }
    const delivered: string[] = []
    t.actions.configure({ dispatch: async (_binding, node, text, id) => { delivered.push(`${node}|${text}|${id}`); return 'delivered' } })
    for (const bad of ['', '   ', 'a\nb', 'a\u001bb', 'a‮b', 'x'.repeat(1025)]) expect(() => t.actions.proposeDispatch(b, recipient, randomUUID(), bad), JSON.stringify(bad.slice(0, 8))).toThrow('component_action_invalid')
    const receipt = t.actions.proposeDispatch(b, recipient, requestId, 'Tarefa Trello abc: leia')
    const [shown] = t.pending()
    expect(shown).toMatchObject({ kind: 'dispatch', recipient: 'Codex', actor: { kind: 'user' }, action: { label: 'Entregar a Codex' }, params: { text: 'Tarefa Trello abc: leia' } })
    expect(t.actions.proposeDispatch(b, recipient, requestId, 'Tarefa Trello abc: leia')).toMatchObject({ id: receipt.id, duplicate: true })
    expect(() => t.actions.proposeDispatch(b, recipient, requestId, 'outro texto')).toThrow('component_action_conflict')
    // approve answers once enqueued (sending: na fila); the receipt turns confirmed (entregue) when the delivery is known.
    expect(await t.actions.approve(t.workspace, receipt.id, receipt.digest)).toMatchObject({ state: 'sending' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(t.actions.status(t.workspace, { kind: 'user', workspaceId: t.workspace }, b.nodeId, requestId)).toMatchObject({ state: 'confirmed', code: 'component_delivered' })
    expect(delivered).toEqual([`${recipient.nodeId}|Tarefa Trello abc: leia|${requestId}`])
    expect(t.sent).toEqual([])
    expect(JSON.stringify(t.db.prepare('SELECT * FROM component_action_journal').all())).not.toContain('Tarefa Trello abc')
  })
  it('v2 V5 dispatch: an edge removed while waiting, a revoked grant or a gone instance delivers nothing', async () => {
    for (const code of ['component_not_connected', 'component_permission_denied', 'component_document_changed']) {
      const t = setup(), b = t.card()
      let calls = 0
      t.actions.configure({ dispatch: async () => { calls++; return 'delivered' } })
      const receipt = t.actions.proposeDispatch(b, { nodeId: randomUUID(), label: 'Codex' }, randomUUID(), 'texto')
      t.state.check = code
      expect(await t.actions.approve(t.workspace, receipt.id, receipt.digest)).toMatchObject({ state: 'failed_unsent', code })
      expect(calls).toBe(0)
    }
  })
  it('v2 V5 dispatch: not written is failed_unsent; unknown or a timeout is uncertain', async () => {
    for (const [outcome, state] of [['not_sent', 'failed_unsent'], ['uncertain', 'uncertain'], ['hang', 'uncertain']] as const) {
      const t = setup(), b = t.card(), requestId = randomUUID()
      Object.assign(t.deps, { dispatchWait: 20 })
      t.actions.configure({ dispatch: (_b, _n, _t, _id, signal) => outcome === 'hang' ? new Promise(resolve => signal.addEventListener('abort', () => resolve('uncertain'))) : Promise.resolve(outcome) })
      const receipt = t.actions.proposeDispatch(b, { nodeId: randomUUID(), label: 'Codex' }, requestId, 'texto')
      expect((await t.actions.approve(t.workspace, receipt.id, receipt.digest)).state, outcome).toBe('sending')
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(t.actions.status(t.workspace, { kind: 'user', workspaceId: t.workspace }, b.nodeId, requestId).state, outcome).toBe(state)
    }
  })
  it('v2 V5 dispatchTargets: only terminal cards linked to the node with a live agent, opaque ids bound to the instance', () => {
    const node = randomUUID(), linked = randomUUID(), shell = randomUUID(), loose = randomUUID()
    const layout = { nodes: [{ id: node, type: 'component', data: {} }, { id: linked, type: 'terminal', data: { title: 'Codex', sessionId: 's1' } }, { id: shell, type: 'terminal', data: { title: 'Shell', sessionId: 's2' } }, { id: loose, type: 'terminal', data: { title: 'Solto', sessionId: 's3' } }],
      edges: [{ source: node, target: linked }, { source: shell, target: node }] } as never
    const status = (sessionId: string) => sessionId === 's1' ? { state: 'busy', agent: { id: 'agent-1' } } : { state: 'unknown', agent: null }
    const a = dispatchTargets(layout, { instance: randomUUID(), nodeId: node }, status), again = dispatchTargets(layout, { instance: randomUUID(), nodeId: node }, status)
    expect(a).toHaveLength(1)
    expect(a[0]).toMatchObject({ nodeId: linked, label: 'Codex', agentId: 'agent-1', state: 'busy' })
    expect(a[0].id).toMatch(/^[a-f0-9]{24}$/)
    expect(a[0].id).not.toBe(again[0].id)
    expect(a[0].id).not.toContain('s1')
  })
  it('v2 V6 notes: append after approval, single use, text limits; a removed edge or revoked grant appends nothing', async () => {
    const t = setup(), b = t.card(), requestId = randomUUID(), recipient = { nodeId: randomUUID(), label: 'Notas' }
    const appended: string[] = []
    t.actions.configure({ appendNote: (_binding, node, text) => { appended.push(`${node}|${text}`); return 'appended' } })
    for (const bad of ['', '  ', 'a\tb', 'a\u001bb', 'a‮b', 'x'.repeat(8193)]) expect(() => t.actions.proposeNote(b, recipient, randomUUID(), bad)).toThrow('component_action_invalid')
    const receipt = t.actions.proposeNote(b, recipient, requestId, '## Tarefa\nlinha 2')
    expect(t.pending()[0]).toMatchObject({ kind: 'note', recipient: 'Notas', action: { label: 'Anexar à nota Notas' }, params: { text: '## Tarefa\nlinha 2' } })
    expect(t.actions.proposeNote(b, recipient, requestId, '## Tarefa\nlinha 2')).toMatchObject({ id: receipt.id, duplicate: true })
    expect(await t.actions.approve(t.workspace, receipt.id, receipt.digest)).toMatchObject({ state: 'confirmed', code: 'component_appended' })
    await expect(t.actions.approve(t.workspace, receipt.id, receipt.digest)).rejects.toThrow('component_action_unknown')
    expect(appended).toEqual([`${recipient.nodeId}|## Tarefa\nlinha 2`])
    expect(JSON.stringify(t.db.prepare('SELECT * FROM component_action_journal').all())).not.toContain('linha 2')
    for (const code of ['component_not_connected', 'component_permission_denied', 'component_document_changed']) {
      const other = t.actions.proposeNote(b, recipient, randomUUID(), 'texto ' + code)
      t.state.check = code
      expect(await t.actions.approve(t.workspace, other.id, other.digest)).toMatchObject({ state: 'failed_unsent', code })
      t.state.check = null
    }
    expect(appended).toHaveLength(1)
  })
  it('v2 V6 appendToNote: never replaces; a note changed meanwhile keeps its new content; full and gone are refused', () => {
    const note = { content: 'antes', revision: 3, saves: 0 }
    const store = { read: () => ({ content: note.content, revision: note.revision }), save: (content: string, revision: number) => {
      note.saves++
      // The user's editor saves between the read and this save (first try only): the CAS fails.
      if (note.saves === 1) { note.content = 'antes, editado pelo usuário'; note.revision++ }
      if (revision !== note.revision) throw new Error('Conflito de revisão: releia a nota antes de salvar')
      note.content = content; note.revision++
    } }
    expect(appendToNote(store, 'novo bloco')).toBe('appended')
    expect(note.content).toBe('antes, editado pelo usuário\n\nnovo bloco')
    expect(appendedNote('', 'x')).toBe('x')
    expect(appendedNote('a\n', 'x')).toBe('a\n\nx')
    expect(appendToNote({ read: () => ({ content: 'y'.repeat(65530), revision: 0 }), save: () => { throw new Error('no') } }, 'texto longo')).toBe('full')
    expect(appendToNote({ read: () => undefined, save: () => { throw new Error('no') } }, 't')).toBe('gone')
  })
  it('v2 V6 linkedNotes: only notes linked to the node, opaque ids per instance', () => {
    const node = randomUUID(), linked = randomUUID(), loose = randomUUID(), terminal = randomUUID()
    const layout = { nodes: [{ id: node, type: 'component', data: {} }, { id: linked, type: 'note', data: { title: 'Notas' } }, { id: loose, type: 'note', data: { title: 'Solta' } }, { id: terminal, type: 'terminal', data: { title: 'T' } }],
      edges: [{ source: linked, target: node }, { source: node, target: terminal }] } as never
    const a = linkedNotes(layout, { instance: randomUUID(), nodeId: node })
    expect(a.map(each => [each.nodeId, each.label])).toEqual([[linked, 'Notas']])
    expect(a[0].id).toMatch(/^[a-f0-9]{24}$/)
    expect(a[0].id).not.toBe(linkedNotes(layout, { instance: randomUUID(), nodeId: node })[0].id)
  })
  it('limits pending proposals per card', () => {
    const t = setup(), b = t.card()
    t.granted.add('action:move')
    for (let i = 0; i < 8; i++) t.act(b, 'move', { id: `c${i}`, idList: 'l1' })
    expect(() => t.act(b, 'move', { id: 'c9', idList: 'l1' })).toThrow('component_limit_exceeded')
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
    expect(t.pending()).toEqual([])
    expect(t.reads.holds(t.actor, b)).toBe(false)
  })
  it('holds: the live actor of this generation with its edge to this very instance', () => {
    const t = setup(), b = t.card()
    expect(t.reads.holds(t.actor, b)).toBe(true)
    expect(t.reads.holds({ ...t.actor, generation: 2 }, b)).toBe(false)
    expect(t.reads.holds(t.actor, { ...b, manifestHash: 'b'.repeat(64) })).toBe(false)
    t.edges.delete(b.nodeId)
    expect(t.reads.holds(t.actor, b)).toBe(false)
  })
  it('refuses a text with a bidi override or zero-width character', () => {
    const t = setup(), b = t.card()
    t.granted.add('action:comment')
    for (const char of ['‮', '​', ' ']) expect(() => t.act(b, 'comment', { id: 'c1', text: `a${char}b` })).toThrow('component_action_invalid')
  })
})
