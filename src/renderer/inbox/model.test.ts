import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Layout, ProgramStatus } from '../../../packages/protocol'
import { engineFrame } from '../../main/engine-client'
import { fromSnapshot } from '../engine/model'
import type { Snapshot } from '../engine/protocol'
import { addNotice, ago, destination, inboxCards, inboxItems, queueWaitAt, terminalSignal, type Signal } from './model'

const node = (id: string, type: string, data: Record<string, unknown>) => ({ id, type, schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: id.toUpperCase(), ...data } })
const layout = { nodes: [node('t', 'terminal', { sessionId: 's' }), node('a', 'agent', { engineAgent: 'ana' }), node('n', 'note', {})], edges: [] } as unknown as Layout
const record = (id: string, nodeId: string | null, engineAgent: string, more: object = {}) => ({ id, workspaceId: 'w', nodeId, current: true, engineAgent, adapter: 'claude' as const, title: null, createdAt: 1, usedAt: null, ...more })
const records = [record('c1', 'a', 'ana')]
const cards = inboxCards([{ id: 'w', name: 'Projeto', closed: false, layout }, { id: 'x', name: 'Fechado', closed: true, layout }], records)
const engineOf = (more: object) => fromSnapshot({ seq: 1, agents: [], messages: [], turns: [], requests: [], items: [], ...more } as unknown as Snapshot)
const turn = (id: number, more: object = {}) => ({ id, agent: 'ana', messageId: id, status: 'completed', startedAt: 1, endedAt: id * 100, text: `fim ${id}`, ...more })
const items = (more: Partial<Parameters<typeof inboxItems>[0]> = {}, saved: Partial<Parameters<typeof inboxItems>[1]> = {}) =>
  inboxItems({ cards, engine: engineOf({}), signals: new Map(), waits: new Map(), notices: [], ...more }, { since: 0, cleared: {}, ...saved })
const says = (list: ReturnType<typeof items>) => list.map(item => `${item.title} ${item.reason} ${item.text}`)

it('takes the terminals and agent cards of the open projects', () => {
  expect(cards).toEqual([{ workspace: 'w', workspaceName: 'Projeto', node: 't', title: 'T', session: 's' }, { workspace: 'w', workspaceName: 'Projeto', node: 'a', title: 'A', agent: 'ana', conversation: { id: 'c1', title: null, shown: true } }])
})

describe('a terminal, by what its program reports', () => {
  const after = (...states: (Partial<ProgramStatus> | null)[]) => states.reduce<Signal | undefined>((signal, state, at) => terminalSignal(signal, state && { state: 'idle', at: at + 1, ...state }), undefined)
  it('is done only after a work, not when the agent just opened', () => {
    expect(after({ state: 'idle' })).toBeUndefined()
    expect(after({ state: 'working' }, { state: 'idle' })).toMatchObject({ reason: 'done', at: 2 })
    expect(after({ state: 'working' }, { state: 'done' }, { state: 'idle' })).toMatchObject({ reason: 'done', at: 2 })
  })
  it('waits with its kind, and the same report again is not another wait', () => {
    expect(after({ state: 'blocked', kind: 'permission', message: 'Bash' }, { state: 'blocked', kind: 'permission', message: 'Bash' })).toEqual({ reason: 'waiting', text: 'Pede permissão: Bash', at: 1 })
  })
  it('stops waiting when the program exits, and keeps what ended', () => {
    expect(after({ state: 'blocked' }, null)).toBeUndefined()
    expect(after({ state: 'error', message: 'x' }, null)).toEqual({ reason: 'failed', text: 'x', at: 1 })
  })
})

describe('inbox items', () => {
  it('shows an agent card\'s last turn once it is free, and nothing of an interrupted one', () => {
    expect(says(items({ engine: engineOf({ turns: [turn(1), turn(2)] }) }))).toEqual(['A done fim 2'])
    expect(says(items({ engine: engineOf({ turns: [turn(1), turn(2, { status: 'failed', failure: { kind: 'usage_limit' } })] }) }))).toEqual(['A failed limite de uso: fim 2'])
    expect(items({ engine: engineOf({ turns: [turn(1), turn(2, { status: 'interrupted' })] }) })).toEqual([])
    expect(items({ engine: engineOf({ agents: [{ name: 'ana', busy: true }], turns: [turn(1)] }) })).toEqual([])
  })
  it('shows a child\'s request on its parent\'s card, the oldest first, and the next once it is cleared', () => {
    const ask = (id: number, agent: string) => ({ id, ts: id * 10, agent, turn: 1, status: 'pending', kind: 'approval', tool: `T${id}` })
    const engine = engineOf({ agents: [{ name: 'ana' }, { name: 'filho', parent: 'ana' }], requests: [ask(1, 'filho'), ask(2, 'ana')] })
    const [first, ...rest] = items({ engine }, { since: 999 })
    expect(first.text).toBe('Subagente filho: Pede permissão para usar T1.')
    expect(rest).toEqual([])
    expect(says(items({ engine }, { cleared: { [first.key]: first.at } }))).toEqual(['A waiting Pede permissão para usar T2.'])
  })
  it('leaves out what was cleared or ended before the inbox existed, until something new ends', () => {
    const engine = engineOf({ turns: [turn(1)] })
    expect(items({ engine }, { since: 100 })).toEqual([])
    expect(items({ engine }, { cleared: { 'a/done': 100 } })).toEqual([])
    expect(items({ engine: engineOf({ turns: [turn(1), turn(2)] }) }, { since: 100, cleared: { 'a/done': 100 } })).toHaveLength(1)
  })
  it('puts who waits first, and drops the notices of a project that is not open', () => {
    const notice = (id: string, workspace: string, node: string | null) => ({ id, workspace, node, text: id, at: 5 })
    expect(says(items({ engine: engineOf({ turns: [turn(1)] }), signals: new Map([['s', { reason: 'failed', text: 'x', at: 9 }]]), waits: new Map([['t', { text: 'fila', at: 50 }]]), notices: [notice('n1', 'w', 't'), notice('n2', 'x', 't2'), notice('n3', 'w', null)] })))
      .toEqual(['T waiting fila', 'T failed x', 'T notice n1', 'Agente notice n3', 'A done fim 1'])
  })
  it('tells the conversations of a card apart, and shows one that is on none', () => {
    const cards = inboxCards([{ id: 'w', name: 'Projeto', closed: false, layout }], [...records, record('c2', 'a', 'bia', { title: 'Login', current: false }), record('c3', null, 'caio', { title: 'Loja' })])
    const engine = engineOf({ turns: [turn(1), turn(2, { agent: 'bia' }), turn(3, { agent: 'caio' })] }), notices = [{ id: 'n', workspace: 'w', node: 'a', conversation: 'c3', text: 'oi', at: 5 }]
    const found = items({ cards, engine, notices })
    expect(found.map(item => [item.reason, item.title, item.node, item.conversation?.id, item.conversation?.shown])).toEqual([['notice', 'Loja', null, 'c3', true], ['done', 'A', 'a', 'c1', true], ['done', 'A', 'a', 'c2', false], ['done', 'Loja', null, 'c3', true]])
    expect(items({ cards, engine }, { cleared: { 'c2/done': 200 } }).map(item => item.conversation?.id)).toEqual(['c1', 'c3'])
  })
  it('names the Trello card whose hand-off started the turn', () => {
    const scope = globalThis as unknown as { TrelloModel: { handoffText(card: object): string } }
    new Function(readFileSync(join(__dirname, '../../../components/trello/model.js'), 'utf8'))()
    const text = engineFrame('send', 'Trello', scope.TrelloModel.handoffText({ id: '5f0000000000000000abcdef', name: 'Corrigir login: Safari' }), 'component')
    const message = (body: string) => engineOf({ messages: [{ id: 1, from: 'user', to: 'ana', text: body }], turns: [turn(1)] })
    expect(items({ engine: message(text) })[0].trello).toBe('Corrigir login: Safari')
    expect(items({ engine: message('oi') })[0].trello).toBeUndefined()
  })
})

it('dates a queue wait by its request, so a cleared one stays cleared after a reload', () => {
  const request = (createdAt: number, more: object = {}) => ({ deliveryState: 'queued', outcome: 'pending', resolution: null, createdAt, ...more }) as Parameters<typeof queueWaitAt>[0][number]
  expect(queueWaitAt([request(1), request(3), request(9, { deliveryState: 'confirmed' })])).toBe(3)
  expect(queueWaitAt([request(2, { deliveryState: 'unknown' }), request(3)])).toBe(2)
  const waits = new Map([['t', { text: 'fila', at: 3 }]])
  expect(items({ waits })).toHaveLength(1)
  expect(items({ waits }, { cleared: { 't/waiting': 3 } })).toEqual([])
})
it('joins a card\'s repeated notice in one item', () => {
  const notice = (id: string, node: string, text: string, at: number) => ({ id, workspace: 'w', node, text, at })
  expect(addNotice([notice('1', 't', 'oi', 1), notice('2', 'a', 'oi', 2)], notice('3', 't', 'oi', 3)).map(each => each.id)).toEqual(['2', '3'])
})

it('says how long ago', () => {
  expect([0, 5, 125, 3000].map(minutes => ago(minutes * 60_000))).toEqual(['agora', 'há 5 min', 'há 2 h', 'há 2 d'])
})

it('leads to the conversation where it is now: its card, or a new one', () => {
  const rows = [record('c1', 'a', 'ana'), record('c2', 'a', 'bia', { current: false }), record('c3', null, 'caio')]
  expect(destination('a', 'c1', rows)).toEqual({ node: 'a' })
  expect(destination('old', 'c2', rows)).toEqual({ node: 'a', show: 'c2' })
  expect(destination('a', 'c3', rows)).toEqual({ open: 'c3' })
  expect(destination('t', undefined, rows)).toEqual({ node: 't' })
  expect(destination(null, 'gone', rows)).toBeNull()
})
