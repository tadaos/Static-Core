import type { StudioPreviewDraftIssue, StudioPreviewDraftResult } from '../../../packages/protocol/components'
import { isBinary, studioErrorCode } from './files'

// B2 (acabamentos, decision 8): the studio's side of the draft in the preview. The draft is the set of dirty text
// buffers the studio wants main to serve over the disk; each entry carries the sequence number it was taken at, so a
// save's confirmation drops only what the saved revision covers (an edit sent after the save began survives a late
// answer). Main holds the overlay itself (B1); these are the renderer's pure rules.
export type DraftEntry = { readonly text: string; readonly seq: number }
export type DraftFiles = Readonly<Record<string, DraftEntry>>
export const NO_DRAFT: DraftFiles = {}
export const LIVE_KEY = 'stcore.studio.live'
export const LIVE_DEBOUNCE = 500

// cyrb53 over the files in name order (name, NUL, text, NUL): equal sets hash equal, whatever the order they came in.
export function draftHash(files: Readonly<Record<string, string>>): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  const feed = (text: string) => {
    for (let at = 0; at < text.length; at++) {
      const code = text.charCodeAt(at)
      h1 = Math.imul(h1 ^ code, 2654435761); h2 = Math.imul(h2 ^ code, 1597334677)
    }
    h1 = Math.imul(h1 ^ 0, 2654435761); h2 = Math.imul(h2 ^ 0, 1597334677)
  }
  const names = Object.keys(files).sort()
  for (const name of names) { feed(name); feed(files[name]) }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `${names.length}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`
}
export const draftTexts = (files: DraftFiles): Record<string, string> => Object.fromEntries(Object.entries(files).map(([name, entry]) => [name, entry.text]))

// The dirty buffers as a draft taken at seq: text only (a binary never goes to the overlay: main serves the disk's,
// and the studio warns), by flat name.
export function draftOf(dirty: readonly { name: string; text: string }[], seq: number): { files: DraftFiles; binary: string[] } {
  const files: Record<string, DraftEntry> = {}, binary: string[] = []
  for (const tab of dirty) {
    if (isBinary(tab.name)) binary.push(tab.name)
    else files[tab.name] = { text: tab.text, seq }
  }
  return { files, binary }
}
export const dirtyHash = (dirty: readonly { name: string; text: string }[]) => draftHash(draftTexts(draftOf(dirty, 0).files))

// A save of name confirmed; mark: the sequence number when that save began. The entry goes only when it was taken
// before the save began (the disk now has that revision or a newer one); one taken after is a newer edit and stays.
export function afterSave(files: DraftFiles, name: string, mark: number): DraftFiles {
  const entry = files[name]
  if (!entry || entry.seq > mark) return files
  const { [name]: _gone, ...rest } = files
  return rest
}

const EMPTY = draftHash({})
const SKIPPED = new Set(['component_draft_superseded', 'component_document_changed'])
type Dirty = () => readonly { name: string; text: string }[]
export type DraftApi = {
  draft(instance: string, files: Record<string, string>): Promise<StudioPreviewDraftResult>
  clear(instance: string): Promise<StudioPreviewDraftResult>
  resume(instance: string): Promise<StudioPreviewDraftResult>
}
export type DraftEvents = {
  // Main applied it: the new instance to load; held: the names main serves from the draft now (none: the disk).
  applied(reserved: { instance: string; src: string }, held: string[]): void
  // The draft's component.json is invalid: nothing runs until a valid draft, Descartar or Ver última prévia válida.
  blocked(issues: StudioPreviewDraftIssue[]): void
  // Refused for another reason (superseded and document_changed are silent: the next call sends it again).
  failed(error: unknown): void
}
export type DraftTimers = { set(run: () => void, ms: number): unknown; clear(timer: unknown): void }
const TIMERS: DraftTimers = { set: (run, ms) => setTimeout(run, ms), clear: timer => clearTimeout(timer as ReturnType<typeof setTimeout>) }

// The studio's draft session for one (project, component) preview session in main. One call at a time (main's queue and
// rate are the quota; this keeps the instance named current); sent only when the desired draft's hash differs from the
// last one sent, unless forced (Ctrl+Shift+Enter, Descartar, Ver última prévia válida). An empty draft clears the
// overlay (the disk again). Ao vivo's timer is cancelled by every explicit action and, when it fires, sends only if
// the dirty buffers still differ from what the last draft was taken from (so a Descartar or a resume is never undone
// by a typing that came before it).
export class DraftSession {
  // The session's instance the calls name (the reservation's, then each draft's), kept while the preview is blocked.
  instance: string | null = null
  private desired: DraftFiles = NO_DRAFT
  // The last snapshot main accepted as valid (Ver última prévia válida); the hash last sent.
  private valid: DraftFiles = NO_DRAFT
  private sent = EMPTY
  // The dirty buffers' hash the desired draft was last decided from.
  private taken: string
  private seq = 0
  private busy = false; private again = false; private force = false; private resuming = false
  private gen = 0
  private timer: unknown
  private timerGen = 0
  constructor(private readonly api: DraftApi, private readonly events: DraftEvents, private readonly dirty: Dirty, private readonly timers: DraftTimers = TIMERS) {
    this.taken = dirtyHash(dirty())
  }
  // Another session in main (project, component), without a draft: answers for the previous one are ignored.
  reset() {
    this.cancelLive()
    this.gen++
    this.instance = null; this.desired = NO_DRAFT; this.valid = NO_DRAFT; this.sent = EMPTY; this.taken = dirtyHash(this.dirty())
    this.busy = false; this.again = false; this.force = false; this.resuming = false
  }
  dispose() { this.cancelLive(); this.gen++ }
  // A reservation began: its instance is the one to name; resend: a draft is held (main ended outside the studio
  // would lose it while the band still says draft), and a draft refused meanwhile goes now either way.
  reserved(instance: string, resend: boolean) { this.instance = instance; this.send(resend) }
  // The dirty buffers or Ao vivo changed: 500 ms after the last change, only when they differ from the last take.
  edited(live: boolean) {
    this.cancelLive()
    if (!live || dirtyHash(this.dirty()) === this.taken) return
    const mine = this.timerGen
    this.timer = this.timers.set(() => {
      this.timer = undefined
      if (mine !== this.timerGen || dirtyHash(this.dirty()) === this.taken) return
      this.take(); this.send()
    }, LIVE_DEBOUNCE)
  }
  // Ctrl+Shift+Enter: the dirty buffers now, always sent.
  push() { this.cancelLive(); this.take(); this.send(true) }
  // Descartar rascunho: the overlay goes, the preview reloads from the disk.
  discard() { this.cancelLive(); this.desired = NO_DRAFT; this.taken = dirtyHash(this.dirty()); this.resuming = false; this.send(true) }
  // Ver última prévia válida: main's last valid snapshot again.
  resume() { this.cancelLive(); this.desired = this.valid; this.taken = dirtyHash(this.dirty()); this.resuming = true; this.send(true) }
  // Taken when a save begins; saved: that save was confirmed, its revision leaves the draft (a later edit stays).
  mark() { return this.seq }
  // A resume still waiting would restore main's last valid snapshot with this file's stale revision: it becomes a draft
  // of that snapshot without it (valid already, so not blocked; empty: clear).
  saved(name: string, mark: number) {
    const resuming = this.resuming
    this.resuming = false
    this.desired = afterSave(this.desired, name, mark)
    this.send(resuming)
  }
  private cancelLive() {
    this.timerGen++
    if (this.timer !== undefined) this.timers.clear(this.timer)
    this.timer = undefined
  }
  // The latest explicit intent wins: a take (Ctrl+Shift+Enter, Ao vivo) replaces a resume still waiting.
  private take() {
    this.resuming = false
    this.seq++
    this.desired = draftOf(this.dirty(), this.seq).files
    this.taken = dirtyHash(this.dirty())
  }
  private send(force = false) {
    if (this.busy) { this.again = true; this.force ||= force; return }
    const instance = this.instance
    if (!instance) return
    const resume = this.resuming
    const sending = resume ? this.valid : this.desired
    const texts = draftTexts(sending), hash = draftHash(texts)
    if (!force && !resume && hash === this.sent) return
    this.busy = true; this.sent = hash; this.resuming = false
    const gen = this.gen
    const call = resume ? this.api.resume(instance) : Object.keys(texts).length ? this.api.draft(instance, texts) : this.api.clear(instance)
    call.then(result => {
      if (gen !== this.gen) return
      if (result.ok) {
        this.instance = result.instance
        if (!resume) this.valid = sending
        this.events.applied({ instance: result.instance, src: result.src }, result.draft ? Object.keys(this.valid) : [])
      } else this.events.blocked(result.issues)
    }, error => {
      if (gen !== this.gen) return
      // Not applied: the next call sends it again (a newer reservation sends it at once).
      this.sent = ''
      if (!SKIPPED.has(studioErrorCode(error) ?? '')) this.events.failed(error)
    }).finally(() => {
      if (gen !== this.gen) return
      this.busy = false
      if (this.again) { const again = this.force; this.again = false; this.force = false; this.send(again) }
    })
  }
}
