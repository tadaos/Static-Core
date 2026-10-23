import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { PortalProgress, PortalBounds, PortalNavigateInput } from '../../../packages/protocol/portal'
import { PortalLifecycle } from './lifecycle'

it('orders progress across instances and invalidates old generations before publishing', () => {
  const lifecycle = new PortalLifecycle()
  const node = { workspaceId: randomUUID(), portalId: randomUUID() }
  const events: PortalProgress[] = []
  const invalidations: unknown[] = []
  lifecycle.onProgress(event => {
    expect(PortalProgress.safeParse(event).success).toBe(true)
    events.push(event)
  })
  lifecycle.onInvalidate(binding => {
    expect(() => lifecycle.require(binding)).toThrow('portal_generation_changed')
    invalidations.push(binding)
  })
  const first = lifecycle.create(node)
  expect(() => lifecycle.create(node)).toThrow('portal_busy')
  lifecycle.update(first, { hasGrant: true })
  const next = lifecycle.changeGeneration(first)
  expect(lifecycle.snapshot(node).hasGrant).toBe(false)
  expect(() => lifecycle.require(first)).toThrow('portal_generation_changed')
  lifecycle.destroy(next)
  lifecycle.destroy(next)
  const second = lifecycle.create(node)
  expect(second.instance).not.toBe(first.instance)
  expect(events.at(-1)!.epoch).toBe(2)
  expect(events.every((event, index) => index === 0 || event.seq > events[index - 1].seq)).toBe(true)
  expect(invalidations).toHaveLength(2)
})
it('copies snapshots/events, contains subscriber failures, and rejects malformed inputs', () => {
  const lifecycle = new PortalLifecycle()
  const node = { workspaceId: randomUUID(), portalId: randomUUID() }
  lifecycle.onProgress(() => { throw new Error('UI closed') })
  const unsubscribe = lifecycle.onProgress(event => { event.binding.generation = 999 })
  const binding = lifecycle.create(node)
  expect(lifecycle.snapshot(node).binding).toEqual(binding)
  unsubscribe()
  expect(PortalNavigateInput.safeParse({ ...node, url: 'file:///secret' }).success).toBe(false)
  expect(PortalBounds.safeParse({ binding, revision: 0, rect: { x: 0, y: 0, width: NaN, height: 1 }, clip: { x: 0, y: 0, width: 1, height: 1 }, visible: true, active: true }).success).toBe(false)
  expect(PortalProgress.safeParse({ ...lifecycle.snapshot(node), token: 'secret' }).success).toBe(false)
})
it('orders reentrant updates from grant invalidation without losing destruction', () => {
  const lifecycle = new PortalLifecycle()
  const node = { workspaceId: randomUUID(), portalId: randomUUID() }
  const binding = lifecycle.create(node)
  const events: PortalProgress[] = []
  lifecycle.onProgress(event => events.push(event))
  lifecycle.onInvalidate(() => {
    const current = lifecycle.snapshot(node)
    if (!current.destroyed) lifecycle.update(current.binding, { title: 'grant revoked' })
  })
  const next = lifecycle.changeGeneration(binding)
  lifecycle.destroy(next)
  expect(events.every((event, index) => !index || event.seq > events[index - 1].seq)).toBe(true)
  expect(lifecycle.snapshot(node).destroyed).toBe(true)
  expect(events.at(-1)!.destroyed).toBe(true)
})
