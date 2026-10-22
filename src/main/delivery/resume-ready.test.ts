import { expect, it } from 'vitest'
import { DeliveryHost } from './host'
import { createClaudeAdapter } from './claude'
import { binding, inspection } from './test-screens'

it('waits for started before inspecting and reports shutdown cancellation', async () => {
  let started = false
  let inspections = 0
  const adapter = createClaudeAdapter()
  const host = new DeliveryHost({
    write() {},
    sleep: async () => { started = true },
    inspect: async () => {
      expect(started).toBe(true)
      inspections++
      return inspection()
    },
    resolveResume: () => ({ binding, adapter, launch: { promptRevision: 1, promptSeq: 1 }, state: started ? undefined : 'not_started' })
  })
  expect((await host.observeResumeReady(binding, new AbortController().signal)).ready).toBe(true)
  expect(inspections).toBe(4)
  const controller = new AbortController()
  controller.abort('shutdown')
  expect((await host.observeResumeReady(binding, controller.signal)).reason).toBe('shutdown')
  const duringInspect = new AbortController()
  const closingHost = new DeliveryHost({
    write() {},
    inspect: async () => {
      duringInspect.abort('shutdown')
      throw new Error('terminal closed')
    },
    resolveResume: () => ({ binding, adapter, launch: { promptRevision: 1, promptSeq: 1 } })
  })
  expect((await closingHost.observeResumeReady(binding, duringInspect.signal)).reason).toBe('shutdown')
})

it('observes two stable screens without typing quiet, bracketed paste, permissions or writes', async () => {
  let time = 0
  let writes = 0
  const adapter = createClaudeAdapter()
  const host = new DeliveryHost({ now: () => time, sleep: async ms => { time += ms }, write: () => { writes++ }, inspect: async () => inspection(undefined, { bracketedPaste: false, humanInputRevision: 10 }), resolveResume: () => ({ binding, adapter, launch: { promptRevision: 1, promptSeq: 1 } }) })
  expect(await host.observeResumeReady(binding, new AbortController().signal)).toEqual({ ready: true, reason: null, detailCode: null })
  expect(time).toBe(150)
  expect(writes).toBe(0)
})
it('waits through modals and changed human revisions and cancels without writing', async () => {
  let sleeps = 0
  const controller = new AbortController()
  const adapter = createClaudeAdapter()
  const host = new DeliveryHost({ sleep: async () => {
    sleeps++
    if (sleeps === 3) controller.abort()
  }, write: () => { throw new Error('must not write') }, inspect: async () => inspection('draft', { humanInputRevision: sleeps }), resolveResume: () => ({ binding, adapter, launch: { promptRevision: 1, promptSeq: 1 } }) })
  expect((await host.observeResumeReady(binding, controller.signal)).reason).toBe('superseded')
  expect(sleeps).toBe(3)
})
it('refuses stale generations, a returned shell, and an unavailable adapter', async () => {
  for (const kind of ['generation', 'prompt', 'adapter'] as const) {
    const adapter = createClaudeAdapter()
    const host = new DeliveryHost({ write() {}, inspect: async () => inspection(undefined, kind === 'generation' ? { generation: 2 } : kind === 'prompt' ? { promptRevision: 2 } : {}), resolveResume: () => ({ binding, adapter: kind === 'adapter' ? null : adapter, launch: { promptRevision: 1, promptSeq: 1 } }) })
    expect((await host.observeResumeReady(binding, new AbortController().signal)).reason).toBe(kind === 'adapter' ? 'detector_unavailable' : kind === 'generation' ? 'generation_changed' : 'target_exited')
  }
})
it('resets stability after typing and rechecks the binding after each asynchronous inspection', async () => {
  let samples = 0
  let sleeps = 0
  const adapter = createClaudeAdapter()
  const host = new DeliveryHost({ write() {}, sleep: async () => { sleeps++ }, inspect: async () => {
    samples++
    return inspection(undefined, { humanInputRevision: samples > 2 ? 1 : 0 })
  }, resolveResume: () => ({ binding, adapter, launch: { promptRevision: 1, promptSeq: 1 } }) })
  expect((await host.observeResumeReady(binding, new AbortController().signal)).ready).toBe(true)
  expect(sleeps).toBe(2)
  let current = true
  const changed = new DeliveryHost({ write() {}, inspect: async () => {
    current = false
    return inspection()
  }, resolveResume: () => current ? { binding, adapter, launch: { promptRevision: 1, promptSeq: 1 } } : undefined })
  expect((await changed.observeResumeReady(binding, new AbortController().signal)).reason).toBe('generation_changed')
})
