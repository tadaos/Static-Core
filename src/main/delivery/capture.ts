import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, lstat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { homedir } from 'node:os'
import { DeliveryBinding } from '../../../packages/protocol/delivery'
import { DeliveryCaptureInput, DeliveryAnyCaptureFixture } from '../../../packages/protocol/delivery-capture'
import type { Inspection } from '../terminals'
import { claudeLayoutReadiness } from '../claude-readiness'
import { createClaudeAdapter } from './claude'
import { createCodexAdapter } from './codex'
import { deliveryScreen } from './host'

export type CaptureInput = { workspaceId: string; nodeId: string; binding: DeliveryBinding; version: string; diagnostic?: boolean }
export type CaptureDependencies = {
  inspect(id: string, options: { styled: number[] }): Promise<Inspection>
  resolve(input: CaptureInput): { binding: DeliveryBinding; preset: 'claude' | 'codex' } | undefined
  fixturesRoot: string
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}
type Pending = { input: CaptureInput; preset: 'claude' | 'codex'; json: string; digest: string; expires: number }
const placeholder = new Set(['Try "write a test for <filepath>"', 'Try "fix lint errors"'])
// Chrome allowlist is Claude-only pending a real sanitized Codex fixture.
// Unknown Codex chrome deliberately fails capture_unrecognized_text; do not widen from guesses.
function safeLine(text: string): boolean {
  const trimmed = text.trim()
  return !trimmed || /^─{20,}$/.test(trimmed) || trimmed === '❯' || trimmed === '>' || trimmed === '›' ||
    /^[❯>][ \u00a0]/.test(text) && placeholder.has(text.slice(2)) ||
    trimmed === '? for shortcuts' || trimmed === '⏸ manual mode on · ← for agents' ||
    /^✻ (?:Worked|Cooked|Baked|Churned|Cogitated) for \d{1,4}[smh] · done(?: \d{1,2}:\d{2} (?:AM|PM))?$/.test(trimmed) ||
    /^(?:[▐▛███▜▝▀▘▚▞ ]+)?Claude Code v\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(trimmed)
}
// Diagnostic export is explicitly reviewed by the user. Retain novel chrome and
// text, redacting across run boundaries so styling cannot split a secret.
function redactDiagnostic(row: NonNullable<Inspection['styled']>[number]) {
  const text = row.runs.map(run => run.text).join('')
  const home = homedir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\\/g, '[\\\\/]')
  const pattern = new RegExp(`${home}|[A-Z]:[\\\\/]Users[\\\\/][^\\\\/\\s"'<>]+|\\bBearer\\s+[^\\s"'<>]+|\\b(?:sk-|ghp_)[A-Za-z0-9_-]+|\\b(?:0x)?[0-9a-f]{32,}\\b|[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}`, 'gi')
  const spans = Array.from(text.matchAll(pattern), match => ({ start: match.index!, end: match.index! + match[0].length, replacement: /^(?:[A-Z]:[\\/]|\/)/i.test(match[0]) ? '<home>' : '<redacted>' }))
  let offset = 0
  const runs = row.runs.flatMap(run => {
    const start = offset; offset += run.text.length
    let value = '', cursor = start
    for (const span of spans) {
      if (span.end <= start || span.start >= offset) continue
      value += text.slice(cursor, Math.max(cursor, span.start))
      if (span.start >= start) value += span.replacement
      cursor = Math.min(offset, span.end)
    }
    value += text.slice(cursor, offset)
    return value ? [{ ...run, text: value }] : []
  })
  return { row: row.row, runs }
}
function sameBinding(a: DeliveryBinding, b: DeliveryBinding): boolean {
  return a.workspaceId === b.workspaceId && a.nodeId === b.nodeId && a.cardId === b.cardId && a.agentId === b.agentId && a.generation === b.generation
}
// Only the immutable sanitized preview can be saved, after digest confirmation.
export class FixtureCapture {
  private pending = new Map<string, Pending>()
  private sleep: (ms: number) => Promise<void>
  private now: () => number
  constructor(private deps: CaptureDependencies) {
    this.sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
    this.now = deps.now ?? (() => performance.now())
  }
  private current(input: CaptureInput, preset?: string) {
    let current: ReturnType<CaptureDependencies['resolve']>
    try {
      current = this.deps.resolve(input)
    } catch {
      throw new Error('capture_target_changed')
    }
    if (!current || input.workspaceId !== input.binding.workspaceId || input.nodeId !== input.binding.nodeId || !sameBinding(input.binding, current.binding) || preset && current.preset !== preset) throw new Error('capture_target_changed')
    return current
  }
  private async inspect(input: CaptureInput, preset: string) {
    this.current(input, preset)
    const read = async (styled: number[]) => {
      try {
        return await this.deps.inspect(input.binding.agentId, { styled })
      } catch {
        throw new Error('capture_inspect_failed')
      }
    }
    const size = await read([])
    if (size.rows < 1 || size.rows > 500 || size.cols < 1 || size.cols > 1000) throw new Error('capture_geometry')
    const raw = await read(Array.from({ length: size.rows }, (_, row) => row))
    this.current(input, preset)
    if (raw.generation !== input.binding.generation || raw.exited || raw.rows !== size.rows || raw.cols !== size.cols || raw.lines.length !== raw.rows || raw.styled?.length !== raw.rows) throw new Error('capture_unavailable')
    for (let row = 0; row < raw.rows; row++) {
      if (raw.styled[row].row !== row || raw.styled[row].runs.map(run => run.text).join('').trimEnd() !== raw.lines[row].trimEnd()) throw new Error('capture_styles_unavailable')
    }
    return raw
  }
  async capture(input: CaptureInput): Promise<{ captureId: string; digest: string; fixture: DeliveryAnyCaptureFixture; preview: string }> {
    const owned: CaptureInput = DeliveryCaptureInput.parse(input)
    const { preset } = this.current(owned)
    const adapter = preset === 'claude' ? createClaudeAdapter() : createCodexAdapter()
    const first = await this.inspect(owned, preset)
    if (!owned.diagnostic && !adapter.ready(deliveryScreen(first, 0, null)).ready) throw new Error('capture_not_empty_or_idle')
    await this.sleep(150)
    const second = await this.inspect(owned, preset)
    if (!owned.diagnostic && !adapter.ready(deliveryScreen(second, 0, null)).ready) throw new Error('capture_not_empty_or_idle')
    if (second.humanInputRevision !== first.humanInputRevision || second.promptRevision !== first.promptRevision || second.promptSeq !== first.promptSeq || second.seq < first.seq || second.rows !== first.rows || second.cols !== first.cols || second.altScreen !== first.altScreen || second.bracketedPaste !== first.bracketedPaste || !owned.diagnostic && (JSON.stringify(second.cursor) !== JSON.stringify(first.cursor) || JSON.stringify(second.styled) !== JSON.stringify(first.styled))) throw new Error('capture_unstable')
    const box = preset === 'claude' ? claudeLayoutReadiness(second).box : null
    const start = owned.diagnostic ? 0 : box?.top ?? second.cursor.y
    const end = owned.diagnostic ? second.rows - 1 : box?.bottom ?? second.cursor.y
    const kept = new Set<number>()
    for (let row = start; row <= Math.min(end + 1, second.rows - 1); row++) kept.add(row)
    // Keep only allowlisted readiness chrome; history and paths above the composer are blanked.
    if (preset === 'claude') {
      for (let row = start - 1; row >= 0; row--) {
        if (second.lines[row].trim() && safeLine(second.lines[row]) && /Claude Code v|^\s*✻/.test(second.lines[row])) {
          kept.add(row)
          break
        }
      }
    }
    const lines = second.lines.map((text, row) => kept.has(row) ? text : '')
    for (const row of kept) {
      if (!owned.diagnostic && !safeLine(lines[row])) throw new Error('capture_unrecognized_text')
      // The known completed-turn clock is identifying metadata, not readiness evidence.
      if (!owned.diagnostic && /^\s*✻/.test(lines[row])) lines[row] = lines[row].replace(/ \d{1,2}:\d{2} (?:AM|PM)\s*$/, '')
    }
    const styled = second.styled!.map(row => {
      if (owned.diagnostic) {
        const redacted = redactDiagnostic(row)
        lines[row.row] = redacted.runs.map(run => run.text).join('')
        return redacted
      }
      let remaining = lines[row.row].length
      const runs = kept.has(row.row) ? row.runs.flatMap(run => {
        const text = run.text.slice(0, remaining)
        remaining = Math.max(0, remaining - run.text.length)
        return text ? [{ ...run, text }] : []
      }) : []
      return { row: row.row, runs }
    })
    const sanitized = { ...second, lines, styled }
    if (!owned.diagnostic && !adapter.ready(deliveryScreen(sanitized, 0, null)).ready) throw new Error('capture_missing_safe_chrome')
    const omittedRegions: { start: number; end: number }[] = []
    for (let row = 0; row < second.rows; row++) {
      if (kept.has(row)) continue
      const last = omittedRegions.at(-1)
      if (last && last.end === row - 1) last.end = row
      else omittedRegions.push({ start: row, end: row })
    }
    const fixture = DeliveryAnyCaptureFixture.parse({ schemaVersion: 1, origin: 'real-user-capture', validation: owned.diagnostic ? 'diagnostic-only' : 'readiness-only', ...(owned.diagnostic ? { diagnostic: true } : {}), preset, version: owned.version, versionSource: 'user-reported', viewport: { cols: second.cols, rows: second.rows }, cursor: { x: second.cursor.x, y: second.cursor.y - start, relativeTo: 'composer' }, composer: { start, end }, modes: { bracketedPaste: second.bracketedPaste, altScreen: second.altScreen }, lines, styled, omittedRegions })
    const json = JSON.stringify(fixture, null, 2) + '\n'
    const digest = createHash('sha256').update(json).digest('hex')
    const captureId = randomUUID()
    for (const [id, entry] of this.pending) {
      if (entry.expires <= this.now()) this.pending.delete(id)
    }
    if (this.pending.size >= 16) throw new Error('capture_limit')
    this.pending.set(captureId, { input: owned, preset, json, digest, expires: this.now() + 300000 })
    const preview = lines.map((line, row) => kept.has(row) ? `${row}: ${line}` : '').filter(Boolean).join('\n')
    return { captureId, digest, fixture, preview: owned.diagnostic ? `DIAGNOSTIC ONLY (not readiness evidence)\n${preview}` : preview }
  }
  async save(captureId: string, confirmation: { confirmed: true; digest: string }): Promise<{ filename: string }> {
    const pending = this.pending.get(captureId)
    if (!pending || pending.expires <= this.now() || confirmation.confirmed !== true || confirmation.digest !== pending.digest) throw new Error('capture_confirmation_required')
    this.current(pending.input, pending.preset)
    // Consume once before asynchronous file operations; concurrent confirmations cannot save twice.
    this.pending.delete(captureId)
    let filename = `real-${pending.input.version}.json`
    try {
      const root = resolve(this.deps.fixturesRoot)
      await mkdir(root, { recursive: true })
      if ((await lstat(root)).isSymbolicLink()) throw new Error('capture_unsafe_directory')
      const directory = join(root, pending.preset)
      await mkdir(directory, { recursive: true })
      if ((await lstat(directory)).isSymbolicLink()) throw new Error('capture_unsafe_directory')
      let file
      if (pending.input.diagnostic) {
        // Exclusive create is the allocation: concurrent previews never overwrite one another.
        for (let n = 1; n <= 10000; n++) {
          filename = `diag-${pending.input.version}-${n}.json`
          try { file = await open(join(directory, filename), 'wx'); break }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
        }
        if (!file) throw new Error('capture_limit')
      } else file = await open(join(directory, filename), 'wx')
      try {
        await file.writeFile(pending.json, 'utf8')
      } finally {
        await file.close()
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'capture_unsafe_directory') throw error
      throw new Error('capture_save_failed')
    }
    return { filename }
  }
}
