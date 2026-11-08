import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StudioPreviewDraftResult } from '../../../packages/protocol/components'
import { DraftSession, LIVE_DEBOUNCE, NO_DRAFT, afterSave, dirtyHash, draftHash, draftOf, draftTexts } from './draft'

const ID = '00000000-0000-4000-8000-00000000000'
// A fake main: each call answers at once (ok, a new instance; or invalid for a broken component.json) and is recorded.
function harness() {
  const calls: { kind: 'draft' | 'clear' | 'resume'; instance: string; files?: Record<string, string> }[] = []
  let next = 1
  const answer = (files?: Record<string, string>): Promise<StudioPreviewDraftResult> => {
    if (files?.['component.json'] === '{bad') return Promise.resolve({ ok: false, code: 'component_manifest_invalid', issues: [{ path: [], message: 'JSON inválido' }] })
    const instance = `${ID}${next++ % 10}`
    return Promise.resolve({ ok: true, instance, src: `src-${instance}`, draft: !!files })
  }
  const events = { applied: vi.fn(), blocked: vi.fn(), failed: vi.fn() }
  let dirty: { name: string; text: string }[] = []
  const session = new DraftSession({
    draft: (instance, files) => { calls.push({ kind: 'draft', instance, files }); return answer(files) },
    clear: instance => { calls.push({ kind: 'clear', instance }); return answer() },
    resume: instance => { calls.push({ kind: 'resume', instance }); return answer({ resumed: '' }) }
  }, events, () => dirty)
  return { calls, events, session, type: (files: { name: string; text: string }[]) => { dirty = files } }
}
const settle = () => vi.advanceTimersByTimeAsync(0)
// The same fake main, but each call waits until the test resolves it (by its index).
function controlled() {
  const calls: { kind: 'draft' | 'clear' | 'resume'; instance: string; files?: Record<string, string> }[] = []
  const pending: (() => void)[] = []
  let dirty: { name: string; text: string }[] = []
  const wait = (files?: Record<string, string>) => new Promise<StudioPreviewDraftResult>(resolve => {
    const at = calls.length - 1
    pending[at] = () => resolve(files?.['component.json']?.startsWith('{bad')
      ? { ok: false, code: 'component_manifest_invalid', issues: [{ path: [], message: 'JSON inválido' }] }
      : { ok: true, instance: `${ID}${(at + 1) % 10}`, src: 'src', draft: !!files })
  })
  const session = new DraftSession({
    draft: (instance, files) => { calls.push({ kind: 'draft', instance, files }); return wait(files) },
    clear: instance => { calls.push({ kind: 'clear', instance }); return wait() },
    resume: instance => { calls.push({ kind: 'resume', instance }); return wait({}) }
  }, { applied: vi.fn(), blocked: vi.fn(), failed: vi.fn() }, () => dirty)
  return { calls, session, type: (files: { name: string; text: string }[]) => { dirty = files }, held: { resolve: (at: number) => pending[at]() } }
}

describe('studio draft session (B2)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  it('Ao vivo sends 500 ms after the last change, and only when the dirty buffers changed', async () => {
    const { calls, session, type } = harness()
    session.reserved(`${ID}0`, false)
    type([{ name: 'app.js', text: 'A' }]); session.edited(true)
    await vi.advanceTimersByTimeAsync(LIVE_DEBOUNCE - 1)
    expect(calls).toEqual([])
    type([{ name: 'app.js', text: 'AB' }]); session.edited(true)
    await vi.advanceTimersByTimeAsync(LIVE_DEBOUNCE)
    expect(calls).toEqual([{ kind: 'draft', instance: `${ID}0`, files: { 'app.js': 'AB' } }])
    session.edited(true)
    await vi.advanceTimersByTimeAsync(LIVE_DEBOUNCE)
    expect(calls).toHaveLength(1)
  })
  it('type, Descartar, 500 ms: the discarded buffers are not sent again', async () => {
    const { calls, events, session, type } = harness()
    session.reserved(`${ID}0`, false)
    type([{ name: 'app.js', text: 'A' }]); session.push(); await settle()
    type([{ name: 'app.js', text: 'AB' }]); session.edited(true)
    session.discard()
    await vi.advanceTimersByTimeAsync(LIVE_DEBOUNCE * 2)
    expect(calls.map(call => call.kind)).toEqual(['draft', 'clear'])
    expect(events.applied).toHaveBeenLastCalledWith(expect.anything(), [])
    // The next edit goes live again.
    type([{ name: 'app.js', text: 'ABC' }]); session.edited(true)
    await vi.advanceTimersByTimeAsync(LIVE_DEBOUNCE)
    expect(calls.at(-1)).toMatchObject({ kind: 'draft', files: { 'app.js': 'ABC' } })
  })
  it('Descartar while a call is in flight: the clear goes after it, nothing typed before is sent', async () => {
    const { calls, session, type } = harness()
    session.reserved(`${ID}0`, false)
    type([{ name: 'app.js', text: 'A' }]); session.push()
    type([{ name: 'app.js', text: 'AB' }]); session.edited(true)
    session.discard()
    await vi.advanceTimersByTimeAsync(LIVE_DEBOUNCE * 2)
    expect(calls.map(call => call.kind)).toEqual(['draft', 'clear'])
  })
  it('invalid manifest, Ver última prévia válida, 500 ms: the invalid one is not sent again', async () => {
    const { calls, events, session, type } = harness()
    session.reserved(`${ID}0`, false)
    type([{ name: 'app.js', text: 'A' }]); session.push(); await settle()
    type([{ name: 'app.js', text: 'A' }, { name: 'component.json', text: '{bad' }]); session.push(); await settle()
    expect(events.blocked).toHaveBeenCalledTimes(1)
    type([{ name: 'app.js', text: 'A' }, { name: 'component.json', text: '{bad' }, { name: 'x.css', text: 'p{}' }]); session.edited(true)
    session.resume(); await settle()
    await vi.advanceTimersByTimeAsync(LIVE_DEBOUNCE * 2)
    expect(calls.map(call => call.kind)).toEqual(['draft', 'draft', 'resume'])
    expect(events.applied).toHaveBeenLastCalledWith(expect.anything(), ['app.js'])
    expect(events.blocked).toHaveBeenCalledTimes(1)
  })
  it('blocked, a draft in flight, resume queued, then Ctrl+Shift+Enter: the push wins (draft B, no resume)', async () => {
    const { calls, session, type, held } = controlled()
    session.reserved(`${ID}0`, false)
    type([{ name: 'app.js', text: 'A' }]); session.push(); held.resolve(0)
    await settle()
    type([{ name: 'component.json', text: '{bad' }]); session.push(); held.resolve(1)
    await settle()
    type([{ name: 'component.json', text: '{bad2' }]); session.push()
    session.resume()
    type([{ name: 'app.js', text: 'B' }]); session.push()
    held.resolve(2)
    await settle()
    expect(calls.map(call => call.kind)).toEqual(['draft', 'draft', 'draft', 'draft'])
    expect(calls[3].files).toEqual({ 'app.js': 'B' })
  })
  it('a save confirmed while a resume is queued: the saved file does not come back from the last valid snapshot', async () => {
    const { calls, session, type, held } = controlled()
    session.reserved(`${ID}0`, false)
    type([{ name: 'app.js', text: 'A' }, { name: 'x.css', text: 'p{}' }]); session.push(); held.resolve(0)
    await settle()
    const mark = session.mark()
    type([{ name: 'component.json', text: '{bad' }]); session.push()
    session.resume()
    session.saved('app.js', mark)
    held.resolve(1)
    await settle()
    expect(calls.map(call => call.kind)).toEqual(['draft', 'draft', 'draft'])
    expect(calls[2].files).toEqual({ 'x.css': 'p{}' })
  })
  it('a save confirmed late keeps an edit sent after the save began', async () => {
    const { calls, session, type } = harness()
    session.reserved(`${ID}0`, false)
    type([{ name: 'app.js', text: 'A' }]); session.push(); await settle()
    const mark = session.mark()
    type([{ name: 'app.js', text: 'AB' }]); session.push(); await settle()
    session.saved('app.js', mark); await settle()
    expect(calls).toHaveLength(2)
    // Saved with nothing newer: the draft empties and clears.
    session.saved('app.js', session.mark()); await settle()
    expect(calls.at(-1)?.kind).toBe('clear')
  })
})

describe('studio draft (B2)', () => {
  it('hashes a set of files whatever the order, and tells sets apart', () => {
    expect(draftHash({ 'a.js': '1', 'b.css': '2' })).toBe(draftHash({ 'b.css': '2', 'a.js': '1' }))
    expect(draftHash({ 'a.js': '1' })).not.toBe(draftHash({ 'a.js': '2' }))
    expect(draftHash({ 'a.js': '1' })).not.toBe(draftHash({ 'a.j': 's1' }))
    expect(draftHash({})).toBe(draftHash({}))
    expect(draftHash({ 'a.js': '' })).not.toBe(draftHash({}))
  })
  it('takes only text buffers; binaries are named for the warning', () => {
    const { files, binary } = draftOf([{ name: 'index.html', text: '<p>' }, { name: 'logo.png', text: 'x' }], 3)
    expect(files).toEqual({ 'index.html': { text: '<p>', seq: 3 } })
    expect(binary).toEqual(['logo.png'])
    expect(dirtyHash([{ name: 'logo.png', text: 'x' }])).toBe(draftHash({}))
    expect(draftTexts(files)).toEqual({ 'index.html': '<p>' })
  })
  it('a confirmed save drops only the revision it covers (type, save, type)', () => {
    // Sent at seq 1, the save began at seq 1: the disk has it (or newer), the entry goes.
    const first = { 'app.js': { text: 'A', seq: 1 }, 'index.html': { text: 'H', seq: 1 } }
    expect(afterSave(first, 'app.js', 1)).toEqual({ 'index.html': { text: 'H', seq: 1 } })
    // Typed and sent again (seq 2) after the save began at seq 1: the late answer keeps the newer edit.
    const later = { 'app.js': { text: 'B', seq: 2 } }
    expect(afterSave(later, 'app.js', 1)).toBe(later)
    // Another file's save, or a file not in the draft, changes nothing.
    expect(afterSave(later, 'other.js', 5)).toBe(later)
    expect(afterSave(NO_DRAFT, 'app.js', 5)).toBe(NO_DRAFT)
  })
})
