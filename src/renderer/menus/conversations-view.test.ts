import { expect, it } from 'vitest'
import type { ConversationView } from '../engine/conversations'
import { fromSnapshot } from '../engine/model'
import type { Snapshot } from '../engine/protocol'
import { closingText, conversationDetail, historyOf, invokedCounts } from './conversations-view'

const view = (id: string, more: Partial<ConversationView> = {}): ConversationView => ({ id, workspaceId: 'w', nodeId: null, current: false, engineAgent: id, adapter: 'claude', title: null, createdAt: 1, usedAt: 1, state: 'idle', ...more })

it('puts working first, then waiting, then the last used, with the ones on cards apart', () => {
  const { cardless, attached } = historyOf([view('old', { usedAt: 2 }), view('asks', { state: 'waiting' }), view('card', { nodeId: 'n', usedAt: null }), view('new', { usedAt: 8 }), view('works', { state: 'working' }), view('card2', { nodeId: 'n', state: 'working' })])
  expect(cardless.map(each => each.id)).toEqual(['works', 'asks', 'new', 'old'])
  expect(attached.map(each => each.id)).toEqual(['card2', 'card'])
})

it('leaves out a cardless conversation never used, unless it has a name or is at work', () => {
  const never = { usedAt: null }
  expect(historyOf([view('empty', never), view('named', { ...never, title: 'Plano' }), view('works', { ...never, state: 'working' })]).cardless.map(each => each.id)).toEqual(['works', 'named'])
})

it('says what closing a card leaves going on', () => {
  const working = view('a', { state: 'working' }), waiting = view('b', { state: 'waiting' })
  expect(closingText([working])).toBe('A conversa deste card vai para o histórico do workspace. 1 está trabalhando.')
  expect(closingText([working, waiting, view('c')])).toBe('As 3 conversas deste card vão para o histórico do workspace. 1 está trabalhando e 1 pede aprovação.')
  expect(closingText([working, working, waiting, waiting])).toBe('As 4 conversas deste card vão para o histórico do workspace. 2 estão trabalhando e 2 pedem aprovação.')
  expect(closingText([waiting, view('empty', { usedAt: null })])).toBe('A conversa deste card vai para o histórico do workspace. 1 pede aprovação.')
})

it('describes a conversation, counting all it invoked', () => {
  const state = fromSnapshot({ seq: 1, agents: [{ name: 'a' }, { name: 'a--x', parent: 'a' }, { name: 'a--x--y', parent: 'a--x' }, { name: 'b' }], messages: [], turns: [], requests: [], items: [], commands: [], conversations: [], tasks: [], models: [] } as unknown as Snapshot)
  expect(invokedCounts(state, new Set(['a', 'b']))).toEqual({ a: 2 })
  expect(conversationDetail(view('a', { usedAt: 0, adapter: 'codex' }), 2, 300_000)).toBe('Parada · Codex · usada há 5 min · 2 agentes invocados')
  expect(conversationDetail(view('a', { usedAt: null }), 1, 0)).toBe('Parada · Claude · nunca usada · 1 agente invocado')
})
