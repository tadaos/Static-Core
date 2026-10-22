import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AgentChips, prefillAgent } from './agent-chips'

const SESSION = '7d1c5a52-3f0e-4a8e-9a0c-2b3c4d5e6f70'

describe('agent chips (L4.4)', () => {
  it('asks main to pre-type the command with a trailing space and no Enter', async () => {
    const calls: string[][] = []
    expect(await prefillAgent({ prefill: async (id, text) => { calls.push([id, text]); return true } }, SESSION, 'claude')).toBe(null)
    expect(calls).toEqual([[SESSION, 'claude ']])
  })
  it('says what to type when main gave up', async () => {
    expect(await prefillAgent({ prefill: async () => false }, SESSION, 'codex')).toBe('O terminal não estava livre: digite codex quando o prompt voltar.')
  })
  it('offers one chip per agent', () => {
    const html = renderToStaticMarkup(createElement(AgentChips, { onPick: () => {} }))
    expect([...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(match => match[1])).toEqual(['claude', 'codex'])
    expect(html).toContain('aria-label="Pré-digitar um agente"')
  })
})
