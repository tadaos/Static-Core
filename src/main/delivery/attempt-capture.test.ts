import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DeliveryHost } from './host'
import { createClaudeAdapter } from './claude'
import { deliveryCaptures, type CaptureEntry } from './attempt-capture'
import { deliveryScreen } from './host'
import { binding, envelope, inspection, pasted } from './test-screens'

describe('delivery captures (D41)', () => {
  it('an attempt that pasted and could not prove it hands its last screen to capture once', async () => {
    let clock = 100000, stage = 'empty'
    const captured: CaptureEntry[] = []
    const host = new DeliveryHost({
      now: () => clock, sleep: async ms => { clock += ms }, pasteTimeoutMs: 450, confirmationTimeoutMs: 450,
      // What lands is not the envelope: the paste cannot be proven.
      inspect: async () => stage === 'empty' ? inspection() : pasted('something else'),
      write: () => { stage = 'pasted' },
      capture: entry => { captured.push(entry) }
    })
    const result = await host.attempt(createClaudeAdapter(), {
      binding, requestId: 'r1', envelope, signal: new AbortController().signal, launch: { promptRevision: 1, promptSeq: 1 }, hooks: true,
      eligible: () => null, prepare() {}, written() {}, confirmed() {}, unknown() {}
    })
    expect(result).toEqual({ state: 'unknown', reason: 'paste_not_verified' })
    expect(captured).toHaveLength(1)
    expect(captured[0]).toMatchObject({ requestId: 'r1', preset: 'claude', reason: 'paste_not_verified', envelope })
    expect(captured[0].screen.lines.join('\n')).toContain('something else')
  })
  it('writes one JSON file per capture and keeps only the newest 30', () => {
    const directory = mkdtempSync(join(tmpdir(), 'captures-'))
    try {
      let t = Date.UTC(2026, 9, 28)
      const save = deliveryCaptures(directory, () => new Date(t += 1000))
      const screen = deliveryScreen(inspection(), 0, null)
      for (let i = 0; i < 32; i++) save({ requestId: `r${i}`, preset: 'codex', reason: 'paste_not_verified', envelope: 'x', screen })
      const files = readdirSync(directory).sort()
      expect(files).toHaveLength(30)
      expect(JSON.parse(readFileSync(join(directory, files.at(-1)!), 'utf8'))).toMatchObject({ origin: 'delivery-capture', requestId: 'r31', preset: 'codex', lines: screen.lines })
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
})
