import { FILE_MAX_BYTES } from '../../packages/protocol/file'

const maxInflated = 200 * 1024 * 1024
const maxMembers = 5000
const chunkBytes = 64 * 1024
const ratioFloor = 1024 * 1024
const maxRatio = 1000
const invalid = () => new Error('file_invalid_document')
const tooLarge = () => new Error('file_limit_exceeded')
const decoder = new TextDecoder('utf-8', { fatal: true })
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0)
  return i
})

type Member = { from: number; to: number; size: number; crc: number; method: number }

/** Read single-disk OPC ZIPs. Declared sizes are checked before opening any member. */
export class OfficeZip {
  private members = new Map<string, Member>()
  private verified = new Set<string>()
  private inflated = 0

  constructor(private bytes: Uint8Array<ArrayBuffer>) {
    if (bytes.length > FILE_MAX_BYTES) throw tooLarge()
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
    const u16 = (at: number) => view.getUint16(at, true)
    const u32 = (at: number) => view.getUint32(at, true)
    const inspectExtra = (start: number, end: number, name: string) => {
      for (let field = start; field < end;) {
        if (field + 4 > end) throw invalid()
        const kind = u16(field), next = field + 4 + u16(field + 2)
        if (next > end) throw invalid()
        // A ZIP reader may prefer a Unicode path in the extra record over the central directory name.
        if (kind === 0x7075 && (next < field + 9 || decoder.decode(bytes.subarray(field + 9, next)) !== name)) throw invalid()
        field = next
      }
    }
    const ole = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
    if (ole.every((byte, i) => bytes[i] === byte)) throw new Error('file_password_required')
    let end = bytes.length - 22
    while (end >= Math.max(0, bytes.length - 22 - 65535) &&
      (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
    if (end < Math.max(0, bytes.length - 22 - 65535) || u16(end + 4) || u16(end + 6)) throw invalid()
    const count = u16(end + 10), directory = u32(end + 16)
    if (count > maxMembers) throw tooLarge()
    if (u16(end + 8) !== count || directory + u32(end + 12) !== end) throw invalid()
    let at = directory, total = 0
    const ranges: Array<{ from: number; to: number }> = []
    const parts = new Set<string>()
    for (let index = 0; index < count; index++) {
      if (at + 46 > end || u32(at) !== 0x02014b50 || u16(at + 34)) throw invalid()
      const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16)
      const packed = u32(at + 20), size = u32(at + 24), nameLength = u16(at + 28)
      const header = u32(at + 42), next = at + 46 + nameLength + u16(at + 30) + u16(at + 32)
      if (next > end || header + 30 > directory || u32(header) !== 0x04034b50) throw invalid()
      if ((flags | u16(header + 6)) & 0x2041) throw new Error('file_password_required')
      if ((method !== 0 && method !== 8) || (method === 0 && packed !== size) ||
        flags !== u16(header + 6) || method !== u16(header + 8) || nameLength !== u16(header + 26)) throw invalid()
      if (!(flags & 8) && (crc !== u32(header + 14) || packed !== u32(header + 18) || size !== u32(header + 22))) throw invalid()
      const from = header + 30 + nameLength + u16(header + 28), to = from + packed
      if (to > directory) throw invalid()
      const nameBytes = bytes.subarray(at + 46, at + 46 + nameLength)
      if (!nameBytes.every((byte, i) => byte === bytes[header + 30 + i])) throw invalid()
      const name = decoder.decode(nameBytes)
      inspectExtra(at + 46 + nameLength, next - u16(at + 32), name)
      inspectExtra(header + 30 + nameLength, from, name)
      const folded = name.toLowerCase()
      if (!name || /[\\\p{Cc}?#:]/u.test(name) || name.replace(/\/$/, '').split('/').some(part => !part || part === '.' || part === '..') ||
        parts.has(folded) || (name.endsWith('/') && size)) throw invalid()
      total += size
      if (total > maxInflated || (method === 8 && size > Math.max(ratioFloor, packed * maxRatio))) throw tooLarge()
      this.members.set(name, { from, to, size, crc, method })
      parts.add(folded)
      ranges.push({ from: header, to })
      at = next
    }
    ranges.sort((a, b) => a.from - b.from)
    if (at !== end || ranges.some((range, i) => i > 0 && range.from < ranges[i - 1].to)) throw invalid()
  }

  names() { return this.members.keys() }
  has(name: string) { return this.members.has(name) }
  size(name: string): number {
    const member = this.members.get(name)
    if (!member) throw invalid()
    return member.size
  }
  async xml(name: string, maxBytes = maxInflated): Promise<Uint8Array<ArrayBuffer>> {
    const member = this.members.get(name)
    if (!member) throw invalid()
    if (member.size > maxBytes) throw tooLarge()
    const bytes = new Uint8Array(member.size)
    await this.read(name, member, (chunk, offset) => bytes.set(chunk, offset))
    return bytes
  }

  async scan(name: string, visit: (chunk: Uint8Array) => void): Promise<void> {
    const member = this.members.get(name)
    if (!member) throw invalid()
    await this.read(name, member, visit)
  }

  async verifyRemaining(): Promise<void> {
    for (const [name, member] of this.members) {
      if (!this.verified.has(name)) await this.read(name, member)
    }
  }

  private async read(name: string, member: Member, visit?: (chunk: Uint8Array, offset: number) => void): Promise<void> {
    const packed = this.bytes.subarray(member.from, member.to)
    let size = 0, crc = 0xffffffff
    const first = !this.verified.has(name)
    const consume = (chunk: Uint8Array) => {
      if (first) this.inflated += chunk.length
      if (this.inflated > maxInflated || size + chunk.length > member.size) throw tooLarge()
      for (const byte of chunk) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]
      visit?.(chunk, size)
      size += chunk.length
    }
    if (member.method === 0) {
      for (let offset = 0; offset < packed.length; offset += chunkBytes) consume(packed.subarray(offset, offset + chunkBytes))
    }
    else {
      const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          consume(value)
        }
      } finally { await reader.cancel().catch(() => {}) }
    }
    if (size !== member.size || ((crc ^ 0xffffffff) >>> 0) !== member.crc) throw invalid()
    this.verified.add(name)
  }
}
