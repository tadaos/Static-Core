import { expect, it } from 'vitest'
import { associate } from './identity'

const base = { provider: 'claude', providerId: '11111111-1111-4111-8111-111111111111', cwd: 'C:\\repo', authenticatedRoot: true, current: true }
it('confirms only a root current identity with effective cwd', () => {
  expect(associate(base)).toEqual({ state: 'confirmed', agent: { provider: base.provider, providerId: base.providerId, cwd: base.cwd } })
  for (const change of [{ current: false }, { authenticatedRoot: false }, { cwd: undefined }, { cwd: '' }, { cwd: 'bad\npath' }]) {
    expect(associate({ ...base, ...change })).toEqual({ state: 'unchanged' })
  }
  expect(associate({ ...base, providerId: 'not-a-uuid' })).toEqual({ state: 'invalidated', reason: 'invalid_id' })
})
it('invalidates only explicit revocation or a different provider actually launched', () => {
  const previous = { provider: 'codex', providerId: base.providerId, cwd: base.cwd }
  expect(associate({ ...base, previous, authenticatedRoot: false })).toEqual({ state: 'unchanged' })
  expect(associate({ ...base, previous, launched: true })).toEqual({ state: 'invalidated', reason: 'provider_changed' })
  expect(associate({ ...base, revoked: true })).toEqual({ state: 'invalidated', reason: 'revoked' })
  expect(associate({ ...base, revoked: true, current: false })).toEqual({ state: 'unchanged' })
  expect(associate({ ...base, authenticatedRoot: false, previous: { ...previous, providerId: 'invalid' } })).toEqual({ state: 'invalidated', reason: 'invalid_id' })
  expect(associate({ ...base, previous: { ...previous, providerId: 'invalid' } }).state).toBe('confirmed')
})
