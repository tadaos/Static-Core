import { expect, it, vi } from 'vitest'
import { abortableResumeStep } from './abortable'

it('releases a noncooperative pending operation on abort and consumes its late failure', async () => {
  const controller = new AbortController()
  let fail!: (reason: unknown) => void
  const operation = abortableResumeStep(controller.signal, () => new Promise<void>((_, reject) => { fail = reject }))
  const outcome = expect(operation).rejects.toBe('timeout')
  controller.abort('timeout')
  await outcome
  fail(new Error('late dependency failure'))
  await Promise.resolve()
})

it('does not start a cancelled step and removes its listener after settlement', async () => {
  const controller = new AbortController(), step = vi.fn(async () => 1)
  const remove = vi.spyOn(controller.signal, 'removeEventListener')
  expect(await abortableResumeStep(controller.signal, step)).toBe(1)
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
  controller.abort('superseded')
  await expect(abortableResumeStep(controller.signal, step)).rejects.toBe('superseded')
  expect(step).toHaveBeenCalledTimes(1)
})

it('releases a hanging reopen step without running a late guarded write or starting a duplicate step', async () => {
  const controller = new AbortController(), write = vi.fn(), launch = vi.fn()
  let complete!: () => void
  const reopened = abortableResumeStep(controller.signal, async () => {
    launch()
    await new Promise<void>(resolve => { complete = resolve })
    controller.signal.throwIfAborted()
    write()
  })
  const stopped = expect(reopened).rejects.toBe('superseded')
  controller.abort('superseded')
  await stopped
  await expect(abortableResumeStep(controller.signal, async () => { launch(); write() })).rejects.toBe('superseded')
  complete()
  await Promise.resolve()
  expect(launch).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled()
})
