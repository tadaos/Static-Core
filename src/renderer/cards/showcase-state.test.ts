import { describe, expect, it } from 'vitest'
import type { ShowcaseItem } from '../../../packages/protocol/showcase'
import { answerLine, answerTarget, cleanComment, errorText, keptItem, neighborItem } from './showcase-state'

const items = ['a', 'b', 'c'].map(id => ({ id, title: id, kind: 'text', path: id }) as ShowcaseItem)

describe('Vitrine card (contrato 6.11)', () => {
  it('stays on the item while it is in the list, else the last shown, else the first', () => {
    expect(keptItem(items, 'b', 'c')).toBe('b')
    expect(keptItem(items, 'gone', 'c')).toBe('c')
    expect(keptItem(items, null, null)).toBe('a')
    expect(keptItem([], 'a', 'a')).toBeNull()
  })
  it('goes to the neighbour and stops at the ends', () => {
    expect(neighborItem(items, 'b', 1)).toBe('c')
    expect(neighborItem(items, 'c', 1)).toBeNull()
    expect(neighborItem(items, 'a', -1)).toBeNull()
    expect(neighborItem(items, 'gone', 1)).toBeNull()
  })
  it('answers to the picked agent while it is linked, else the preferred one, else asks', () => {
    const targets = [{ nodeId: 'x', name: 'X' }, { nodeId: 'y', name: 'Y' }]
    expect(answerTarget({ targets, preferred: 'x' }, 'y')?.name).toBe('Y')
    expect(answerTarget({ targets, preferred: 'x' }, 'gone')?.name).toBe('X')
    expect(answerTarget({ targets, preferred: null }, null)).toBeNull()
  })
  it('sends a comment without the control characters main refuses', () => {
    expect(cleanComment('  a\u0000b\u0085c\n\td ')).toBe('abc\n\td')
  })
  it('says errors and results in plain words, never a code', () => {
    expect(errorText(new Error("Error invoking remote method 'x': Error: showcase_file_missing"), 'outro')).toMatch(/^O arquivo não está mais/)
    expect(errorText(new Error('showcase_stale_view'), 'outro')).toBe('outro')
    expect(answerLine({ status: 'delivered', reason: null }, true, 'Página', 'Agente')).toEqual({ tone: 'ok', text: 'Escolha de “Página”: entregue a Agente.' })
    expect(answerLine({ status: 'not_sent', reason: 'engine_unavailable' }, true, 'Página', 'Agente').text).toMatch(/não chegou a Agente \(o motor de agentes não está rodando\)\. A escolha ficou marcada aqui/)
    expect(answerLine({ status: 'not_sent', reason: 'other_code' }, false, 'Página', 'Agente').text).not.toMatch(/other_code|marcada/)
    expect(answerLine({ status: 'uncertain', reason: 'engine_unconfirmed' }, false, 'Página', 'Agente').tone).toBe('warn')
  })
})
