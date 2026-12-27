import { expect, it } from 'vitest'
import { emptyState } from './model'
import type { ItemRecord, RequestRecord, TurnRecord } from './protocol'
import { outputQuestion, stillRunning, terminalsInUse, visibleText } from './terminal-text'

it('reads the rows on screen, wrapped lines in one piece', () => {
  const rows = [['antes', false], ['npm run ', false], ['build', true], ['ok  ', false], ['', false]] as const
  const buffer = { viewportY: 1, getLine: (index: number) => rows[index] && { isWrapped: rows[index][1], translateToString: (trim?: boolean) => trim ? rows[index][0].trimEnd() : rows[index][0] } }
  expect(visibleText(buffer, 4)).toBe('npm run build\nok')
})

it('asks about an output with its end only, in a fence it cannot close', () => {
  expect(outputQuestion('API', 'erro\r\nfim\n')).toBe('Explique esta saída do terminal API e me diga o próximo passo:\n```\nerro\nfim\n```')
  expect(outputQuestion('API', 'a\n````\nb')).toContain('\n`````\na\n````\nb\n`````')
  const long = outputQuestion('API', Array.from({ length: 100 }, (_, index) => `linha ${index}`).join('\n'))
  expect([long.includes('linha 39\n'), long.includes('linha 40\n'), long.includes('linha 99'), long.includes('[só o final da saída]')]).toEqual([false, true, true, true])
  expect(outputQuestion('API', 'x'.repeat(50_000)).length).toBeLessThan(6200)
})

it('knows the commands an interruption leaves going in the terminals', () => {
  const state = emptyState()
  const turn = (id: number, status: TurnRecord['status']) => state.turns.set(id, { id, agent: 'ana', messageId: id, status, startedAt: 1 } as TurnRecord)
  const item = (id: number, turn: number, event: object) => state.items.set(id, { id, ts: id, agent: 'ana', turn, event } as ItemRecord)
  const ask = (id: string, target: string) => ({ type: 'tool_use', id, name: 'mcp__stcore__ask', input: { target, text: 'npm test' } })
  turn(1, 'interrupted'); turn(2, 'running')
  item(1, 1, ask('a', 'Velho')); item(2, 2, ask('b', 'Pronto')); item(3, 2, { type: 'tool_result', id: 'b', isError: false, text: '' })
  item(4, 2, { ...ask('c', 'Outro'), name: 'mcp__stcore__check' })
  expect(terminalsInUse(state, 'ana')).toEqual([])
  item(5, 2, ask('d', 'API'))
  expect([terminalsInUse(state, 'ana'), terminalsInUse(state, 'beto')]).toEqual([['API'], []])
  // Codex asks first: nothing was typed yet.
  state.requests.set(1, { id: 1, ts: 1, agent: 'ana', turn: 2, status: 'pending', kind: 'approval', tool: 'mcp__stcore', input: {} } as RequestRecord)
  expect(terminalsInUse(state, 'ana')).toEqual([])
  expect(stillRunning([])).toBeUndefined()
  expect(stillRunning(['API'])).toBe('O comando continua no terminal API. Para parar, clique nele e use Ctrl+C.')
  expect(stillRunning(['API', 'Web'])).toContain('nos terminais API e Web')
  expect(stillRunning(['00000000-0000-4000-8000-000000000001'])).toContain('no terminal ligado')
})
