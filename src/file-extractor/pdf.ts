import { getDocument, GlobalWorkerOptions, InvalidPDFException, PasswordException } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { FILE_EXTRACT_SLICE_CHARS } from '../../packages/protocol/file'
import { textFragments } from './text'

GlobalWorkerOptions.workerSrc = workerUrl

export async function* pdf(bytes: Uint8Array) {
  if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes('%PDF-')) throw new Error('file_invalid_document')
  const assets = new URL('pdfjs/', location.href).href
  const doc = await getDocument({
    data: bytes, cMapUrl: assets + 'cmaps/', cMapPacked: true, standardFontDataUrl: assets + 'standard_fonts/',
    enableXfa: false, useSystemFonts: false, useWasm: false, stopAtErrors: true
  }).promise.catch(error => {
    if (error instanceof PasswordException) throw new Error('file_password_required')
    if (error instanceof InvalidPDFException) throw new Error('file_invalid_document')
    throw error
  })
  for (let number = 1; number <= doc.numPages; number++) {
    const page = await doc.getPage(number)
    const reader = page.streamTextContent().getReader()
    let text = ''
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        for (const item of chunk.value.items) {
          if (!('str' in item)) continue
          text += item.str + (item.hasEOL ? '\n' : '')
          if (text.length >= FILE_EXTRACT_SLICE_CHARS / 2) {
            yield* textFragments(text)
            text = ''
          }
        }
      }
      yield* textFragments(text)
      yield { text: '', end: true }
    } finally {
      reader.releaseLock()
      page.cleanup()
    }
  }
}
