import { describe, expect, it } from 'vitest'
import { ComponentEventName } from '../../../packages/protocol/components'
import { componentSdk } from '../../main/components/protocol'
import { ComponentTheme } from '../../main/components/theme'
import {
  CONSOLE_LIMIT, FALLBACK_SIZE, MESSAGE_LINT, NO_CONSOLE, SDK_EVENTS, SDK_METHODS, consoleReducer, filterLines, lintedFile, manifestReference, messageLint, presetSize, previewMessageError, requestItems,
  requestSummary, sizeLabel, tokenSample, type ConsoleState
} from './preview'

describe('studio preview sizes', () => {
  const free = { width: 500, height: 300 }
  it('maps each preset', () => {
    expect(presetSize('default', { width: 400, height: 260 }, free)).toEqual({ width: 400, height: 260 })
    expect(presetSize('default', undefined, free)).toEqual(FALLBACK_SIZE)
    expect(presetSize('small', { width: 400, height: 260 }, free)).toEqual({ width: 240, height: 180 })
    expect(presetSize('large', undefined, free)).toEqual({ width: 640, height: 480 })
    expect(presetSize('free', undefined, free)).toEqual(free)
  })
  it('keeps Livre inside the manifest bounds', () => {
    expect(presetSize('free', undefined, { width: 10, height: 99999 })).toEqual({ width: 160, height: 2048 })
    expect(presetSize('free', undefined, { width: Number.NaN, height: 300.6 })).toEqual({ width: 160, height: 301 })
    expect(sizeLabel({ width: 240, height: 180 })).toBe('240 × 180')
  })
})

describe('studio preview console', () => {
  const add = (state: ConsoleState, text: string, level: 'log' | 'info' | 'warn' | 'error' = 'log') => consoleReducer(state, { type: 'add', line: { level, text, at: 0 } })
  it('keeps only the newest lines', () => {
    let state = NO_CONSOLE
    for (let at = 0; at < CONSOLE_LIMIT + 7; at++) state = add(state, `line ${at}`)
    expect(state.lines).toHaveLength(CONSOLE_LIMIT)
    expect(state.lines[0].text).toBe('line 7')
    expect(state.lines.at(-1)?.text).toBe(`line ${CONSOLE_LIMIT + 6}`)
    expect(new Set(state.lines.map(line => line.id)).size).toBe(CONSOLE_LIMIT)
  })
  it('clears without reusing ids, and filters by level', () => {
    let state = add(add(NO_CONSOLE, 'a', 'warn'), 'b', 'error')
    state = consoleReducer(state, { type: 'clear' })
    expect(state.lines).toEqual([])
    state = add(add(state, 'c', 'log'), 'd', 'error')
    expect(state.lines[0].id).toBe(3)
    expect(filterLines(state.lines, new Set(['error'])).map(line => line.text)).toEqual(['d'])
  })
})

describe('studio preview requests', () => {
  it('formats the bar and marks secrets', () => {
    const items = requestItems([
      { capability: 'agents', decision: 'undecided' },
      { capability: 'http:https://api.example.com', decision: 'allowed' },
      { capability: 'secret:token', decision: 'undecided' }
    ])
    expect(requestSummary(items)).toBe('A prévia pede: agents, http: https://api.example.com, secret:token')
    expect(items.map(item => item.secret)).toEqual([false, false, true])
    expect(items[1].decision).toBe('allowed')
    expect(requestSummary([])).toBe('')
  })
})

describe('studio reference', () => {
  it('lists every SDK method and event the SDK has', () => {
    for (const [call] of SDK_METHODS) {
      const [path] = call.split('(')
      const [first, second] = path.split('.')
      // expose and unexpose are shorthand members; expose.list hangs on the expose function itself.
      if (first === 'expose' || first === 'unexpose') {
        expect(componentSdk).toContain(`    ${first},\n`)
        if (second) expect(componentSdk).toContain(`${first}.${second} = `)
        continue
      }
      expect(componentSdk).toContain(second ? `${second}: ` : `${first}: `)
      if (second) expect(componentSdk).toContain(`${first}: Object.freeze`)
    }
    expect(Object.keys(SDK_EVENTS).sort()).toEqual([...ComponentEventName.options].sort())
  })
  it('gives keys and types only, never a value', () => {
    const reference = manifestReference({
      schemaVersion: 1, id: 'x', name: 'X', icon: 'component', defaultSize: { width: 300, height: 200 }, requests: { http: ['https://api.example.com'] },
      settings: [{ key: 'mode', label: 'Modo', type: 'select', options: ['a', 'b'], default: 'a' }, { key: 'n', label: 'N', type: 'number', default: 3 }],
      secrets: [{ key: 'token', label: 'Token', origins: ['https://api.example.com'], inject: { header: 'Authorization', format: 'Bearer {value}' } }],
      exposes: [{ key: 'contador', label: 'Cliques', description: 'Quantos cliques' }, { key: 'nome', label: 'Nome' }]
    })
    expect(reference.exposes).toEqual([{ key: 'contador', label: 'Cliques', description: 'Quantos cliques' }, { key: 'nome', label: 'Nome' }])
    expect(reference.settings).toEqual([{ key: 'mode', label: 'Modo', type: 'select (a, b)' }, { key: 'n', label: 'N', type: 'number' }])
    expect(reference.secrets).toEqual([{ key: 'token', label: 'Token', header: 'Authorization', origins: ['https://api.example.com'] }])
    expect(JSON.stringify(reference)).not.toContain('Bearer')
    expect(manifestReference(null)).toEqual({ settings: [], secrets: [], exposes: [], messages: null })
    expect(reference.messages).toBeNull()
  })
  it('warns when the code listens to messages the manifest does not declare', () => {
    const base = { schemaVersion: 1 as const, id: 'x', name: 'X', icon: 'component' as const, defaultSize: { width: 300, height: 200 }, requests: {} }
    const code = "staticcore.on('message', message => {})"
    expect(messageLint(base, [code])).toBe(MESSAGE_LINT)
    expect(messageLint(base, ['staticcore.on( "message" , f)'])).toBe(MESSAGE_LINT)
    expect(messageLint({ ...base, messages: { description: 'Ajusta o contador' } }, [code])).toBeNull()
    expect(messageLint(base, ["staticcore.on('settings', f)", "on('messages')"])).toBeNull()
    expect(messageLint(null, [code])).toBeNull()
    expect(manifestReference({ ...base, messages: { description: 'Ajusta' } }).messages).toEqual({ description: 'Ajusta' })
    expect(['hello.js', 'index.html', 'a.mjs'].every(lintedFile)).toBe(true)
    expect(['style.css', 'component.json', 'icon.png'].some(lintedFile)).toBe(false)
  })
  it('explains a refused test message by its code', () => {
    expect(previewMessageError(new Error("Error invoking remote method 'studio:preview-message': Error: component_not_listening"))).toContain("on('message')")
    expect(previewMessageError(new Error('component_not_accepting'))).toContain('não declara messages')
    expect(previewMessageError(new Error('boom'))).toBe('A mensagem não pôde ser enviada.')
  })
  it('samples each theme token', () => {
    const tokens = new ComponentTheme().tokens()
    expect(tokenSample('--stcore-bg', tokens['--stcore-bg'])).toBe('color')
    expect(tokenSample('--stcore-radius', tokens['--stcore-radius'])).toBe('radius')
    expect(tokenSample('--stcore-mono', tokens['--stcore-mono'])).toBe('font')
    expect(tokenSample('--stcore-scan', tokens['--stcore-scan'])).toBe('value')
  })
})
