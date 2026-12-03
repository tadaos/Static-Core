// XLSX in the File card (F6): SheetJS reads the workbook in this worker of the isolated page, so a large sheet never
// freezes the page, and the page can stop it when it takes too long. The bytes arrive already checked by the
// extractor's ZIP reader (sizes, members, encryption, every member inflated within the limits); the answer is the
// grid's model (xlsx-model.ts), never SheetJS's objects.
import { read } from 'xlsx'
import { buildBook, READ_OPTIONS } from './xlsx-model'
import type { GridBook } from './xlsx-cells'

export type WorkerAnswer = { ok: true; book: GridBook } | { ok: false; error: 'invalid_document' | 'password_required' }

self.onmessage = (event: MessageEvent<ArrayBuffer>) => {
  let answer: WorkerAnswer
  try { answer = { ok: true, book: buildBook(read(new Uint8Array(event.data), READ_OPTIONS)) } }
  catch (error) { answer = { ok: false, error: /password|encrypt/i.test(error instanceof Error ? error.message : '') ? 'password_required' : 'invalid_document' } }
  ;(self as unknown as Worker).postMessage(answer)
}
