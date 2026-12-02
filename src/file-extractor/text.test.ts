import { expect, it } from 'vitest'
import { FileExtractSlice, FILE_EXTRACT_SLICE_CHARS } from '../../packages/protocol/file'
import { textFragments, txt } from './text'

function units(bytes: Uint8Array) {
  const lines: string[] = []
  let line = ''
  for (const part of txt(bytes)) {
    line += part.text
    if (part.end) { lines.push(line); line = '' }
  }
  return lines
}

it('extracts office TXT encodings and preserves logical line numbers', () => {
  const text = 'Ação\r\n\rsegunda\n'
  expect(units(Buffer.from(text))).toEqual(['Ação', '', 'segunda'])
  expect(units(Buffer.from('\ufeff' + text, 'utf16le'))).toEqual(['Ação', '', 'segunda'])
  expect(units(Buffer.from('\ufeff' + text, 'utf16le').swap16())).toEqual(['Ação', '', 'segunda'])
  expect(units(Buffer.from(text, 'latin1'))).toEqual(['Ação', '', 'segunda'])
  expect(units(Buffer.alloc(0))).toEqual([])
  expect(() => units(Buffer.from('texto\0outro'))).toThrow('file_invalid_document')
})

it('bounds the guest slice data and preserves surrogate pairs across fragments', () => {
  const text = 'a'.repeat(FILE_EXTRACT_SLICE_CHARS / 2 - 1) + '😀'
  const parts = [...textFragments(text)]
  expect(parts.map(part => part.text)).toEqual([text.slice(0, -2), '😀'])
  expect(FileExtractSlice.safeParse({ done: false, fragments: parts }).success).toBe(true)
  expect(FileExtractSlice.safeParse({ done: false, fragments: [...parts, ...parts] }).success).toBe(false)
  expect(FileExtractSlice.safeParse({ done: false, fragments: [{ text: '', end: true, path: 'hidden' }] }).success).toBe(false)
})

it('refuses PDF bytes and binary controls disguised as an edited TXT', () => {
  for (const content of ['%PDF-1.7\n', 'um\u0002dois']) {
    expect(() => [...txt(Buffer.from(content), true)]).toThrow('file_invalid_document')
  }
  expect([...txt(Buffer.from('Ação\t\r\n'), true)].map(part => part.text).join('')).toBe('Ação\t')
})
