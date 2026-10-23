import { afterEach, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { FixtureCapture } from './capture'
import { DeliveryCaptureFixture, DeliveryDiagnosticCaptureFixture, DeliveryCaptureSaveInput, DeliveryCaptureResult, DeliveryCaptureSaveResult } from '../../../packages/protocol/delivery-capture'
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

it.each(['claude', 'codex'] as const)('captures diagnostic %s even when NOT ready, retaining novel text with redaction', async preset => {
  const h = await harness(preset, raw => {
    raw.lines[raw.cursor.y] = preset === 'claude' ? '❯ private draft sk-secret' : '› private draft sk-secret'
    raw.styled![raw.cursor.y].runs[0].text = raw.lines[raw.cursor.y]
    raw.lines[raw.rows - 1] = 'unknown footer C:\\private\\folder'
    raw.styled![raw.rows - 1].runs[0].text = raw.lines[raw.rows - 1]
    return raw
  })
  await expect(h.collector.capture(h.input)).rejects.toThrow(/^capture_/)
  const result = await h.collector.capture({ ...h.input, diagnostic: true })
  expect(result.fixture).toMatchObject({ diagnostic: true, validation: 'diagnostic-only' })
  expect(DeliveryDiagnosticCaptureFixture.safeParse(result.fixture).success).toBe(true)
  expect(DeliveryCaptureFixture.safeParse(result.fixture).success).toBe(false)
  expect(DeliveryCaptureResult.safeParse(result).success).toBe(true)
  expect(JSON.stringify(result)).not.toContain('sk-secret')
  expect(result.preview).toContain('private draft <redacted>')
  expect(result.preview).toContain('unknown footer C:\\private\\folder')
  expect(result.fixture.omittedRegions).toEqual([])
  expect(result.fixture.cursor.y).toBeGreaterThanOrEqual(0)
  expect(result.fixture.composer).toEqual({ start: 0, end: result.fixture.viewport.rows - 1 })
  expect(await readdir(h.root)).toEqual([])
})

it('redacts secrets, emails and profile paths across styled runs while retaining style and other text', async () => {
  const h = await harness('codex', raw => {
    const texts = ['footer sk-', 'project-SECRET ghp_', 'abcdef Bearer abc.def a', 'b'.repeat(64) + ' a@host.test C:\\Users\\Someone\\repo ' + homedir() + '/work 0x' + 'c'.repeat(32)]
    const style = raw.styled![0].runs[0]
    raw.styled![0].runs = texts.map((text, index) => ({ ...style, text, dim: index === 0 }))
    raw.lines[0] = texts.join('')
    return raw
  })
  const result = await h.collector.capture({ ...h.input, diagnostic: true })
  expect(result.fixture.lines[0]).toBe('footer <redacted> <redacted> <redacted> <redacted> <redacted> <home>\\repo <home>/work <redacted>')
  expect(result.fixture.styled[0].runs[0].dim).toBe(true)
  expect(result.fixture.styled[0].runs.map(run => run.text).join('')).toBe(result.fixture.lines[0])
  await h.collector.save(result.captureId, { confirmed: true, digest: result.digest })
  const stored = await readFile(join(h.root, 'codex', 'diag-0.163.0-1.json'), 'utf8')
  expect(stored).not.toMatch(/SECRET|abcdef|abc\.def|host\.test|Someone/)
})

it('allocates numbered diagnostic filenames without overwriting, including concurrent saves', async () => {
  const h = await harness()
  const first = await h.collector.capture({ ...h.input, diagnostic: true })
  const second = await h.collector.capture({ ...h.input, diagnostic: true })
  const saved = await Promise.all([first, second].map(result => h.collector.save(result.captureId, { confirmed: true, digest: result.digest })))
  expect(saved.map(value => value.filename).sort()).toEqual(['diag-0.163.0-1.json', 'diag-0.163.0-2.json'])
  for (const { filename } of saved) expect(JSON.parse(await readFile(join(h.root, 'codex', filename), 'utf8')).diagnostic).toBe(true)
  const positive = await h.collector.capture(h.input)
  expect((await h.collector.save(positive.captureId, { confirmed: true, digest: positive.digest })).filename).toBe('real-0.163.0.json')
})

it('keeps diagnostic input and binding guards even while output may change', async () => {
  const h = await harness('codex', (raw, slept) => ({ ...raw, humanInputRevision: slept ? 1 : 0 }))
  await expect(h.collector.capture({ ...h.input, diagnostic: true })).rejects.toThrow('capture_unstable')
})
