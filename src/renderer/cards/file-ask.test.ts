import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { FileAgentTarget } from '../../../packages/protocol/file'
import type { LinkableAgent } from './context'
import { keepChosen, NoAgent } from './FileAsk'

const target = (nodeId: string, generation = 1): FileAgentTarget => ({ nodeId, agentId: `s-${nodeId}`, generation, name: nodeId })
const card = (id: string, linked = false): LinkableAgent => ({ id, title: `Agente ${id}`, linked })
const render = (cards: LinkableAgent[], late = false) => renderToStaticMarkup(createElement(NoAgent, { cards, late }))

describe('the agent chosen when the list is read again', () => {
  it('stays, also with a new session, else is the first', () => {
    expect(keepChosen([target('a'), target('b')], 'b:s-b:1')).toBe('b:s-b:1')
    expect(keepChosen([target('a'), target('b', 2)], 'b:s-b:1')).toBe('b:s-b:2')
    expect(keepChosen([target('a')], 'b:s-b:1')).toBe('a:s-a:1')
    expect(keepChosen([target('a')], '')).toBe('a:s-a:1')
    expect(keepChosen([], 'a:s-a:1')).toBe('')
  })
})
describe('asking with no agent', () => {
  it('offers a new one and the ones the project has, up to five', () => {
    expect(render([])).toContain('Criar agente ligado a este arquivo')
    expect(render([])).not.toContain('Ligar a')
    const html = render(['1', '2', '3', '4', '5', '6'].map(id => card(id)))
    expect(html.match(/Ligar a Agente/g)).toHaveLength(5)
    expect(html).toContain('use Conectar no menu')
  })
  it('waits for the one just connected, then offers the ways out', () => {
    const cards = [card('1', true), card('2')]
    expect(render(cards)).toContain('Preparando Agente 1')
    expect(render(cards)).not.toContain('<button')
    const late = render(cards, true)
    expect(late).toContain('Está demorando para preparar: Agente 1.')
    expect(late).toContain('Ligar a Agente 2')
    expect(late).not.toContain('Ligar a Agente 1')
  })
})
