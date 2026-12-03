import { crc32, deflateRawSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { OfficeZip } from './zip'

function zip(text: string, size?: number) {
  const data = Buffer.from(text)
  const packed = deflateRawSync(data)
  const name = Buffer.from('part.xml')
  const local = Buffer.alloc(30), entry = Buffer.alloc(46), end = Buffer.alloc(22)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(crc32(data), 14)
  local.writeUInt32LE(packed.length, 18)
  local.writeUInt32LE(size ?? data.length, 22)
  local.writeUInt16LE(name.length, 26)
  entry.writeUInt32LE(0x02014b50)
  entry.writeUInt16LE(8, 10)
  local.copy(entry, 16, 14, 26)
  entry.writeUInt16LE(name.length, 28)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(entry.length + name.length, 12)
  end.writeUInt32LE(local.length + name.length + packed.length, 16)
  return { bytes: Uint8Array.from(Buffer.concat([local, name, packed, entry, name, end])), packed: packed.length }
}

it('uses bounded raw deflate and verifies even members skipped by the document parser', async () => {
  const text = '<p>parágrafo</p>'
  const { bytes } = zip(text)
  const valid = new OfficeZip(bytes)
  expect(new TextDecoder().decode(await valid.xml('part.xml'))).toBe(text)
  await expect(valid.verifyRemaining()).resolves.toBeUndefined()

  const oversized = zip('A'.repeat(100_000), 20)
  await expect(new OfficeZip(oversized.bytes).verifyRemaining()).rejects.toThrow('file_limit_exceeded')
  const corrupt = zip(text)
  corrupt.bytes[14] ^= 1
  corrupt.bytes[30 + 'part.xml'.length + corrupt.packed + 16] ^= 1
  await expect(new OfficeZip(corrupt.bytes).verifyRemaining()).rejects.toThrow('file_invalid_document')
})

it('rejects excess members, excessive declared size and encrypted members before reading', () => {
  const { bytes } = zip('a')
  new DataView(bytes.buffer).setUint16(bytes.length - 12, 5001, true)
  expect(() => new OfficeZip(bytes)).toThrow('file_limit_exceeded')
  expect(() => new OfficeZip(zip('a', 201 * 1024 * 1024).bytes)).toThrow('file_limit_exceeded')
  expect(() => new OfficeZip(zip('a', 2 * 1024 * 1024).bytes)).toThrow('file_limit_exceeded')
  const encrypted = zip('a').bytes
  encrypted[6] |= 1
  expect(() => new OfficeZip(encrypted)).toThrow('file_password_required')
})
