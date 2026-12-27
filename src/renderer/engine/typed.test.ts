import { expect, it, vi } from 'vitest'
import { addDraft, carryDraft, endLostEdits, giveBack, keys, settingsPatch, typed } from './typed'

const draft = (owner: string) => typed.get(keys.draft(owner))

it('gives a text back to its own conversation, before what was typed since, and says why', () => {
  const heard = vi.fn(), stop = typed.subscribe(heard)
  giveBack('ana', 'oi', 'caiu')
  expect([draft('ana'), typed.get(keys.notice('ana')), draft('bia')]).toEqual(['oi', 'caiu', undefined])
  expect(heard).toHaveBeenCalledTimes(2)
  typed.set(keys.draft('ana'), 'depois')
  giveBack('ana', 'antes', 'caiu')
  expect(draft('ana')).toBe('antes\ndepois')
  heard.mockClear()
  typed.set(keys.draft('ana'), ''); typed.set(keys.draft('ana'), '')
  expect([draft('ana'), heard.mock.calls.length]).toEqual([undefined, 1])
  stop()
})

it('puts a text in a field after what was typed there', () => {
  addDraft('gil', 'um')
  addDraft('gil', 'dois')
  expect(draft('gil')).toBe('um\n\ndois')
})

it('carries what was typed in a card being prepared to its conversation, and to no other card', () => {
  typed.set(keys.draft(keys.preparing('n1')), 'faça isto')
  carryDraft('n2', 'caio')
  expect(draft('caio')).toBeUndefined()
  carryDraft('n1', 'dora')
  expect([draft('dora'), draft(keys.preparing('n1'))]).toEqual(['faça isto', undefined])
  carryDraft('n1', 'dora')
  expect(draft('dora')).toBe('faça isto')
})

it('keeps an edit while its conversation is on a card, shown or not; then lets the message go and keeps the text', () => {
  const release = vi.fn(), edit = { id: 7, before: 'a', text: 'a melhor' }
  typed.set(keys.editing('eva'), edit)
  endLostEdits([{ engineAgent: 'eva', nodeId: 'n' }], release)
  expect([typed.get(keys.editing('eva')), release.mock.calls.length]).toEqual([edit, 0])
  endLostEdits([{ engineAgent: 'eva', nodeId: null }], release)
  expect(typed.get(keys.editing('eva'))).toBeUndefined()
  expect(release).toHaveBeenCalledExactlyOnceWith(7)
  expect(draft('eva')).toBe('a melhor')
  typed.set(keys.editing('fred'), { id: 8, before: 'a', text: 'a' })
  endLostEdits([], release)
  expect([draft('fred'), release.mock.calls.length]).toEqual([undefined, 2])
})

it('saves only the options that changed', () => {
  expect(settingsPatch({ model: 'opus' }, { model: ' haiku ', role: '' })).toEqual({ model: 'haiku' })
  expect(settingsPatch({ model: 'opus', role: 'revisa' }, { model: '', role: 'revisa' })).toEqual({ model: '' })
  expect(settingsPatch({}, { model: '', role: ' ' })).toEqual({})
})
