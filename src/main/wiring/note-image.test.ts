import { Readable } from 'node:stream'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { wireNoteImage } from './note-image'

const mocks = vi.hoisted(() => ({ handle: vi.fn(), lookup: vi.fn(), get: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle } }))
vi.mock('node:dns/promises', () => ({ lookup: mocks.lookup }))
vi.mock('node:https', () => ({ get: mocks.get }))

const contents = { mainFrame: {} }
const event = { sender: contents, senderFrame: contents.mainFrame }
const url = 'https://example.org/img'
const limit = 5 * 1024 * 1024
const png = Buffer.from('89504e470d0a1a0a', 'hex')
function invoke(raw = url, sender = event) {
  const [channel, handler] = mocks.handle.mock.lastCall!
  expect(channel).toBe('note:load-image')
  return handler(sender, raw)
}
function respond(mime: string, chunks: Buffer[], headers = {}, statusCode = 200) {
  const stream = Object.assign(Readable.from(chunks), { statusCode, headers: { 'content-type': mime, ...headers } })
  mocks.get.mockImplementation((_url, _options, callback) => {
    callback(stream)
    return { on: vi.fn() }
  })
  return stream
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.lookup.mockResolvedValue([{ address: '8.8.8.8' }])
  wireNoteImage({ webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow)
})
afterEach(() => vi.useRealTimers())

it.each([
  ['image/png', png], ['image/jpeg', Buffer.from('ffd8ff', 'hex')],
  ['image/gif', Buffer.from('GIF89a')], ['image/webp', Buffer.from('RIFF0000WEBP')],
] as const)('returns verified %s in memory and pins the socket lookup', async (mime, body) => {
  respond(mime, [body.subarray(0, 2), body.subarray(2)])
  expect(await invoke()).toEqual({ ok: true, dataUrl: 'data:' + mime + ';base64,' + body.toString('base64') })
  const [target, options] = mocks.get.mock.lastCall!
  expect(target.href).toBe(url)
  expect(options.agent).toBe(false)
  expect(options.headers).toBeUndefined()
  const callback = vi.fn()
  options.lookup(target.hostname, {}, callback)
  expect(callback).toHaveBeenCalledWith(null, '8.8.8.8', 4)
  expect(mocks.lookup).toHaveBeenCalledTimes(1)
})

it.each([['text/plain', png], ['image/svg+xml', Buffer.from('<svg/>')], ['image/png', Buffer.from('<svg/>')],
  ['image/jpeg', png]] as const)('rejects unapproved or mismatched content %#', async (mime, body) => {
  respond(mime, [body])
  expect(await invoke()).toEqual({ ok: false, reason: 'type' })
})
it.each([true, false])('enforces the size limit with declared length %s', async declared => {
  const stream = respond('image/png', declared ? [] : [Buffer.alloc(limit), png],
    declared ? { 'content-length': String(limit + 1) } : {})
  expect(await invoke()).toEqual({ ok: false, reason: 'size' })
  expect(stream.destroyed).toBe(true)
})
it.each(['127.0.0.1', '10.1.2.3', '[fe80::1]', 'printer.local'])('blocks %s before connecting', async host => {
  expect(await invoke('https://' + host)).toEqual({ ok: false, reason: 'destination' })
  expect(mocks.get).not.toHaveBeenCalled()
})
it('rejects DNS with even one private answer', async () => {
  mocks.lookup.mockResolvedValue([{ address: '8.8.8.8' }, { address: '192.168.0.4' }])
  expect(await invoke()).toEqual({ ok: false, reason: 'destination' })
  expect(mocks.get).not.toHaveBeenCalled()
})
it('never follows a redirect to a private host', async () => {
  respond('', [], { location: 'https://127.0.0.1/' }, 302)
  expect(await invoke()).toEqual({ ok: false, reason: 'redirect' })
  expect(mocks.get).toHaveBeenCalledTimes(1)
})
it('times out during DNS, releases the slot and ignores the late result', async () => {
  vi.useFakeTimers()
  let finish!: (addresses: { address: string }[]) => void
  mocks.lookup.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const pending = invoke()
  expect(await invoke()).toEqual({ ok: false, reason: 'busy' })
  await vi.advanceTimersByTimeAsync(15_000)
  expect(await pending).toEqual({ ok: false, reason: 'timeout' })
  finish([{ address: '8.8.8.8' }])
  respond('image/png', [png])
  expect((await invoke()).ok).toBe(true)
  expect(mocks.get).toHaveBeenCalledTimes(1)
})
it('refuses subframes, other windows and invalid URLs before DNS', async () => {
  const other = { mainFrame: {} }
  for (const sender of [{ ...event, senderFrame: {} }, { sender: other, senderFrame: other.mainFrame }])
    expect(await invoke(url, sender)).toEqual({ ok: false, reason: 'sender' })
  expect(await invoke('http://example.org')).toEqual({ ok: false, reason: 'url' })
  expect(mocks.lookup).not.toHaveBeenCalled()
  expect(mocks.get).not.toHaveBeenCalled()
})
