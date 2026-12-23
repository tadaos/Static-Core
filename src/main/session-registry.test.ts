import { expect, it } from 'vitest'
import { SessionRegistry } from './session-registry'
import { testAgent } from './test-agent'

it('gives a terminal no credential, and authenticates only a conversation of the engine', () => {
  const registry = new SessionRegistry('pipe'), shell = registry.createTerminal('w'), agent = testAgent(registry)
  expect(shell).toMatchObject({ provider: 'pwsh', active: true, token: '' })
  expect(() => registry.credentials(shell.id)).toThrow('no credential')
  for (const token of ['', '0'.repeat(64)]) expect(() => registry.authenticate({ sessionId: shell.id, generation: 1, token })).toThrow('Unauthorized')
  const credentials = registry.credentials(agent.id)
  expect(registry.authenticate(credentials)).toBe(agent)
  expect(() => registry.authenticate({ ...credentials, token: '0'.repeat(64) })).toThrow('Unauthorized')
  // The live count: terminals only.
  expect(registry.list('w').map(session => session.id)).toEqual([shell.id])
  const revoked: string[] = []
  registry.onRevoke(id => revoked.push(id))
  registry.revoke(agent.id); registry.revoke(agent.id); registry.revoke(shell.id)
  expect(revoked).toEqual([agent.id, shell.id])
  expect(() => registry.authenticate(credentials)).toThrow('Unauthorized')
  expect(() => registry.createTerminal('w', shell.id)).toThrow('already used')
})
