import { expect, it } from 'vitest'
import { DeliveryHost } from './host'
import { createClaudeAdapter } from './claude'
import { binding, inspection } from './test-screens'
import { createCodexAdapter } from './codex'
import { codexInspection } from './codex.test-screens'
import hooksReview from '../fixtures/delivery/codex/hooks-review.synthetic.json'

it('waits for started before inspecting and reports shutdown cancellation', async () => {
  let started = false
  let inspections = 0
  const adapter = createClaudeAdapter()
  const host = new DeliveryHost({
    write() {},
    now: () => 100000, // long after the screens' last output (D61: settled)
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
  let time = 5000
  let writes = 0
  const adapter = createClaudeAdapter()
  const host = new DeliveryHost({ now: () => time, sleep: async ms => { time += ms }, write: () => { writes++ }, inspect: async () => inspection(undefined, { bracketedPaste: false, humanInputRevision: 10 }), resolveResume: () => ({ binding, adapter, launch: { promptRevision: 1, promptSeq: 1 } }) })
  expect(await host.observeResumeReady(binding, new AbortController().signal)).toEqual({ ready: true, reason: null, detailCode: null })
  expect(time).toBe(5150)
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
    const host = new DeliveryHost({ write() {}, inspect: async () => inspection(undefined, kind === 'generation' ? { generation: 2 } : kind === 'prompt' ? { promptRevision: 2 } : {}), resolveResume: () => ({ binding, adapter: kind === 'adapter' ? null : adapter, shellPromptGuard:true, launch: { promptRevision: 1, promptSeq: 1 } }) })
    expect((await host.observeResumeReady(binding, new AbortController().signal)).reason).toBe(kind === 'adapter' ? 'detector_unavailable' : 'generation_changed')
  }
})
it('resets stability after typing and rechecks the binding after each asynchronous inspection', async () => {
  let samples = 0
  let sleeps = 0
  const adapter = createClaudeAdapter()
  const host = new DeliveryHost({ write() {}, now: () => 100000, sleep: async () => { sleeps++ }, inspect: async () => {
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

it('returns a closed hooks_review observation immediately without writing or approving', async () => {
  const observed: unknown[] = []
  const host = new DeliveryHost({
    inspect: async () => codexInspection(undefined, { lines: hooksReview.lines, rows: hooksReview.lines.length, cursor: hooksReview.cursor,
      styled: hooksReview.lines.map((text, row) => ({ row, runs: [{ text, fg: -1, bg: -1, dim: false, italic: false, inverse: row === 3 }] })) }),
    write() { throw new Error('must never approve hooks') },
    sleep() { throw new Error('must not wait the whole budget') },
    resolveResume: () => ({ binding, adapter, launch: { promptRevision: 1, promptSeq: 1 } })
  })
  const adapter = createCodexAdapter()
  expect(await host.observeResumeReady(binding, new AbortController().signal, reason => observed.push(reason))).toEqual({ ready: false, reason: null, detailCode: null, readinessReason: 'hooks_review' })
  expect(observed).toEqual(['inspect_pending', 'hooks_review'])
})

it('keeps the last detector diagnostic as a closed code when the budget expires', async () => {
  const controller = new AbortController()
  const adapter = createCodexAdapter()
  const host = new DeliveryHost({ write() {}, inspect: async () => codexInspection(undefined, { lines: ['unknown real footer'], rows: 1, styled: [{ row: 0, runs: [] }] }),
    sleep: async () => { controller.abort(new DOMException('expired', 'TimeoutError')) },
    resolveResume: () => ({ binding, adapter, launch: { promptRevision: 1, promptSeq: 1 } }) })
  expect(await host.observeResumeReady(binding, controller.signal)).toEqual({ ready: false, reason: 'timeout', detailCode: null, readinessReason: 'no_composer' })
})
