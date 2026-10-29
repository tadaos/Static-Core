import { afterEach, expect, it, vi } from 'vitest'
import { AutoResume, type AutoResumeDeps } from '../auto-resume'
import { DeliveryHost } from '../delivery/host'
import { createClaudeAdapter } from '../delivery/claude'
import { binding, inspection } from '../delivery/test-screens'

afterEach(() => vi.useRealTimers())

function setup(secondReady = false) {
  const calls: string[] = [], writes = vi.fn()
  const next = '66666666-6666-4666-8666-666666666666'
  const nextBinding = { ...binding, nodeId: next, cardId: next, agentId: next }
  let release!: (value: ReturnType<typeof inspection>) => void
  const inspect = vi.fn((id: string) => id === next && secondReady
    ? Promise.resolve(inspection(undefined, { sessionId: next }))
    : new Promise<ReturnType<typeof inspection>>(resolve => { if (id === binding.agentId) release = resolve }))
  const adapter = createClaudeAdapter()
  // The test's own clock: performance.now() of a fresh worker can be under the settle quiet window (settle.ts), and the
  // fixture's lastOutputAt is 0, so the host must measure quiet with the faked Date.
  const host = new DeliveryHost({ write: writes, inspect, now: () => Date.now(), resolveResume: target => ({ binding: target, adapter, launch: { promptRevision: 1, promptSeq: 1 } }) })
  const deps: AutoResumeDeps = {
    clock: { now: () => Date.now(), wallNow: () => Date.now() },
    deadline: (at, parent) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new DOMException('deadline', 'TimeoutError')), at - Date.now())
      const abort = () => controller.abort(parent.reason)
      parent.addEventListener('abort', abort, { once: true })
      controller.signal.addEventListener('abort', () => { clearTimeout(timer); parent.removeEventListener('abort', abort) }, { once: true })
      return controller.signal
    },
    noAutorun: false,
    card: () => ({ preset: 'claude', startup: 'claude', autoResume: true, agent: true }),
    reopen: async (_, nodeId) => {
      calls.push(nodeId)
      return { session: { id: nodeId === next ? nextBinding.cardId : binding.cardId, generation: 1 }, program: 'pwsh', granted: {}, startup: { prefilled: true, submitted: true, seq: 1 } }
    },
    waitBinding: async (_, nodeId) => nodeId === next ? nextBinding : binding,
    observeReady: (target, signal) => host.observeResumeReady(target, signal),
    providers: preset => ({ detector: preset === 'claude' }),
    association: () => 'unchanged', emit() {}
  }
  const queue = new AutoResume(deps)
  return { queue, calls, inspect, writes, next, release: () => release(inspection()) }
}

it('restores the next card immediately while a hung inspection consumes only its own 60 s budget', async () => {
  vi.useFakeTimers()
  const run = setup(true)
  const done = run.queue.start([binding, { workspaceId: binding.workspaceId, nodeId: run.next }])
  await vi.advanceTimersByTimeAsync(59999)
  expect(run.inspect.mock.calls.filter(([id]) => id === binding.agentId)).toHaveLength(1)
  expect(run.calls).toEqual([binding.nodeId, run.next])
  expect(run.queue.snapshot(binding.workspaceId).items.map(item => item.state)).toEqual(['waiting_ready', 'ready'])
  await vi.advanceTimersByTimeAsync(1)
  await done
  expect(run.calls).toEqual([binding.nodeId, run.next])
  expect(run.queue.snapshot(binding.workspaceId).items[0]).toMatchObject({ state: 'waiting_user', reason: 'timeout' })
  const final = run.queue.snapshot(binding.workspaceId)
  const inspections = run.inspect.mock.calls.length
  run.release()
  await Promise.resolve()
  expect(run.inspect).toHaveBeenCalledTimes(inspections)
  expect(run.queue.snapshot(binding.workspaceId)).toEqual(final)
  expect(run.writes).not.toHaveBeenCalled()
  await run.queue.close()
})

it('expires each concurrent card at its own 60 s deadline even when both inspections hang', async () => {
  vi.useFakeTimers()
  const run = setup()
  const done = run.queue.start([binding, { workspaceId: binding.workspaceId, nodeId: run.next }])
  await vi.advanceTimersByTimeAsync(59999)
  expect(run.inspect).toHaveBeenCalledTimes(2)
  expect(run.queue.snapshot(binding.workspaceId).items.map(item => item.state)).toEqual(['waiting_ready', 'waiting_ready'])
  await vi.advanceTimersByTimeAsync(1)
  await done
  for (const item of run.queue.snapshot(binding.workspaceId).items) expect(item).toMatchObject({state:'waiting_user',reason:'timeout'})
  expect(run.writes).not.toHaveBeenCalled()
  await run.queue.close()
})

it('cancels a pending inspection safely; its late completion cannot inspect again, publish ready or write', async () => {
  vi.useFakeTimers()
  const run = setup()
  const done = run.queue.start([binding])
  await vi.advanceTimersByTimeAsync(0)
  await run.queue.cancel(binding.workspaceId, binding.nodeId)
  await done
  const final = run.queue.snapshot(binding.workspaceId)
  expect(final.items[0]).toMatchObject({ state: 'cancelled', reason: 'superseded' })
  run.release()
  await vi.advanceTimersByTimeAsync(1000)
  expect(run.queue.snapshot(binding.workspaceId)).toEqual(final)
  expect(run.inspect).toHaveBeenCalledTimes(1)
  expect(run.writes).not.toHaveBeenCalled()
  await run.queue.close()
})
