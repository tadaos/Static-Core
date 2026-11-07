import { describe, expect, it } from 'vitest'
import type { ComponentSetting } from '../../../packages/protocol/components'
import { parseSetting, settingDefaultLabel, settingDraft, settingsValues } from './component-settings'

const text: ComponentSetting = { key: 'title', label: 'Título', type: 'text', default: 'Olá' }
const free: ComponentSetting = { key: 'note', label: 'Nota', type: 'text' }
const number: ComponentSetting = { key: 'limit', label: 'Limite', type: 'number', default: 10 }
const flag: ComponentSetting = { key: 'compact', label: 'Compacto', type: 'boolean', default: true }
const plain: ComponentSetting = { key: 'debug', label: 'Depurar', type: 'boolean' }
const select: ComponentSetting = { key: 'mode', label: 'Modo', type: 'select', options: ['a', 'b'], default: 'a' }
const open: ComponentSetting = { key: 'pick', label: 'Escolha', type: 'select', options: ['x', 'y'] }

describe('component settings fields', () => {
  it('starts each field from the saved value, else the default', () => {
    expect(settingDraft(text, {})).toBe('Olá')
    expect(settingDraft(text, { title: 'Meu' })).toBe('Meu')
    expect(settingDraft(free, {})).toBe('')
    expect(settingDraft(number, {})).toBe('10')
    expect(settingDraft(number, { limit: 2.5 })).toBe('2.5')
    expect(settingDraft(flag, {})).toBe(true)
    expect(settingDraft(flag, { compact: false })).toBe(false)
    expect(settingDraft(plain, {})).toBe(false)
    expect(settingDraft(open, {})).toBe('')
  })
  it('shows the default by type', () => {
    expect(settingDefaultLabel(text)).toBe('padrão: Olá')
    expect(settingDefaultLabel(free)).toBe('sem padrão')
    expect(settingDefaultLabel({ ...free, default: '' })).toBe('padrão: vazio')
    expect(settingDefaultLabel(number)).toBe('padrão: 10')
    expect(settingDefaultLabel(flag)).toBe('padrão: ligado')
    expect(settingDefaultLabel(plain)).toBe('padrão: desligado')
    expect(settingDefaultLabel(select)).toBe('padrão: a')
  })
  it('validates text, leaving out the default and an empty field without one', () => {
    expect(parseSetting(text, 'Olá')).toEqual({ ok: true, value: undefined })
    expect(parseSetting(text, '')).toEqual({ ok: true, value: '' })
    expect(parseSetting(text, 'x')).toEqual({ ok: true, value: 'x' })
    expect(parseSetting(free, '')).toEqual({ ok: true, value: undefined })
    expect(parseSetting(free, 'a\u0001b').ok).toBe(false)
    expect(parseSetting(free, 'a'.repeat(1025)).ok).toBe(false)
  })
  it('parses numbers (comma decimal too) and refuses anything else', () => {
    expect(parseSetting(number, ' 12 ')).toEqual({ ok: true, value: 12 })
    expect(parseSetting(number, '1,5')).toEqual({ ok: true, value: 1.5 })
    expect(parseSetting(number, '-2e3')).toEqual({ ok: true, value: -2000 })
    expect(parseSetting(number, '10')).toEqual({ ok: true, value: undefined })
    expect(parseSetting(number, '')).toEqual({ ok: true, value: undefined })
    for (const bad of ['abc', '1.2.3', '0x10', 'Infinity', '1e999', '--1']) expect(parseSetting(number, bad).ok).toBe(false)
  })
  it('saves booleans only when off their default', () => {
    expect(parseSetting(flag, true)).toEqual({ ok: true, value: undefined })
    expect(parseSetting(flag, false)).toEqual({ ok: true, value: false })
    expect(parseSetting(plain, false)).toEqual({ ok: true, value: undefined })
    expect(parseSetting(plain, true)).toEqual({ ok: true, value: true })
  })
  it('accepts only declared options', () => {
    expect(parseSetting(select, 'b')).toEqual({ ok: true, value: 'b' })
    expect(parseSetting(select, 'a')).toEqual({ ok: true, value: undefined })
    expect(parseSetting(open, '')).toEqual({ ok: true, value: undefined })
    expect(parseSetting(open, 'z').ok).toBe(false)
  })
  it('builds the whole set, with per-field errors and the 4 KiB quota', () => {
    const all = [text, number, flag, select]
    expect(settingsValues(all, { title: 'Meu', limit: '3', compact: true, mode: 'b' })).toEqual({ ok: true, values: { title: 'Meu', limit: 3, mode: 'b' } })
    // A field the form never touched counts as its default.
    expect(settingsValues(all, {})).toEqual({ ok: true, values: {} })
    expect(settingsValues(all, { limit: 'x', mode: 'z' })).toEqual({ ok: false, quota: false, errors: { limit: expect.any(String), mode: expect.any(String) } })
    const many = Array.from({ length: 5 }, (_, at): ComponentSetting => ({ key: `k${at}`, label: 'K', type: 'text' }))
    const result = settingsValues(many, Object.fromEntries(many.map(each => [each.key, 'é'.repeat(1000)])))
    expect(result).toEqual({ ok: false, quota: true, errors: {} })
  })
})
