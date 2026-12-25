import { beforeEach, expect, it, vi } from 'vitest'
import type { Conversation, ConversationsChanged } from '../../../packages/protocol/conversations'
import { fromSnapshot } from './model'
import type { Command, Snapshot } from './protocol'

const h = vi.hoisted(() => ({ rows: [] as unknown[], push: (_change: unknown) => {}, calls: [] as unknown[][], sent: [] as unknown[], view: {} as Record<string, unknown>, views: {} as Record<string, unknown> }))
vi.mock('../card-title', () => ({ ipcMessage: (error: Error) => error.message.replace(/^.*: Error: /, '') }))
vi.mock('./client', () => ({ engine: { view: () => h.view, viewOf: (name: string) => h.views[name], subscribe: () => () => {}, command: async (command: unknown) => { h.sent.push(command) } } }))
vi.mock('../api', () => ({ api: new Proxy({}, { get: (_target, name: string) => name === 'conversations' ? async () => h.rows : name === 'onConversations' ? (callback: typeof h.push) => { h.push = callback }
  : async (...args: unknown[]) => { h.calls.push([name, ...args]); if (args[0] === 'gone') throw new Error("Error invoking remote method 'x': Error: Conversa inexistente") } }) }))
import { cardReader, conversations } from './conversations'

const row = (id: string, nodeId: string | null, more: Partial<Conversation> = {}): Conversation => ({ id, workspaceId: 'w', nodeId, current: true, engineAgent: id, adapter: 'claude', title: null, createdAt: 1, usedAt: null, ...more })
const agent = (name: string, more: object = {}) => ({ name, adapter: 'claude', busy: false, ...more })
const task = (id: number, from: string, to: string) => ({ id, from, to, messageId: id, text: 't', status: 'running', createdAt: 1, delivered: false })
beforeEach(async () => {
  h.calls.length = h.sent.length = 0
  h.rows = [row('ana', 'n'), row('bia', 'n', { current: false, usedAt: 9 }), row('caio', null), row('dora', null, { workspaceId: 'x' })]
  h.view = { phase: 'ready', state: fromSnapshot({ seq: 1, agents: [agent('ana', { busy: true }), agent('bia'), agent('bia--sub-1', { busy: true }), agent('dora')], messages: [], turns: [], items: [], commands: [], conversations: [], schedules: [], models: [],
    tasks: [task(1, 'bia', 'bia--sub-1')], requests: [{ id: 5, ts: 1, agent: 'bia--sub-1', turn: 1, status: 'pending', kind: 'approval', tool: 'Bash', input: {} }] } as unknown as Snapshot) }
  await conversations.load()
})

it('reads a card\'s conversations again only when a record or an agent of theirs changes', () => {
  h.views = { ana: {}, bia: {}, caio: {} }
  const read = vi.fn(() => conversations.ofCard('n')), reader = cardReader('n', read), first = reader()
  h.views.caio = {}
  expect(reader()).toBe(first)
  h.views.bia = {}
  expect(reader()).not.toBe(first)
  h.push({ workspaceId: 'x', conversations: [] })
  reader()
  expect(read).toHaveBeenCalledTimes(2)
  h.push({ workspaceId: 'w', conversations: [row('ana', 'n')] })
  expect(reader().map(each => each.id)).toEqual(['ana'])
})

it('lists a card\'s and a project\'s conversations with what each is doing, last used first', () => {
  expect(conversations.ofCard('n').map(each => [each.id, each.state])).toEqual([['bia', 'waiting'], ['ana', 'working']])
  expect(conversations.ofWorkspace('w').map(each => [each.id, each.nodeId, each.state])).toEqual([['bia', 'n', 'waiting'], ['ana', 'n', 'working'], ['caio', null, 'starting']])
  expect(conversations.counts('n')).toEqual({ total: 2, working: 1, waiting: 1 })
  expect(conversations.current('n')?.id).toBe('ana')
  h.view = { ...h.view, phase: 'connecting' }
  expect(conversations.counts('n')).toEqual({ total: 2, working: 0, waiting: 0 })
})

it('takes what main sends of a project without touching the others', () => {
  const heard = vi.fn(), stop = conversations.subscribe(heard)
  h.push({ workspaceId: 'w', conversations: [row('caio', 'n')] } satisfies ConversationsChanged)
  expect(conversations.all().map(each => each.id)).toEqual(['dora', 'caio'])
  expect(heard).toHaveBeenCalledOnce()
  stop()
})

it('stops a conversation with all it delegated, held, and leaves an idle one alone', async () => {
  await conversations.interruptCard('n')
  await conversations.interrupt('dora')
  const stop = (name: string): Command => ({ type: 'turn.interrupt', agent: name, hold: true, tasks: true })
  expect(h.sent.filter(command => JSON.stringify(command).includes('ana'))).toEqual([stop('ana')])
  // The end of the task would wake it: stopped again after.
  expect(h.sent.filter(command => !JSON.stringify(command).includes('ana'))).toEqual([stop('bia'), { type: 'task.cancel', taskId: 1 }, stop('bia')])
})

it('begins another conversation for another CLI once this one began, and says main\'s refusals plainly', async () => {
  await conversations.configure('bia', { adapter: 'codex' })
  await conversations.configure('ana', { adapter: 'codex' })
  await conversations.configure('bia', { model: 'opus' })
  expect(h.calls).toEqual([['conversationCreate', 'w', 'n', { adapter: 'codex' }], ['conversationConfigure', 'ana', { adapter: 'codex' }], ['conversationConfigure', 'bia', { model: 'opus' }]])
  await expect(conversations.remove('gone')).rejects.toThrow(/^Conversa inexistente$/)
})
