import { expect, it } from 'vitest'
import { createCodexDelivery } from './codex-delivery'

it('keeps the retired transport inert until main injects the shared host', async () => {
  let writes = 0
  const deliver = createCodexDelivery({ registry: {}, inspect: async () => { writes++; return {} } })
  const result = await deliver({ sessionId: 'legacy', generation: 1, envelope: 'text', signal: new AbortController().signal, onAttempt: () => { writes++ } })
  expect(result).toEqual({ state: 'not_ready', reason: 'delivery_host_required' })
  expect(writes).toBe(0)
})

