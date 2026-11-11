// stcore ask <alvo> --raw (plano-migracao R.3): the escapes the CLI passes literally, decoded here, in the main.
// \n is the Enter a TUI reads (\r); \r, \t, \e (ESC), \xHH, \\; any other backslash is an error. Input up to 8 KiB,
// decoded up to 4 KiB, never a NUL.
export const RAW_INPUT_MAX = 8192
export const RAW_DECODED_MAX = 4096
export function decodeRawKeys(input: string): string {
  if (!input) throw new Error('raw_empty: nothing to send')
  if (Buffer.byteLength(input) > RAW_INPUT_MAX) throw new Error(`raw_too_long: input exceeds ${RAW_INPUT_MAX} bytes`)
  let out = ''
  for (let i = 0; i < input.length; i++) {
    const c = input[i]
    if (c !== '\\') { out += c; continue }
    const next = input[++i]
    if (next === 'n' || next === 'r') out += '\r'
    else if (next === 't') out += '\t'
    else if (next === 'e') out += '\x1b'
    else if (next === '\\') out += '\\'
    else if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(input.slice(i + 1, i + 3))) { out += String.fromCharCode(parseInt(input.slice(i + 1, i + 3), 16)); i += 2 }
    else throw new Error(`raw_bad_escape: unsupported escape at ${i - 1} (use \\n \\r \\t \\e \\xHH \\\\)`)
  }
  if (out.includes('\0')) throw new Error('raw_nul: NUL refused')
  if (Buffer.byteLength(out) > RAW_DECODED_MAX) throw new Error(`raw_too_long: decoded keys exceed ${RAW_DECODED_MAX} bytes`)
  return out
}
