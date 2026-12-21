import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import { ComponentBinding, ComponentRequest, ComponentManifest } from '../../../packages/protocol/components'
import { ComponentAgents } from './agents'
import { ComponentReadApi, type ComponentDecision } from './api'
import { ComponentRouter } from './router'
import { ComponentGit } from './git'
import { ComponentBridge, type ComponentPort } from './bridge'
import { componentSdk } from './protocol'
import type { ManagedSession } from '../session-registry'

const execute = promisify(execFile)
const binding = () => ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
const manifest = ComponentManifest.parse({ schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'agents', defaultSize: { width: 300, height: 200 }, requests: { agents: true, context: true, git: true } })
function session(workspaceId: string, provider: 'pwsh' | 'claude' | 'codex' = 'pwsh'): ManagedSession {
  return { id: randomUUID(), workspaceId, provider, generation: 1, token: 'NEVER_RETURN', providerId: null, version: null, active: true, paused: false }
}
function setup() {
  const target = binding()
  const shell = session(target.workspaceId)
  const agent = { ...session(target.workspaceId, 'claude'), shellId: shell.id, invocationState: 'running' as const }
  const other = session(randomUUID(), 'codex')
  const stopped = { ...session(target.workspaceId, 'codex'), active: false }
  const sessions = [shell, agent, other, stopped]
  const registry = {
    list: vi.fn(() => sessions.map(({ token: _token, ...value }) => value)),
    agentForCard: vi.fn((id: string) => id === shell.id ? agent : sessions.find(value => value.id === id && value.active))
  }
  const activity = vi.fn(() => 'busy' as const)
  const agents = new ComponentAgents({ registry, activity, cards: () => [{ sessionId: shell.id, name: 'Agent card', preset: 'claude' }] })
  const grants = new Set<string>()
  const key = (decision: ComponentDecision) => `${decision.componentId}:${decision.manifestHash}:${decision.workspaceId}:${decision.capability}`
  const grant = (capability: ComponentDecision['capability']) => grants.add(key({ ...target, capability }))
  const decision = vi.fn((value: ComponentDecision) => grants.has(key(value)))
  const workspace = vi.fn((id: string) => ({ id, name: 'Workspace', cwd: '/private/project' }))
  const api = new ComponentReadApi({ workspace, agents, decision, theme: () => ({ '--stcore-color': '#fff' }) })
  const router = new ComponentRouter(api)
  const messages: { result?: { ok: boolean, value?: unknown, code?: string }, event?: string, seq?: number, value?: unknown }[] = []
  const send = vi.fn((message: unknown) => messages.push(message as typeof messages[number]))
  let alive = true
  router.attach(target, manifest, send, () => alive)
  const call = async (method: string, params = {}, id = randomUUID()) => {
    await router.receive(target.instance, { version: 1, kind: 'request', requestId: id, method, params })
    return messages.at(-1)?.result
  }
  return { target, shell, agent, stopped, other, registry, activity, agents, api, router, messages, send, call, grant, grants, decision, workspace, expire: () => { alive = false } }
}
afterEach(() => vi.useRealTimers())
describe('component readonly bridge', () => {
  it('preserves requests on grants/unrelated revocations and cancels only the revoked capability', async () => {
    const s = setup()
    s.grant('git')
    s.grant('agents')
    const signals = new Map<string, AbortSignal>()
    let completeGit!: (value: unknown) => void
    vi.spyOn(s.api, 'invoke').mockImplementation((_binding, request, signal) => {
      signals.set(request.method, signal!)
      return new Promise(resolve => {
        if (request.method === 'git.log') completeGit = resolve
      })
    })
    const git = s.call('git.log')
    const agents = s.call('agents.list')
    const key = { componentId: s.target.componentId, manifestHash: s.target.manifestHash, workspaceId: s.target.workspaceId }
    s.grant('storage')
    s.router.decisionChanged({ ...key, capability: 'storage' })
    s.router.decisionChanged({ ...key, capability: 'git' })
    expect(signals.get('git.log')!.aborted).toBe(false)
    expect(signals.get('agents.list')!.aborted).toBe(false)
    for (const saved of s.grants) if (saved.endsWith(':agents')) s.grants.delete(saved)
    s.router.decisionChanged({ ...key, capability: 'agents' })
    expect((await agents)?.code).toBe('component_permission_denied')
    expect(signals.get('agents.list')!.aborted).toBe(true)
    expect(signals.get('git.log')!.aborted).toBe(false)
    completeGit({ commits: [] })
    expect((await git)?.ok).toBe(true)
    s.router.close()
  })
  it('groups HTTP and Jira for HTTP revocations while leaving git in flight', async () => {
    const s = setup()
    s.grant('git')
    s.grant('http:https://a.test')
    const signals = new Map<string, AbortSignal>()
    let completeGit!: (value: unknown) => void
    vi.spyOn(s.api, 'invoke').mockImplementation((_binding, request, signal) => {
      signals.set(request.method, signal!)
      return new Promise(resolve => {
        if (request.method === 'git.log') completeGit = resolve
      })
    })
    const http = s.call('http.request', { url: 'https://a.test' })
    const jira = s.call('jira.search', { jql: '', fields: [] })
    const git = s.call('git.log')
    const key = { componentId: s.target.componentId, manifestHash: s.target.manifestHash, workspaceId: s.target.workspaceId }
    s.router.decisionChanged({ ...key, capability: 'http:https://a.test' })
    expect(signals.get('http.request')!.aborted).toBe(false)
    s.router.decisionChanged({ ...key, capability: 'http:https://b.test' })
    await Promise.all([http, jira])
    expect(signals.get('http.request')!.aborted).toBe(true)
    expect(signals.get('jira.search')!.aborted).toBe(true)
    expect(signals.get('git.log')!.aborted).toBe(false)
    completeGit({ commits: [] })
    await git
    s.router.close()
  })
  it('aborts in-flight work on a persisted decision event while keeping the instance usable', async () => {
    const s = setup()
    s.grant('agents')
    let signal: AbortSignal | undefined
    const original = s.api.invoke.bind(s.api)
    vi.spyOn(s.api, 'invoke').mockImplementation((binding, request, inputSignal) => {
      if (request.method !== 'agents.list') return original(binding, request, inputSignal)
      signal = inputSignal
      return new Promise(() => {})
    })
    const pending = s.call('agents.list')
    s.grants.clear()
    s.router.decisionChanged({ componentId: s.target.componentId, manifestHash: s.target.manifestHash, workspaceId: s.target.workspaceId, capability: 'agents' })
    expect((await pending)?.code).toBe('component_permission_denied')
    expect(signal?.aborted).toBe(true)
    expect((await s.call('workspace.info'))?.ok).toBe(true)
    s.router.close()
  })
  it('returns only basic workspace data; cwd requires declared and persisted git', async () => {
    const s = setup()
    expect(await s.call('workspace.info')).toEqual({ ok: true, value: { id: s.target.workspaceId, name: 'Workspace' } })
    s.grant('git')
    expect((await s.call('workspace.info'))?.value).toMatchObject({ cwd: '/private/project' })
    expect(s.decision).toHaveBeenCalledWith({ componentId: 'demo', manifestHash: 'a'.repeat(64), workspaceId: s.target.workspaceId, capability: 'git' })
    s.router.close()
  })
  it('denies missing capability without detail and ignores grants for another hash', async () => {
    const s = setup()
    expect(await s.call('agents.list')).toEqual({ ok: false, code: 'component_permission_denied' })
    s.grants.add(`demo:${'b'.repeat(64)}:${s.target.workspaceId}:agents`)
    expect(await s.call('agents.list')).toEqual({ ok: false, code: 'component_permission_denied' })
    s.router.close()
  })
  it('whitelists cards, filters foreign workspace/invocations and uses one state enum', async () => {
    const s = setup()
    s.grant('agents')
    const list = (await s.call('agents.list'))?.value
    expect(list).toEqual([
      { id: s.shell.id, name: 'Agent card', preset: 'claude', state: 'busy', agent: { id: s.agent.id, generation: 1 } },
      { id: s.stopped.id, name: s.stopped.id, preset: 'codex', state: 'stopped', agent: null }
    ])
    expect(JSON.stringify(list)).not.toContain('NEVER_RETURN')
    expect((await s.call('agents.status', { id: s.shell.id }))?.value).toEqual((list as unknown[])[0])
    expect(await s.call('agents.status', { id: s.other.id })).toEqual({ ok: false, code: 'component_not_found' })
    s.registry.agentForCard.mockReturnValue(undefined)
    expect((await s.call('agents.status', { id: s.shell.id }))?.value).toMatchObject({ agent: null, state: 'unknown' })
    s.router.close()
  })
  it('never invents context and enforces the context decision independently', async () => {
    const s = setup()
    s.grant('agents')
    expect(await s.call('agents.context', { id: s.shell.id })).toEqual({ ok: false, code: 'component_permission_denied' })
    s.grant('context')
    expect(await s.call('agents.context', { id: s.shell.id })).toEqual({ ok: true, value: { state: 'unknown' } })
    expect(await s.call('agents.context', { id: s.other.id })).toEqual({ ok: false, code: 'component_not_found' })
    s.router.close()
  })
  it('drops results after destruction and denies permission revoked during await', async () => {
    const s = setup()
    s.grant('git')
    let resolve!: (value: unknown) => void
    vi.spyOn(s.api, 'invoke').mockImplementation(() => new Promise(done => { resolve = done }))
    const pending = s.call('git.log')
    s.grants.clear()
    resolve({ commits: [] })
    expect(await pending).toEqual({ ok: false, code: 'component_permission_denied' })
    const count = s.messages.length
    const second = s.call('workspace.info')
    s.expire()
    resolve({ cwd: 'secret' })
    await second
    expect(s.messages).toHaveLength(count)
    s.router.close()
  })
  it('validates parameters strictly, refuses unsupported APIs and oversized messages', async () => {
    for (const bad of [
      { method: 'agents.status', params: { id: randomUUID(), workspaceId: randomUUID() } },
      { method: 'git.log', params: { limit: 101 } },
      { method: 'git.log', params: { cursor: '--all' } },
      { method: 'http.request', params: {} },
      { method: 'workspace.info', params: { payload: 'x'.repeat(65536) } }
    ]) {
      const s = setup()
      expect(await s.router.receive(s.target.instance, { version: 1, kind: 'request', requestId: randomUUID(), ...bad })).toBe(false)
      expect(s.workspace).not.toHaveBeenCalled()
      expect(s.messages).toEqual([])
    }
    expect(ComponentRequest.safeParse({ version: 1, kind: 'request', requestId: randomUUID(), method: 'git.log', params: { ref: '--all' } }).success).toBe(false)
  })
  it('bounds rate, concurrency, duplicate request IDs and response size', async () => {
    const s = setup()
    for (let i = 0; i < 31; i++) await s.call('workspace.info')
    expect(s.messages.at(-1)?.result?.code).toBe('component_busy')
    s.router.close()
    const t = setup()
    vi.spyOn(t.api, 'invoke').mockResolvedValue('x'.repeat(65536))
    expect(await t.call('workspace.info')).toMatchObject({ ok: true })
    t.grant('agents')
    expect(await t.call('agents.list')).toEqual({ ok: false, code: 'component_limit_exceeded' })
    const id = randomUUID()
    await t.call('workspace.info', {}, id)
    expect(await t.router.receive(t.target.instance, { version: 1, kind: 'request', requestId: id, method: 'workspace.info', params: {} })).toBe(false)
    t.router.close()
  })
  it('caps in-flight calls at sixteen and never accepts undeclared permissions', async () => {
    const s = setup()
    s.grant('git')
    const resolvers: ((value: unknown) => void)[] = []
    vi.spyOn(s.api, 'invoke').mockImplementation(() => new Promise(done => { resolvers.push(done) }))
    const pending = Array.from({ length: 16 }, () => s.call('git.log'))
    expect(await s.call('git.log')).toEqual({ ok: false, code: 'component_busy' })
    for (const resolve of resolvers) resolve({ commits: [] })
    await Promise.all(pending)
    s.router.close()
    const t = setup()
    t.grant('agents')
    t.router.attach(t.target, { ...manifest, requests: {} }, t.send, () => true)
    expect(await t.call('agents.list')).toEqual({ ok: false, code: 'component_permission_denied' })
    t.router.close()
  })
  it('aborts in-flight providers and discards their response when the instance is detached', async () => {
    const s = setup()
    s.grant('git')
    let signal: AbortSignal | undefined
    vi.spyOn(s.api, 'invoke').mockImplementation((_binding, _request, current) => {
      signal = current
      return new Promise(() => {})
    })
    const pending = s.call('git.log')
    s.router.detach(s.target.instance)
    await pending
    expect(signal?.aborted).toBe(true)
    expect(s.messages).toEqual([])
    s.router.close()
  })
  it('expires the bounded replay cache instead of permanently blocking a long-lived instance', async () => {
    const s = setup()
    let now = 0
    const router = new ComponentRouter(s.api, () => now)
    router.attach(s.target, manifest, s.send, () => true)
    const request = { version: 1, kind: 'request', requestId: randomUUID(), method: 'workspace.info', params: {} }
    expect(await router.receive(s.target.instance, request)).toBe(true)
    now = 61000
    expect(await router.receive(s.target.instance, request)).toBe(true)
    expect(s.messages).toHaveLength(2)
    router.close()
    s.router.close()
  })
  it('does not publish cwd on workspace events after git permission is revoked', async () => {
    vi.useFakeTimers()
    const s = setup()
    s.grant('git')
    await s.call('on', { event: 'workspace' })
    s.grants.clear()
    await vi.advanceTimersByTimeAsync(100)
    expect(s.messages.at(-1)?.value).toEqual({ id: s.target.workspaceId, name: 'Workspace' })
    await s.call('off', { event: 'workspace' })
    const count = s.messages.length
    s.router.notify(s.target.workspaceId, 'workspace')
    await vi.advanceTimersByTimeAsync(100)
    expect(s.messages).toHaveLength(count)
    s.router.close()
  })
  it('debounces host events, filters workspace and rechecks revocation before publishing', async () => {
    vi.useFakeTimers()
    const s = setup()
    s.grant('agents')
    await s.call('on', { event: 'agents' })
    s.router.notify(s.target.workspaceId, 'agents')
    s.router.notify(s.other.workspaceId, 'agents')
    s.router.notify(s.target.workspaceId, 'agents')
    await vi.advanceTimersByTimeAsync(100)
    expect(s.messages.filter(value => value.event === 'agents')).toHaveLength(1)
    expect(s.messages.at(-1)?.seq).toBe(1)
    s.router.notify(s.target.workspaceId, 'agents')
    s.grants.clear()
    await vi.advanceTimersByTimeAsync(100)
    expect(s.messages.filter(value => value.event === 'agents')).toHaveLength(1)
    await s.call('on', { event: 'theme' })
    await vi.advanceTimersByTimeAsync(100)
    expect(s.messages.at(-1)).toMatchObject({ event: 'theme', seq: 2 })
    s.router.close()
  })
  it('times out a stuck readonly provider without publishing a late result', async () => {
    vi.useFakeTimers()
    const s = setup()
    s.grant('git')
    let resolve!: (value: unknown) => void
    vi.spyOn(s.api, 'invoke').mockImplementation(() => new Promise(done => { resolve = done }))
    const pending = s.call('git.log')
    await vi.advanceTimersByTimeAsync(10000)
    expect(await pending).toEqual({ ok: false, code: 'component_timeout' })
    resolve('late')
    await Promise.resolve()
    expect(s.messages).toHaveLength(1)
    s.router.close()
  })
  it('routes real bridge port messages and revokes the router on document destruction', async () => {
    const s = setup()
    let listener!: (event: { data: unknown }) => void
    const output = vi.fn()
    const port: ComponentPort = { on: (_event, handler) => { listener = handler }, postMessage: output, start: vi.fn(), close: vi.fn() }
    const bridge = new ComponentBridge({ router: s.router, channel: () => ({ port1: port, port2: port }), transfer: vi.fn(), escape: vi.fn() })
    const reservation = bridge.reserve(s.target.workspaceId, s.target.nodeId, { root: '/unused', manifest, manifestHash: s.target.manifestHash }, 1)
    const frame = { frameTreeNodeId: 1, processId: 2, routingId: 3 }
    bridge.navigate(1, frame, reservation.src)
    bridge.get(reservation.binding.instance)!.loaded = true
    bridge.echo(1, frame, bridge.hello(1, reservation.binding.instance))
    listener({ data: { version: 1, kind: 'request', requestId: randomUUID(), method: 'workspace.info', params: {} } })
    await vi.waitFor(() => expect(output).toHaveBeenCalledOnce())
    expect(output.mock.calls[0][0].result.value).toEqual({ id: s.target.workspaceId, name: 'Workspace' })
    bridge.destroy(reservation.binding.instance)
    listener({ data: { version: 1, kind: 'request', requestId: randomUUID(), method: 'workspace.info', params: {} } })
    expect(output).toHaveBeenCalledOnce()
    s.router.close()
  })
  it('SDK exposes mediated APIs and maps request responses through its transferred port', async () => {
    type BrowserPort = { postMessage: ReturnType<typeof vi.fn>, start: ReturnType<typeof vi.fn>, onmessage?: (event: { data: unknown }) => void }
    let windowMessage!: (event: { source: unknown, data: unknown, ports: BrowserPort[] }) => void
    const parent = { postMessage: vi.fn() }
    const window: { staticcore?: { workspace: { info: () => Promise<unknown> }, http?: unknown } } = {}
    runInNewContext(componentSdk, { parent, window, crypto: { randomUUID }, addEventListener: (_name: string, callback: typeof windowMessage) => { windowMessage = callback }, setTimeout, clearTimeout })
    expect(parent.postMessage).toHaveBeenCalledWith({ version: 1, kind: 'ready' }, '*')
    windowMessage({ source: parent, data: { version: 1, kind: 'hello', instance: 'instance', nonce: 'nonce' }, ports: [] })
    const port: BrowserPort = { postMessage: vi.fn(), start: vi.fn() }
    windowMessage({ source: parent, data: { version: 1, kind: 'component:port', instance: 'instance' }, ports: [port] })
    const pending = window.staticcore!.workspace.info()
    const subscription = port.postMessage.mock.calls.find(([message]) => message.method === 'on')![0]
    port.onmessage!({ data: { version: 1, kind: 'response', requestId: subscription.requestId, result: { ok: true, value: null } } })
    const request = port.postMessage.mock.calls.find(([message]) => message.method === 'workspace.info')![0]
    expect(request.method).toBe('workspace.info')
    port.onmessage!({ data: { version: 1, kind: 'response', requestId: request.requestId, result: { ok: true, value: { id: 'workspace', name: 'Example' } } } })
    expect(await pending).toEqual({ id: 'workspace', name: 'Example' })
    expect(window.staticcore!.http).toBeDefined()
  })
})

describe('component git log (real temporary repository)', () => {
  it('paginates a stable HEAD, checks cursor ownership and reports detached/non-repo', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'component-git-'))
    const git = new ComponentGit()
    const run = (args: string[]) => execute('git', args, { cwd: root, shell: false, windowsHide: true, timeout: 5000 })
    try {
      await expect(git.log(root, 'owner', {})).rejects.toThrow('component_git_not_repo')
      await run(['init', '--initial-branch=main'])
      expect((await git.log(root, 'owner', {})).commits).toEqual([])
      await run(['config', 'user.name', 'Fixture Author'])
      await run(['config', 'user.email', 'fixture@example.invalid'])
      await writeFile(path.join(root, 'fixture.txt'), 'fixture')
      await run(['add', 'fixture.txt'])
      await run(['commit', '-m', 'First'])
      await run(['commit', '--allow-empty', '-m', 'Second'])
      await run(['commit', '--allow-empty', '-m', 'Third'])
      const first = await git.log(root, 'owner', { limit: 2 })
      expect(first.commits.map(commit => commit.subject)).toEqual(['Third', 'Second'])
      expect(first.head).toEqual({ ref: 'main', detached: false, oid: first.commits[0].hash })
      expect(first.next).not.toBeNull()
      await expect(git.log(root, 'other', { cursor: first.next! })).rejects.toThrow('component_protocol_invalid')
      await run(['commit', '--allow-empty', '-m', 'Fourth'])
      const second = await git.log(root, 'owner', { cursor: first.next!, limit: 2 })
      expect(second.commits.map(commit => commit.subject)).toEqual(['First'])
      expect(second.next).toBeNull()
      await run(['checkout', '--detach'])
      expect((await git.log(root, 'owner', {})).head).toMatchObject({ ref: null, detached: true, oid: expect.stringMatching(/^[a-f0-9]{40}$/) })
      git.forget('owner')
      await expect(git.log(root, 'owner', { cursor: first.next! })).rejects.toThrow('component_protocol_invalid')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 20000)
})
