import { afterEach, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FixtureCapture } from './capture'
import { DeliveryCaptureFixture, DeliveryCaptureSaveInput, DeliveryCaptureResult, DeliveryCaptureSaveResult } from '../../../packages/protocol/delivery-capture'
import { binding, inspection } from './test-screens'
import { codexInspection } from './codex.test-screens'
import type { Inspection } from '../terminals'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
async function harness(preset: 'claude' | 'codex' = 'codex', change?: (screen: Inspection, slept: boolean) => Inspection) {
  const root = await mkdtemp(join(tmpdir(), 'stcore-fixture-test-'))
  roots.push(root)
  let slept = false
  let current = true
  let now = 0
  const collector = new FixtureCapture({ fixturesRoot: root, now: () => now, sleep: async ms => {
    expect(ms).toBe(150)
    slept = true
  }, resolve: () => current ? { binding, preset } : undefined, inspect: async () => {
    const raw = preset === 'codex' ? codexInspection() : inspection()
    if (preset === 'claude') {
      const footer = raw.cursor.y + 2
      raw.lines[footer] = '  ⏸ manual mode on · ← for agents'
      raw.styled![footer].runs[0].text = raw.lines[footer]
    }
    raw.lines[0] = 'secret conversation C:\\private\\folder sk-secret-value'
    raw.styled![0].runs[0].text = raw.lines[0]
    return change?.(raw, slept) ?? raw
  } })
  const input = { workspaceId: binding.workspaceId, nodeId: binding.nodeId, binding, version: '0.163.0' }
  return { root, collector, input, revoke: () => { current = false }, expire: () => { now += 300001 } }
}
it.each(['claude', 'codex'] as const)('captures %s geometry/styles without conversation, paths, credentials or identifying metadata', async preset => {
  const h = await harness(preset)
  const result = await h.collector.capture(h.input)
  expect(DeliveryCaptureResult.safeParse(result).success).toBe(true)
  expect(DeliveryCaptureResult.safeParse({ ...result, token: 'secret' }).success).toBe(false)
  expect(DeliveryCaptureSaveResult.safeParse({ filename: 'real-0.163.0.json' }).success).toBe(true)
  expect(DeliveryCaptureSaveResult.safeParse({ filename: '', token: 'secret' }).success).toBe(false)
  const json = JSON.stringify(result.fixture)
  expect(json).not.toMatch(/secret|private|conversation|workspaceId|agentId|timestamp/)
  expect(result.fixture.lines[0]).toBe('')
  expect(result.fixture.styled[0].runs).toEqual([])
  expect(result.fixture.validation).toBe('readiness-only')
  expect(result.fixture.cursor.relativeTo).toBe('composer')
  expect(result.preview).not.toMatch(/secret|private/)
  expect(json).not.toContain('8:35 PM')
  expect(await readdir(h.root)).toEqual([])
  expect(DeliveryCaptureFixture.safeParse(result.fixture).success).toBe(true)
})
it('requires explicit digest confirmation, saves only the immutable captured JSON and never overwrites', async () => {
  const h = await harness()
  const result = await h.collector.capture(h.input)
  await expect(h.collector.save(result.captureId, { confirmed: true, digest: 'wrong' })).rejects.toThrow('capture_confirmation_required')
  result.fixture.lines[0] = 'injected secret'
  expect(await h.collector.save(result.captureId, { confirmed: true, digest: result.digest })).toEqual({ filename: 'real-0.163.0.json' })
  const stored = await readFile(join(h.root, 'codex', 'real-0.163.0.json'), 'utf8')
  expect(stored).not.toContain('injected secret')
  await expect(h.collector.save(result.captureId, { confirmed: true, digest: result.digest })).rejects.toThrow('capture_confirmation_required')
  const again = await h.collector.capture(h.input)
  await expect(h.collector.save(again.captureId, { confirmed: true, digest: again.digest })).rejects.toThrow()
  expect(await readFile(join(h.root, 'codex', 'real-0.163.0.json'), 'utf8')).toBe(stored)
})
it('rejects drafts, unknown footer text, overlays and changes between samples', async () => {
  const changes: ((screen: Inspection, slept: boolean) => Inspection)[] = [
    raw => {
      raw.lines[raw.cursor.y] = '› human draft'
      raw.styled![raw.cursor.y].runs[0].text = raw.lines[raw.cursor.y]
      return raw
    },
    raw => {
      raw.lines[raw.rows - 1] = '? for shortcuts C:\\private'
      raw.styled![raw.rows - 1].runs[0].text = raw.lines[raw.rows - 1]
      return raw
    },
    raw => {
      raw.styled![0].runs[0].inverse = true
      return raw
    },
    (raw, slept) => ({ ...raw, humanInputRevision: slept ? 1 : 0 }),
    (raw, slept) => ({ ...raw, promptRevision: slept ? 2 : 1 }),
    (raw, slept) => ({ ...raw, generation: slept ? 2 : 1 })
  ]
  for (const change of changes) {
    const h = await harness('codex', change)
    await expect(h.collector.capture(h.input)).rejects.toThrow(/^capture_/)
    expect(await readdir(h.root)).toEqual([])
  }
})
it('refuses stale bindings, expired previews, path-like versions and schema extras', async () => {
  const h = await harness()
  await expect(h.collector.capture({ ...h.input, nodeId: binding.cardId })).rejects.toThrow('capture_target_changed')
  await expect(h.collector.capture({ ...h.input, version: '../../secret' })).rejects.toThrow()
  const result = await h.collector.capture(h.input)
  h.revoke()
  await expect(h.collector.save(result.captureId, { confirmed: true, digest: result.digest })).rejects.toThrow('capture_target_changed')
  const expired = await harness()
  const preview = await expired.collector.capture(expired.input)
  expired.expire()
  await expect(expired.collector.save(preview.captureId, { confirmed: true, digest: preview.digest })).rejects.toThrow('capture_confirmation_required')
  expect(DeliveryCaptureSaveInput.safeParse({ captureId: result.captureId, digest: result.digest, confirmed: false }).success).toBe(false)
  expect(DeliveryCaptureFixture.safeParse({ ...result.fixture, token: 'secret' }).success).toBe(false)
})
