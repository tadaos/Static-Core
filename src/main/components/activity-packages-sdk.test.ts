import { describe, it, expect, vi } from 'vitest'
import { randomUUID, webcrypto } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { listPackages, loadInstalledPackage } from './packages'
import { componentSdk } from './protocol'

describe('factory package priority and the SDK bootstrap', () => {
  it('always gives factory ids priority, including broken factory packages, without modifying them', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'component-factory-'))
    const factory = path.join(root, 'extraResources', 'components')
    const user = path.join(root, 'user')
    const manifest = { schemaVersion: 1, id: 'demo', name: 'Factory', icon: 'agents', defaultSize: { width: 300, height: 200 }, requests: {} }
    try {
      for (const directory of [factory, user]) {
        await mkdir(path.join(directory, 'demo'), { recursive: true })
        await writeFile(path.join(directory, 'demo', 'component.json'), JSON.stringify({ ...manifest, name: directory === factory ? 'Factory' : 'User' }))
      }
      expect((await listPackages([user], factory)).packages[0].manifest.name).toBe('Factory')
      expect((await loadInstalledPackage(user, 'demo', factory)).manifest.name).toBe('Factory')
      await writeFile(path.join(factory, 'demo', 'component.json'), 'broken')
      const listed = await listPackages([user], factory)
      expect(listed.packages).toHaveLength(0)
      expect(listed.rejected).toEqual(['demo'])
      await expect(loadInstalledPackage(user, 'demo', factory)).rejects.toThrow()
      await rm(path.join(factory, 'demo'), { recursive: true })
      expect((await loadInstalledPackage(user, 'demo', factory)).manifest.name).toBe('User')
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
  it.each(['absent', 'refused'])('uses getRandomValues UUID v4 when randomUUID is %s and applies validated theme events to :root', async mode => {
    let listener!: (event: any) => void
    const parent = { postMessage: vi.fn() }
    const properties = new Map<string, string>()
    const window: any = {}
    const port: any = { postMessage: vi.fn(), start: vi.fn() }
    const timers: ReturnType<typeof setTimeout>[] = []
    try {
      runInNewContext(componentSdk, { window, parent, crypto: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto), ...(mode === 'refused' ? { randomUUID: () => { throw new Error('SecurityError') } } : {}) }, document: { documentElement: { style: { setProperty: (key: string, value: string) => properties.set(key, value) } } }, addEventListener: (_name: string, callback: typeof listener) => { listener = callback }, setTimeout: (callback: () => void, delay: number) => {
        const timer = setTimeout(callback, delay)
        timers.push(timer)
        return timer
      }, clearTimeout })
      listener({ source: parent, data: { version: 1, kind: 'hello', instance: 'instance', nonce: 'nonce' }, ports: [] })
      listener({ source: parent, data: { version: 1, kind: 'component:port', instance: 'instance' }, ports: [port] })
      const subscription = port.postMessage.mock.calls[0][0]
      expect(subscription.requestId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
      expect(subscription.method).toBe('on')
      port.onmessage({ data: { version: 1, kind: 'response', requestId: subscription.requestId, result: { ok: true, value: null } } })
      port.onmessage({ data: { version: 1, kind: 'event', event: 'theme', value: { '--stcore-fg': '#fff', '--stcore-accent2': '#38e1ff', '--stcore-radius': '9px', '--stcore-bg': 'url(secret)', color: 'red' } } })
      expect([...properties]).toEqual([['--stcore-fg', '#fff'], ['--stcore-accent2', '#38e1ff'], ['--stcore-radius', '9px']])
      const result = window.staticcore.workspace.info()
      const request = port.postMessage.mock.calls[1][0]
      expect(request.requestId).not.toBe(subscription.requestId)
      port.onmessage({ data: { version: 1, kind: 'response', requestId: request.requestId, result: { ok: true, value: {} } } })
      await result
    } finally {
      timers.forEach(clearTimeout)
    }
  })
})
