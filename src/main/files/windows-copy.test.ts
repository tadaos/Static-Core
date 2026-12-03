import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { FILE_MAX_BYTES } from '../../../packages/protocol/file'
import { WindowsFileCopy } from './windows-copy'

const mock = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => mock)
afterEach(() => vi.restoreAllMocks())

it.runIf(process.platform === 'win32')('sizes the native publish deadline by the snapshot and leaves capture at five seconds', async () => {
  const child = new EventEmitter()
  const stdout = new PassThrough(), stderr = new PassThrough()
  const stdin = Object.assign(new EventEmitter(), { write: vi.fn((_line: string) => queueMicrotask(() => stdout.write('ok\n'))) })
  mock.spawn.mockImplementationOnce(() => {
    queueMicrotask(() => stdout.write('ready\n'))
    return Object.assign(child, { stdout, stderr, stdin, kill: () => { stdout.end(); stderr.end(); child.emit('exit') } })
  })
  const timeout = vi.spyOn(globalThis, 'setTimeout')
  const helper = new WindowsFileCopy(), signal = new AbortController().signal
  try {
    await expect(helper.run('source', 'stage', FILE_MAX_BYTES, signal)).resolves.toBe('ok')
    expect(timeout.mock.lastCall?.[1]).toBe(5000)
    for (const [bytes, ms] of [[0, 5000], [1024 * 1024, 6000], [FILE_MAX_BYTES, 55_000]]) {
      await expect(helper.publish('source', 'stage', 'target', null, bytes, signal, () => {})).resolves.toBe('ok')
      expect(timeout.mock.lastCall?.[1]).toBe(ms)
      expect(JSON.parse(stdin.write.mock.lastCall![0])).toMatchObject({ limit: FILE_MAX_BYTES })
    }
  } finally { helper.close() }
})
