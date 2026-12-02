import { FILE_EXTRACT_SLICE_CHARS } from '../../packages/protocol/file'

const fragmentChars = FILE_EXTRACT_SLICE_CHARS / 2

export function* textFragments(text: string, start = 0, end = text.length) {
  while (start < end) {
    let next = Math.min(start + fragmentChars, end)
    const last = text.charCodeAt(next - 1)
    if (next < end && last >= 0xd800 && last <= 0xdbff) next--
    yield { text: text.slice(start, next), end: false }
    start = next
  }
}

function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { return new TextDecoder('windows-1252').decode(bytes) }
}

export function* txt(bytes: Uint8Array, proposal = false) {
  const text = decode(bytes)
  if (text.includes('\0')) throw new Error('file_invalid_document')
  if (proposal && (text.startsWith('%PDF-') || /[\u0001-\u0008\u000b\u000e-\u001f]/.test(text)))
    throw new Error('file_invalid_document')
  const breaks = /\r\n|\r|\n/g
  let start = 0
  for (const match of text.matchAll(breaks)) {
    yield* textFragments(text, start, match.index)
    yield { text: '', end: true }
    start = match.index + match[0].length
  }
  if (start < text.length) {
    yield* textFragments(text, start)
    yield { text: '', end: true }
  }
}
