// A TXT's bytes as lines (plano-arquivos: TXT só leitura com números de linha). The encoding is guessed the way an
// office file usually comes: a BOM says it; otherwise UTF-8 if it decodes cleanly, else Windows-1252 (the Notepad
// "ANSI" of a Portuguese Windows).

export type Decoded = { lines: string[]; encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252' }

export function decodeText(bytes: Uint8Array): Decoded {
  let encoding: Decoded['encoding'], text: string
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) { encoding = 'utf-8'; text = new TextDecoder('utf-8').decode(bytes.subarray(3)) }
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) { encoding = 'utf-16le'; text = new TextDecoder('utf-16le').decode(bytes.subarray(2)) }
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) { encoding = 'utf-16be'; text = new TextDecoder('utf-16be').decode(bytes.subarray(2)) }
  else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); encoding = 'utf-8' }
    catch { text = new TextDecoder('windows-1252').decode(bytes); encoding = 'windows-1252' }
  }
  return { lines: splitLines(text), encoding }
}
// CRLF, LF and lone CR all end a line; a final line break does not add an empty last line (as editors number it).
export function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\n|\r/)
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}
