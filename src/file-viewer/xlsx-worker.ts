// XLSX in the File card (F6): SheetJS reads the workbook in this worker of the isolated page, so a large sheet never
// freezes the page, and the page can stop it when it takes too long. The bytes arrive already checked by the
// extractor's ZIP reader (sizes, members, encryption, every member inflated within the limits); the answer is the
// grid's model (xlsx-model.ts), never SheetJS's objects. The first read stops at the model's caps; `rest` asks for
// the sheets it cut, read whole and sent in blocks of rows.
import { buildBook, FULL_CELL_CAP, READ_OPTIONS, readWorkbook } from './xlsx-model'
import type { GridBook, GridSheet } from './xlsx-cells'

export type WorkerRequest = { data: ArrayBuffer; rest?: number[] }
export type WorkerAnswer =
  | { type: 'book'; book: GridBook }
  | { type: 'rows'; rows: GridSheet['data'] }
  | { type: 'sheet'; index: number; sheet: GridSheet }
  | { type: 'done' }
  | { type: 'error'; error: 'invalid_document' | 'password_required' }

// Cells per message at most, so the page never stops for long to receive one.
const BLOCK = 200_000
const post = (answer: WorkerAnswer) => (self as unknown as Worker).postMessage(answer)
self.onmessage = ({ data: { data, rest } }: MessageEvent<WorkerRequest>) => {
  try {
    if (!rest) return post({ type: 'book', book: buildBook(readWorkbook(new Uint8Array(data), READ_OPTIONS)) })
    const book = buildBook(readWorkbook(new Uint8Array(data), { ...READ_OPTIONS, sheetRows: 0 }), FULL_CELL_CAP, 0)
    for (const index of rest) {
      const sheet = book.sheets[index]
      const rows = Math.max(1, Math.floor(BLOCK / sheet.columns))
      for (let row = 0; row < sheet.data.length; row += rows) post({ type: 'rows', rows: sheet.data.slice(row, row + rows) })
      post({ type: 'sheet', index, sheet: { ...sheet, data: [] } })
    }
    post({ type: 'done' })
  } catch (error) { post({ type: 'error', error: /password|encrypt/i.test(error instanceof Error ? error.message : '') ? 'password_required' : 'invalid_document' }) }
}
