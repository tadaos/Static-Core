import { FILE_EXTRACT_TEXT_BYTES, FileExtractionError, type FileRef, type XlsxReadQuery } from '../../../packages/protocol/file'
import type { ExtractedText, ExtractionRevision, FileExtractor } from './extractor'
import { fileKey } from './records'

const DEADLINE_MS = 60_000
const MAX_JOBS = 8
const MAX_CACHE = 8
type Job = {
  revision: ExtractionRevision
  interested: Map<string, () => boolean>
  abort: AbortController
  deadline: number
  current: () => boolean
  query?: XlsxReadQuery
}
type Outcome = { document: ExtractedText } | { error: FileExtractionError }
type CacheEntry = { revision: ExtractionRevision; outcome: Outcome; size: number; expires: number }

const revisionKey = (revision: ExtractionRevision) => fileKey(revision) + ':' + revision.generation + ':' + revision.hash

export class FileJobs {
  private jobs = new Map<string, Job>()
  private cache = new Map<string, CacheEntry>()
  private active = false
  private scheduled = false
  private closed = false

  constructor(private extractor: Pick<FileExtractor, 'extract'>) {}

  read(revision: ExtractionRevision, actor: string, wanted: () => boolean, current: () => boolean, query?: XlsxReadQuery): Outcome | 'processing' | 'full' {
    if (this.closed) return { error: 'file_extraction_failed' }
    const key = revisionKey(revision) + (query ? ':' + JSON.stringify([query.sheet, query.range, query.row, query.column, query.limit]) : '')
    const cached = this.cache.get(key)
    if (cached) {
      this.cache.delete(key)
      if (cached.expires > performance.now()) {
        this.cache.set(key, cached)
        return cached.outcome
      }
    }
    const waiting = this.jobs.get(key)
    if (waiting && !waiting.abort.signal.aborted) {
      waiting.interested.set(actor, wanted)
      return 'processing'
    }
    if (this.jobs.size >= MAX_JOBS) return 'full'
    this.jobs.set(key, {
      revision, current, query, interested: new Map([[actor, wanted]]),
      abort: new AbortController(), deadline: performance.now() + DEADLINE_MS
    })
    this.schedule()
    return 'processing'
  }

  revoke(ref: FileRef): void {
    const card = fileKey(ref)
    for (const [key, job] of this.jobs) {
      if (fileKey(job.revision) !== card) continue
      this.jobs.delete(key)
      job.abort.abort()
    }
    for (const [key, entry] of this.cache) if (fileKey(entry.revision) === card) this.cache.delete(key)
  }

  close(): void {
    this.closed = true
    for (const job of this.jobs.values()) job.abort.abort()
    this.jobs.clear()
    this.cache.clear()
  }

  private schedule(): void {
    if (this.closed || this.active || this.scheduled || !this.jobs.size) return
    this.scheduled = true
    // Let the pipe finish the processing response before opening a renderer.
    setImmediate(() => {
      this.scheduled = false
      void this.run()
    })
  }

  private wanted(job: Job): boolean {
    for (const [actor, check] of job.interested) if (!check()) job.interested.delete(actor)
    return !job.abort.signal.aborted && job.interested.size > 0 && job.current()
  }

  private async run(): Promise<void> {
    const first = this.jobs.entries().next()
    if (this.closed || first.done) return
    const [key, job] = first.value
    this.active = true
    let watch: NodeJS.Timeout | undefined
    try {
      if (!this.wanted(job)) return
      const timeLeft = Math.ceil(job.deadline - performance.now())
      if (timeLeft <= 0) {
        this.remember(key, job.revision, { error: 'file_extraction_timeout' })
        return
      }
      watch = setInterval(() => {
        if (!this.wanted(job)) job.abort.abort()
        for (const [otherKey, other] of this.jobs) {
          if (other === job) continue
          if (!this.wanted(other)) this.jobs.delete(otherKey)
          else if (performance.now() >= other.deadline) {
            this.jobs.delete(otherKey)
            this.remember(otherKey, other.revision, { error: 'file_extraction_timeout' })
          }
        }
      }, 250)
      const signal = AbortSignal.any([job.abort.signal, AbortSignal.timeout(timeLeft)])
      let outcome: Outcome
      try {
        const document = await this.extractor.extract(job.revision, signal, job.current, job.query)
        outcome = { document }
      } catch (error) {
        const code = FileExtractionError.safeParse(error instanceof Error ? error.message : undefined)
        outcome = { error: code.success ? code.data : 'file_extraction_failed' }
      }
      if (this.jobs.get(key) === job && this.wanted(job)) this.remember(key, job.revision, outcome)
    } finally {
      clearInterval(watch)
      if (this.jobs.get(key) === job) this.jobs.delete(key)
      this.active = false
      this.schedule()
    }
  }

  private remember(key: string, revision: ExtractionRevision, outcome: Outcome): void {
    // Account for UTF-16 storage and small strings/array slots, including blank lines.
    const size = 'document' in outcome ? outcome.document.bytes * 2 + outcome.document.units.length * 40 +
      (outcome.document.anchors?.reduce((sum, anchor) => sum + anchor.length * 2 + 40, 0) ?? 0) +
      (outcome.document.sheets?.reduce((sum, sheet) => sum + 256 + sheet.cells.size * 256, 0) ?? 0) : 0
    const transient = 'error' in outcome && (outcome.error === 'file_extraction_timeout' || outcome.error === 'file_extraction_failed')
    this.cache.set(key, { revision, outcome, size, expires: transient ? performance.now() + 5000 : Infinity })
    let sizeTotal = [...this.cache.values()].reduce((sum, entry) => sum + entry.size, 0)
    for (const [oldKey, entry] of this.cache) {
      if (oldKey === key && this.cache.size === 1) break
      if (this.cache.size <= MAX_CACHE && sizeTotal <= 3 * FILE_EXTRACT_TEXT_BYTES) break
      this.cache.delete(oldKey)
      sizeTotal -= entry.size
    }
  }
}
