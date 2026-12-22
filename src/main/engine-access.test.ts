import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { Store } from './store'
import type { InboxNotice } from '../../packages/protocol'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { edgeConnections } from './connections'
import { sessionServices } from './session-services'
import { Dispatcher, type WorkspaceName } from './dispatcher'
import { Conversations } from './conversations'
import { EngineAccess, engineCredential, installationSecret } from './engine-access'
import { instancePipe, startPipe } from './pipe'
import { rpcCall } from '../cli/client'
import { hookCredentials } from '../hooks/dispatch'
import { serveMcp } from '../cli/mcp'

const node = (id: string, type: string, title: string, data: Record<string, unknown> = {}) => ({ id, type, schemaVersion: 1 as const, position: { x: 400, y: 0 }, data: { title, ...data } })
const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const each of cleanup.splice(0).reverse()) await each() })

// Workspace W: agent card AGENT linked to the note "Ligada", to the terminal "Codex" and to the agent card "Outro";
// the note "Solta" is not linked. Workspace X has the note "Alheia", linked to nothing of W.
function setup(pipe = instancePipe('engine-test')) {
  const store = new Store(':memory:'), requests = new Requests(store.db), registry = new SessionRegistry(pipe)
  const W = store.create('w', process.cwd()).id, X = store.create('x', process.cwd()).id
  const AGENT = randomUUID(), OTHER = randomUUID(), TERM = randomUUID(), LINKED = randomUUID(), LOOSE = randomUUID(), FOREIGN = randomUUID()
  const codex = registry.create(W, 'codex')
  const layout = {
    nodes: [node(AGENT, 'agent', 'Agente', { engineAgent: 'agente-1' }), node(OTHER, 'agent', 'Outro', { engineAgent: 'outro' }), node(TERM, 'terminal', 'Codex', { sessionId: codex.id }), node(LINKED, 'note', 'Ligada'), node(LOOSE, 'note', 'Solta')],
    edges: [{ id: 'n', source: LINKED, target: AGENT }, { id: 't', source: AGENT, target: TERM }, { id: 'o', source: OTHER, target: AGENT }]
  }
  store.saveLayout(W, layout)
  store.saveLayout(X, { nodes: [node(FOREIGN, 'note', 'Alheia')], edges: [] })
  store.saveNote(W, LINKED, 'linha um\nlinha dois', 0)
  const conversations = registry.conversations = new Conversations(store)
  requests.connections = edgeConnections(store, registry).connected
  const names = (workspaceId: string): WorkspaceName[] => store.workspace(workspaceId).layout.nodes.flatMap(each =>
    each.type === 'terminal' || each.type === 'note' || each.type === 'agent' ? [{ nodeId: each.id, title: each.data.title, type: each.type, ...(each.data.sessionId ? { sessionId: each.data.sessionId } : {}) }] : [])
  const notices: InboxNotice[] = []
  const dispatcher = new Dispatcher(registry, requests, sessionServices(store, requests, () => [], undefined, notice => { notices.push(notice); return false }), names)
  const secret = randomBytes(32)
  const access = (reg = registry, server: () => { command: string; args: string[] } | undefined = () => ({ command: 'node', args: ['cli.cjs', 'mcp'] })) =>
    new EngineAccess({ registry: reg, secret, conversations: () => conversations.live(), server })
  cleanup.push(() => { void dispatcher.close(); registry.close(); store.close() })
  return { store, conversations, notices, requests, registry, dispatcher, access, layout, secret, W, X, AGENT, OTHER, TERM, LINKED, LOOSE, codex }
}
const credentialsOf = (env: Record<string, string> | undefined) => hookCredentials(env as NodeJS.ProcessEnv)!

it('issues one stable credential per conversation, the same after a restart, and revokes what may not act', () => {
  const t = setup()
  const access = t.access(), mine = t.conversations.current(t.W, t.AGENT)!, other = t.conversations.current(t.W, t.OTHER)!
  const first = access.grant()
  expect(Object.keys(first)).toEqual(['agente-1', 'outro'])
  expect(first['agente-1']).toMatchObject({ type: 'stdio', command: 'node', args: ['cli.cjs', 'mcp'], env: { STCORE_PIPE: instancePipe('engine-test'), STCORE_GENERATION: '1' } })
  const a = credentialsOf((first['agente-1'] as { env?: Record<string, string> }).env), b = credentialsOf((first.outro as { env?: Record<string, string> }).env)
  expect(a.sessionId).toBe(engineCredential(t.secret, t.W, mine.id).id)
  expect(a.sessionId).not.toBe(b.sessionId); expect(a.token).not.toBe(b.token)
  expect(access.grant()).toEqual(first)
  // Main restarted: a new registry, the same secret, the same definition.
  const restarted = new SessionRegistry(instancePipe('engine-test'))
  expect(t.access(restarted).grant()).toEqual(first)
  restarted.close()
  // One's token never serves another.
  expect(() => t.registry.authenticate({ ...b, token: a.token })).toThrow('Unauthorized')
  expect(() => t.registry.authenticate({ ...a, token: b.token })).toThrow('Unauthorized')
  expect(t.registry.authenticate(a).engineNode).toBe(t.AGENT)
  // Its project closed: revoked. Open again: the same credential works again.
  t.store.setClosed(t.W, true)
  access.prune()
  expect(() => t.registry.authenticate(a)).toThrow('Unauthorized')
  t.store.setClosed(t.W, false)
  expect(access.grant()).toEqual(first)
  expect(t.registry.authenticate(a).id).toBe(a.sessionId)
  // Deleted: ended at once, and no later grant brings it back; the other one stays.
  t.conversations.remove(mine.id); access.forget(mine.id)
  expect(() => t.registry.authenticate(a)).toThrow('Unauthorized')
  expect(access.grant()).not.toHaveProperty('agente-1')
  expect(() => t.registry.authenticate(a)).toThrow('Unauthorized')
  expect(t.registry.authenticate(b).engineNode).toBe(t.OTHER)
  // Never listed with the Terminals (live count, delivery pump, component agents).
  expect(t.registry.list(t.W).map(session => session.id)).toEqual([t.codex.id])
  // Without the external Node or the CLI: no server, and nothing stays valid.
  expect(t.access(t.registry, () => undefined).grant()).toEqual({})
  access.close()
  expect(() => t.registry.authenticate(b)).toThrow('Unauthorized')
  expect(other.engineAgent).toBe('outro')
})

it('acts as the card the conversation is on at each call, and as none while it is on none', async () => {
  const t = setup()
  t.store.saveLayout(t.W, { ...t.layout, edges: [{ id: 'n', source: t.LINKED, target: t.AGENT }, { id: 'l', source: t.LOOSE, target: t.OTHER }] })
  const access = t.access(), mine = t.conversations.current(t.W, t.AGENT)!
  const before = access.grant(), session = t.registry.authenticate(credentialsOf((before['agente-1'] as { env?: Record<string, string> }).env))
  const read = (noteId: string) => t.dispatcher.rpc(session, 'note.read', { noteId })
  await expect(read('Ligada')).resolves.toBeTruthy()
  await expect(read('Solta')).rejects.toThrow('No connection')
  // Moved: the other card's edges, with no new grant, and the same definition.
  t.conversations.move(mine.id, t.OTHER)
  await expect(read('Solta')).resolves.toBeTruthy()
  await expect(read('Ligada')).rejects.toThrow('No connection')
  expect(access.grant()['agente-1']).toEqual(before['agente-1'])
  // Not the one the card shows: still on the card.
  t.conversations.setCurrent(t.conversations.list(t.W).find(each => each.engineAgent === 'outro')!.id)
  await expect(read('Solta')).resolves.toBeTruthy()
  // On none: whatever needs edges says so; also what it had asked before cannot be read.
  t.conversations.move(mine.id, null)
  for (const [method, input] of [['list', {}], ['note.read', { noteId: 'Solta' }], ['note.create', {}], ['send', { target: 'Codex', body: 'x', requestId: 'cardless-1' }], ['check', { target: 'Codex' }], ['status', { requestId: 'x' }], ['component.list', {}], ['file.list', {}], ['portal.list', {}]] as const)
    await expect(t.dispatcher.rpc(session, method, input)).rejects.toThrow('in no card')
  await expect(t.dispatcher.rpc(session, 'raw', {})).rejects.toThrow('Unknown RPC method')
  expect(t.requests.connected(session.id, t.LOOSE)).toBe(false)
  expect(t.requests.connected(t.codex.id, session.id)).toBe(false)
  await expect(t.dispatcher.rpc(session, 'notify', { message: 'terminei' })).resolves.toMatchObject({ ok: true })
  expect(t.notices).toEqual([expect.objectContaining({ workspace: t.W, node: null, conversation: mine.id, text: 'terminei' })])
})

it('keeps the installation secret in userData', () => {
  const directory = mkdtempSync(join(tmpdir(), 'stcore-engine-access-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'engine-access.key')
  const secret = installationSecret(file)
  expect(readFileSync(file, 'utf8')).toBe(secret.toString('hex'))
  expect(installationSecret(file).equals(secret)).toBe(true)
})

it('lets an agent card reach only what its edges reach, through the dispatcher', async () => {
  const t = setup()
  const env = (t.access().grant()['agente-1'] as { env?: Record<string, string> }).env
  const session = t.registry.authenticate(credentialsOf(env))
  // The linked note yes; the loose one no; another workspace's note is not even found.
  await expect(t.dispatcher.rpc(session, 'note.read', { noteId: 'Ligada' })).resolves.toMatchObject({ content: 'linha um\nlinha dois' })
  await expect(t.dispatcher.rpc(session, 'note.read', { noteId: 'Solta' })).rejects.toThrow('No connection to note')
  await expect(t.dispatcher.rpc(session, 'note.read', { noteId: 'Alheia' })).rejects.toThrow('not found')
  await expect(t.dispatcher.rpc(session, 'note.edit', { noteId: 'Ligada', old: 'um', new: '1' })).resolves.toBeTruthy()
  // list: itself, the linked Terminal, agent card and note; never the loose note.
  const rows = await t.dispatcher.rpc(session, 'list', {}) as { title: string; type: string; self?: boolean }[]
  expect(rows.map(row => [row.title, row.type, row.self ?? false])).toEqual([['Agente', 'agent', true], ['Codex', 'terminal', false], ['Outro', 'agent', false], ['Ligada', 'note', false]])
  // A send to the linked Terminal is a request from this card; to another agent card, the relay is the way.
  const sent = await t.dispatcher.rpc(session, 'send', { target: 'Codex', body: 'Agente aqui: oi', requestId: 'engine-send-1' }) as { origin: string; target: string; outcome: string }
  expect(sent).toMatchObject({ origin: session.id, target: t.codex.id, outcome: 'pending' })
  await expect(t.dispatcher.rpc(session, 'status', { requestId: 'engine-send-1' })).resolves.toMatchObject({ outcome: 'pending' })
  await expect(t.dispatcher.rpc(session, 'send', { target: 'Outro', body: 'oi', requestId: 'engine-send-2' })).rejects.toThrow('relay server')
  // note.create puts the note next to this card, linked to it.
  await expect(t.dispatcher.rpc(session, 'note.create', { name: 'Nova', content: 'x' })).resolves.toMatchObject({ name: 'Nova' })
  const created = t.store.workspace(t.W).layout.nodes.find(each => each.data.title === 'Nova')!
  expect(t.store.workspace(t.W).layout.edges).toContainEqual(expect.objectContaining({ source: created.id, target: t.AGENT }))
  // Everything outside the allowlist is refused.
  for (const method of ['hook.event', 'raw', 'reply', 'pause', 'terminal.create', 'note.delete', 'delivery.resolve', 'role.set', 'file.copy', 'file.propose'])
    await expect(t.dispatcher.rpc(session, method, {})).rejects.toThrow('Unknown RPC method')
  // Removing the edge takes effect on the next check.
  t.store.saveLayout(t.W, { ...t.store.workspace(t.W).layout, edges: t.store.workspace(t.W).layout.edges.filter(edge => edge.id !== 'n') })
  await expect(t.dispatcher.rpc(session, 'note.read', { noteId: 'Ligada' })).rejects.toThrow('No connection to note')
})

it('serves the stcore MCP tools end to end over the pipe, refusing what the card may not reach', async () => {
  const pipe = instancePipe(`ea-${randomBytes(6).toString('hex')}`)
  const t = setup(pipe)
  // The invocation lifecycle answers anyone it reaches: the pipe must keep an agent card from it.
  const invocations = { connection: () => ({ rpc: async () => ({ reserved: true }), close() {} }) } as never
  const server = await startPipe({ pipe, registry: t.registry, invocations, applyAcl: async () => {}, handler: (session, method, params) => t.dispatcher.rpc(session, method, params) })
  cleanup.push(() => server.close())
  const access = t.access()
  const env = (access.grant()['agente-1'] as { env?: Record<string, string> }).env
  const credentials = credentialsOf(env)
  await expect(rpcCall(credentials, 'invocation.reserve', {})).rejects.toThrow('Unknown RPC method')
  const input = new PassThrough(), output = new PassThrough()
  const served = serveMcp({ input, output, credentials, call: rpcCall })
  const answers = new Map<number, (value: any) => void>()
  createInterface({ input: output }).on('line', line => { const message = JSON.parse(line); answers.get(message.id)?.(message) })
  let next = 0
  const request = (method: string, params?: unknown) => new Promise<any>(resolve => { const id = ++next; answers.set(id, resolve); input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
  const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } })
  expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'stcore' }, capabilities: { tools: {} } })
  input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  const tools = (await request('tools/list')).result.tools as { name: string; inputSchema: { type: string } }[]
  expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['list', 'ask', 'send', 'check', 'notify', 'note_read', 'note_write', 'component_read', 'file_read', 'portal_click', 'portal_screenshot']))
  expect(tools.every(tool => tool.inputSchema.type === 'object')).toBe(true)
  const read = await request('tools/call', { name: 'note_read', arguments: { note: 'Ligada' } })
  expect(read.result).toEqual({ content: [{ type: 'text', text: '[2 lines total]\n1\tlinha um\n2\tlinha dois' }] })
  const refused = await request('tools/call', { name: 'note_read', arguments: { note: 'Solta' } })
  expect(refused.result.isError).toBe(true)
  expect(refused.result.content[0].text).toContain('No connection to note')
  const listed = await request('tools/call', { name: 'list', arguments: {} })
  expect(listed.result.content[0].text).toContain('You: "Agente"')
  expect(listed.result.content[0].text).not.toContain('Solta')
  expect((await request('ping')).result).toEqual({})
  // Revoked: the same server's calls fail from then on.
  t.store.setClosed(t.W, true); access.grant()
  const revoked = await request('tools/call', { name: 'list', arguments: {} })
  expect(revoked.result).toMatchObject({ isError: true, content: [{ text: 'stcore list: Unauthorized' }] })
  input.end()
  await served
})
