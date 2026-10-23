import { afterEach, expect, it, vi } from 'vitest'
import { AutoResume, type AutoResumeDeps } from '../auto-resume'
import { DeliveryHost } from '../delivery/host'
import { createClaudeAdapter } from '../delivery/claude'
import { binding, inspection } from '../delivery/test-screens'

afterEach(() => vi.useRealTimers())

function setup() {
  const calls: string[] = [], writes = vi.fn()
  let release!: (value: ReturnType<typeof inspection>) => void
  const inspect = vi.fn(() => new Promise<ReturnType<typeof inspection>>(resolve => { release = resolve }))
  const adapter = createClaudeAdapter()
  const host = new DeliveryHost({ write: writes, inspect, resolveResume: () => ({ binding, adapter, launch: { promptRevision: 1, promptSeq: 1 } }) })
  const next = '66666666-6666-4666-8666-666666666666'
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
    card: (_, nodeId) => ({ preset: nodeId === next ? 'shell' : 'claude', startup: nodeId === next ? '' : 'claude', autoResume: true, agent: true }),
    reopen: async (_, nodeId) => {
      calls.push(nodeId)
      return { session: { id: binding.cardId, generation: 1 }, program: 'pwsh', granted: {}, startup: { prefilled: true, submitted: true, seq: 1 } }
    },
    waitBinding: async () => binding,
    observeReady: (target, signal) => host.observeResumeReady(target, signal),
    providers: preset => ({ detector: preset === 'claude' }),
    association: () => 'unchanged', emit() {}
  }
  const queue = new AutoResume(deps)
  return { queue, calls, inspect, writes, next, release: () => release(inspection()) }
}

it('advances the real serial queue at 60 seconds even when its first inspection never settles', async () => {
  vi.useFakeTimers()
  const run = setup()
  const done = run.queue.start([binding, { workspaceId: binding.workspaceId, nodeId: run.next }])
  await vi.advanceTimersByTimeAsync(59999)
  expect(run.inspect).toHaveBeenCalledTimes(1)
  expect(run.calls).toEqual([binding.nodeId])
  await vi.advanceTimersByTimeAsync(1)
  await done
  expect(run.calls).toEqual([binding.nodeId, run.next])
  expect(run.queue.snapshot(binding.workspaceId).items[0]).toMatchObject({ state: 'waiting_user', reason: 'timeout' })
  run.release()
  await Promise.resolve()
  expect(run.inspect).toHaveBeenCalledTimes(1)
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
