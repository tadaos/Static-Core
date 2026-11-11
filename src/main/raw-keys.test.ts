import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { decodeRawKeys } from './raw-keys'
import { Terminals } from './terminals'

describe('stcore ask --raw decoding (plano-migracao R.3)', () => {
  it('decodes \\n to the Enter a TUI reads, \\r, \\t, \\e, \\xHH and \\\\', () => {
    expect(decodeRawKeys('/clear\\n')).toBe('/clear\r')
    expect(decodeRawKeys('/new\\n\\n')).toBe('/new\r\r')
    expect(decodeRawKeys('a\\rb\\tc\\ed\\x03\\\\')).toBe('a\rb\tc\x1bd\x03\\')
    expect(decodeRawKeys('\\x1B[A')).toBe('\x1b[A')
    expect(decodeRawKeys('plain')).toBe('plain')
  })
  it('refuses any other backslash, a short \\x, NUL, empty and oversized input', () => {
    for (const bad of ['\\q', '\\', 'a\\', '\\x', '\\x3', '\\xZZ', '\\0', '\\u0041']) expect(() => decodeRawKeys(bad)).toThrow('raw_bad_escape')
    expect(() => decodeRawKeys('\\x00')).toThrow('raw_nul')
    expect(() => decodeRawKeys('a\0b')).toThrow('raw_nul')
    expect(() => decodeRawKeys('')).toThrow('raw_empty')
    expect(() => decodeRawKeys('a'.repeat(8193))).toThrow('raw_too_long')
    expect(() => decodeRawKeys('a'.repeat(4097))).toThrow('raw_too_long')
    // 8 KiB of input decoding to 2 KiB is fine.
    expect(decodeRawKeys('\\x41'.repeat(2048))).toBe('A'.repeat(2048))
  })
})

describe('raw keys reach a real shell', () => {
  it('\\x03 interrupts a running command and the shell takes the next line', async () => {
    const terminals = new Terminals(() => {})
    const { id } = terminals.launch(randomUUID(), 'pwsh', process.cwd(), { args: ['-NoProfile', '-NoLogo'] })
    const screen = async () => (await terminals.inspect(id)).lines.join('\n')
    const until = async (ok: (text: string) => boolean, ms: number) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 100))) if (ok(await screen())) return true; return false }
    try {
      expect(await until(text => /PS .*>/.test(text), 15000)).toBe(true)
      terminals.write(id, decodeRawKeys("Start-Sleep 30; 'depois'\\n"))
      await new Promise(r => setTimeout(r, 1500))
      terminals.write(id, decodeRawKeys('\\x03'))
      // The interrupted shell draws its prompt again; what is typed before it is flushed.
      expect(await until(text => (text.match(/PS .*>/g) ?? []).length >= 2, 8000)).toBe(true)
      terminals.write(id, decodeRawKeys("'vivo'\\n"))
      expect(await until(text => /^vivo\s*$/m.test(text), 8000), await screen()).toBe(true)
      expect(await screen()).not.toMatch(/^depois\s*$/m)
      // terminals.write is no human typing.
      expect(terminals.rawGuard(id)).toMatchObject({ exited: false, prefilling: false, lastTypedAt: null })
    } finally { await terminals.close?.() }
  }, 40000)
})
