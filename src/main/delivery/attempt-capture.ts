// Delivery captures (D41, 2026-10-28): every attempt that may have written and ended uncertain leaves the last screen
// the host saw in <userData>/delivery-captures, so a stalled delivery is diagnosed from main's own view and can become a
// fixture. Local only, like the conversation it shows; the newest KEEP files stay.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DeliveryScreen } from './adapter'

const KEEP = 30
export type CaptureEntry = { requestId: string; preset: string; reason: string; envelope: string; screen: DeliveryScreen }
export function captureFile(entry: CaptureEntry, at: Date): string {
  return `${at.toISOString().replace(/[:.]/g, '-')}-${entry.preset}-${entry.reason.replace(/[^a-z0-9_-]/gi, '_')}.json`
}
export function deliveryCaptures(directory: string, now = () => new Date()) {
  return (entry: CaptureEntry): void => {
    mkdirSync(directory, { recursive: true })
    const { screen } = entry
    writeFileSync(join(directory, captureFile(entry, now())), JSON.stringify({
      schemaVersion: 1, origin: 'delivery-capture', requestId: entry.requestId, preset: entry.preset, reason: entry.reason, envelope: entry.envelope,
      viewport: { cols: screen.cols, rows: screen.rows }, cursor: screen.cursor, modes: { bracketedPaste: screen.bracketedPaste, altScreen: screen.altScreen },
      seq: screen.seq, lines: screen.lines, styled: screen.styled
    }, null, 1))
    const files = readdirSync(directory).filter(name => name.endsWith('.json')).sort()
    for (const old of files.slice(0, Math.max(0, files.length - KEEP))) rmSync(join(directory, old), { force: true })
  }
}
