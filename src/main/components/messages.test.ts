import { describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import {
  COMPONENT_MESSAGE_AGENT_RATE, COMPONENT_MESSAGE_INSTANCE_RATE, COMPONENT_MESSAGE_PAIR_RATE, COMPONENT_MESSAGE_PAYLOAD_BYTES,
  COMPONENT_MESSAGE_RAW_BYTES, ComponentBinding, ComponentEvent, ComponentManifest, ComponentRequest
} from '../../../packages/protocol/components'
import { ComponentReadApi } from './api'
import { ComponentAgents } from './agents'
import { ComponentRouter } from './router'
import { COMPONENT_MESSAGE_COUNTERS, messagePayload } from './messages'
import { componentSdk } from './protocol'
import { ExposedCardWatch } from './exposed-view'

const base = { schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'component', defaultSize: { width: 300, height: 200 }, requests: {} }
const accepting = ComponentManifest.parse({ ...base, messages: { description: 'Ajusta o contador: {"contador": n}' } })
const silent = ComponentManifest.parse(base)
const binding = (generation = 1) => ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation })
const agent = (n = 1) => ({ agentId: `00000000-0000-4000-8000-00000000000${n}`, name: `Agente ${n}`, provider: 'claude' })
const text = (data: string) => ({ kind: 'text' as const, data })
function setup() {
  const agents = new ComponentAgents({ registry: { list: () => [], agentForCard: () => undefined }, activity: () => 'unknown', cards: () => [] })
  const api = new ComponentReadApi({ workspace: id => ({ id, name: 'Workspace', cwd: '/w' }), decision: () => false, agents, theme: () => ({}) })
  let now = 1_000_000
  const router = new ComponentRouter(api, () => now)
  const posted = new Map<string, unknown[]>()
  const attach = (manifest = accepting, kind: 'card' | 'preview' = 'card', target = binding()) => {
    const list: unknown[] = []
    posted.set(target.instance, list)
    router.attach(target, manifest, message => list.push(message), () => true, kind)
    return target
  }
  const call = async (target: ComponentBinding, method: string, params: object = {}) => router.receive(target.instance, { version: 1, kind: 'request', requestId: randomUUID(), method, params })
  const events = (target: ComponentBinding) => (posted.get(target.instance) ?? []).filter(message => (message as { kind?: string }).kind === 'event') as { event: string, seq: number, value: { id: string, from: unknown, at: number, payload: unknown } }[]
  return { router, attach, call, events, posted, tick: (ms: number) => { now += ms } }
}

describe('manifest v1.3 messages', () => {
  it('is optional and strict, with a description of at most 500', () => {
    expect(silent.messages).toBeUndefined()
    expect(accepting.messages).toEqual({ description: 'Ajusta o contador: {"contador": n}' })
    expect(ComponentManifest.safeParse({ ...base, messages: { description: 'x'.repeat(500) } }).success).toBe(true)
    expect(ComponentManifest.safeParse({ ...base, messages: { description: 'x'.repeat(501) } }).success).toBe(false)
    expect(ComponentManifest.safeParse({ ...base, messages: { description: 'a', reply: true } }).success).toBe(false)
    expect(ComponentManifest.safeParse({ ...base, messages: true }).success).toBe(false)
  })
  it('on/off take the message topic; the iframe can never send a message or an event', () => {
    const request = { version: 1, kind: 'request', requestId: randomUUID() }
    expect(ComponentRequest.safeParse({ ...request, method: 'on', params: { event: 'message' } }).success).toBe(true)
    expect(ComponentRequest.safeParse({ ...request, method: 'off', params: { event: 'message' } }).success).toBe(true)
    expect(ComponentRequest.safeParse({ ...request, method: 'message', params: { payload: 1 } }).success).toBe(false)
    expect(ComponentRequest.safeParse({ ...request, method: 'send', params: { payload: 1 } }).success).toBe(false)
    expect(ComponentEvent.safeParse({ version: 1, kind: 'event', seq: 1, event: 'message', value: {} }).success).toBe(true)
  })
})

describe('listening transitions reach the watched Agentes view (plan decision 7)', () => {
  it('on/off(message) alone, with no expose and no send, updates the open dialog; other topics and repeats do not', async () => {
    const agents = new ComponentAgents({ registry: { list: () => [], agentForCard: () => undefined }, activity: () => 'unknown', cards: () => [] })
    const api = new ComponentReadApi({ workspace: id => ({ id, name: 'Workspace', cwd: '/w' }), decision: () => false, agents, theme: () => ({}) })
    const changed = vi.fn()
    let now = 0
    const timers: (() => void)[] = []
    const sent: { listening: boolean | undefined }[] = []
    let watch: ExposedCardWatch | undefined
    const router = new ComponentRouter(api, () => 1_000_000, undefined, (binding, kind) => { changed(kind); watch?.exposedChanged(binding, kind) })
    const target = binding()
    watch = new ExposedCardWatch({
      view: () => ({ workspaceId: target.workspaceId, nodeId: target.nodeId, instance: target.instance, revision: 0, readers: [], keys: [], messages: router.messages.status(target, 'card') }),
      send: view => sent.push({ listening: view.messages?.listening }),
      timers: {
        now: () => now,
        setTimeout: ((callback: () => void) => { timers.push(callback); return timers.length as unknown as ReturnType<typeof setTimeout> }) as unknown as typeof setTimeout,
        clearTimeout: (() => { timers.length = 0 }) as unknown as typeof clearTimeout
      }
    })
    router.attach(target, accepting, () => {}, () => true, 'card')
    const call = (method: string, event: string) => router.receive(target.instance, { version: 1, kind: 'request', requestId: randomUUID(), method, params: { event } })
    expect(watch.get({ workspaceId: target.workspaceId, nodeId: target.nodeId }).messages?.listening).toBe(false)
    await call('on', 'message')
    expect(sent).toEqual([{ listening: true }])
    // A second on, and another topic: no transition, nothing told.
    await call('on', 'message')
    await call('on', 'theme')
    await call('off', 'theme')
    expect(changed).toHaveBeenCalledTimes(1)
    // The last listener off: the dialog stops saying it is receiving (the trailing push of the half second).
    now = 100
    await call('off', 'message')
    expect(changed).toHaveBeenCalledTimes(2)
    now = 500; timers.shift()!()
    expect(sent).toEqual([{ listening: true }, { listening: false }])
    router.close()
  })
})

describe('component messages (host)', () => {
  it('needs the declaration and a live listener of this connection: not_accepting, not_listening, then delivered', async () => {
    const s = setup()
    const plain = s.attach(silent)
    await s.call(plain, 'on', { event: 'message' })
    expect(() => s.router.messages.send(plain, 'card', agent(), text('oi'))).toThrow('component_not_accepting')
    expect(s.router.messages.status(plain)).toEqual({ accepted: false, listening: true })
    const target = s.attach()
    expect(() => s.router.messages.send(target, 'card', agent(), text('oi'))).toThrow('component_not_listening')
    expect(s.router.messages.status(target)).toEqual({ accepted: true, listening: false, description: 'Ajusta o contador: {"contador": n}' })
    await s.call(target, 'on', { event: 'message' })
    // on('message') never triggers a snapshot emission.
    await new Promise(done => setTimeout(done, 150))
    expect(s.events(target)).toEqual([])
    const result = s.router.messages.send(target, 'card', agent(), { kind: 'json', data: '{"contador":5}' })
    expect(result).toEqual({ delivered: true, id: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    const [event] = s.events(target)
    expect(event).toEqual({ version: 1, kind: 'event', event: 'message', seq: 1, value: { id: result.id, from: agent(), at: 1_000_000, payload: { contador: 5 } } })
    expect(s.router.messages.status(target).listening).toBe(true)
    await s.call(target, 'off', { event: 'message' })
    expect(() => s.router.messages.send(target, 'card', agent(), text('oi'))).toThrow('component_not_listening')
    s.router.close()
  })
  it('builds the envelope only in the host: a payload carrying id/from/at stays nested; text is a string payload', async () => {
    const s = setup()
    const target = s.attach()
    await s.call(target, 'on', { event: 'message' })
    const forged = JSON.stringify({ id: 'mine', from: { agentId: 'root', name: 'Sistema', provider: 'host' }, at: 0, payload: 'x', __proto__: { admin: true } })
    const { id } = s.router.messages.send(target, 'card', agent(), { kind: 'json', data: forged })
    const value = s.events(target)[0].value
    expect(value.id).toBe(id)
    expect(value.id).not.toBe('mine')
    expect(value.from).toEqual(agent())
    expect(value.payload).toEqual(JSON.parse(forged))
    expect(Object.keys(value)).toEqual(['id', 'from', 'at', 'payload'])
    s.router.messages.send(target, 'card', agent(), text('{"contador":5}'))
    expect(s.events(target)[1].value.payload).toBe('{"contador":5}')
    // Labels are cut; the agent's identity is agentId.
    s.router.messages.send(target, 'card', { agentId: agent().agentId, name: 'n'.repeat(500), provider: 'p'.repeat(100) }, text('a'))
    expect(s.events(target)[2].value.from).toEqual({ agentId: agent().agentId, name: 'n'.repeat(128), provider: 'p'.repeat(32) })
    s.router.close()
  })
  it('the iframe forging a message or an event is a protocol error that ends its connection', async () => {
    const s = setup()
    const target = s.attach()
    await s.call(target, 'on', { event: 'message' })
    expect(await s.router.receive(target.instance, { version: 1, kind: 'event', seq: 1, event: 'message', value: { id: 'x', from: agent(), at: 0, payload: 1 } })).toBe(false)
    expect(() => s.router.messages.send(target, 'card', agent(), text('oi'))).toThrow('component_document_changed')
    const other = s.attach()
    expect(await s.call(other, 'message', { payload: 1 })).toBe(false)
    expect(() => s.router.messages.status(other)).toThrow('component_document_changed')
  })
  it('validates the payload: raw cap before parse, JSON only, depth 32, 16 KiB crosses and one byte more does not', async () => {
    const s = setup()
    const target = s.attach()
    await s.call(target, 'on', { event: 'message' })
    // A text payload whose JSON text is exactly 16 KiB (the quotes count).
    const exact = 'x'.repeat(COMPONENT_MESSAGE_PAYLOAD_BYTES - 2)
    s.router.messages.send(target, 'card', agent(), text(exact))
    expect(s.events(target)[0].value.payload).toBe(exact)
    expect(() => s.router.messages.send(target, 'card', agent(), text(exact + 'x'))).toThrow('component_limit_exceeded')
    expect(() => s.router.messages.send(target, 'card', agent(), { kind: 'json', data: JSON.stringify({ a: 'x'.repeat(COMPONENT_MESSAGE_PAYLOAD_BYTES) }) })).toThrow('component_limit_exceeded')
    // Whitespace counts for the raw cap only: a big but small-when-normalized JSON is refused before parsing.
    const parse = vi.spyOn(JSON, 'parse')
    expect(() => messagePayload({ kind: 'json', data: ' '.repeat(COMPONENT_MESSAGE_RAW_BYTES) + '1' })).toThrow('component_limit_exceeded')
    expect(parse).not.toHaveBeenCalled()
    parse.mockRestore()
    expect(messagePayload({ kind: 'json', data: ' '.repeat(1000) + '{"a": 1}' }).json).toBe('{"a":1}')
    expect(() => s.router.messages.send(target, 'card', agent(), { kind: 'json', data: '{bad' })).toThrow('component_invalid_value')
    expect(() => s.router.messages.send(target, 'card', agent(), { kind: 'json', data: '[1e999]' })).toThrow('component_invalid_value')
    expect(messagePayload({ kind: 'json', data: '['.repeat(32) + ']'.repeat(32) }).bytes).toBe(64)
    expect(() => messagePayload({ kind: 'json', data: '['.repeat(33) + ']'.repeat(33) })).toThrow('component_invalid_value')
    expect(() => messagePayload({ kind: 'binary', data: '' } as never)).toThrow('component_invalid_value')
    // An error's text is a code only, never the payload.
    try { s.router.messages.send(target, 'card', agent(), { kind: 'json', data: '{"secret": "hunter2"' }) } catch (error) { expect((error as Error).message).toBe('component_invalid_value') }
    s.router.close()
  })
  it('limits per (agent, instance), per instance and per agent, refusing without counting and without queueing', async () => {
    const s = setup()
    const one = s.attach(), two = s.attach(), three = s.attach(), four = s.attach()
    for (const target of [one, two, three, four]) await s.call(target, 'on', { event: 'message' })
    for (let i = 0; i < COMPONENT_MESSAGE_PAIR_RATE; i++) s.router.messages.send(one, 'card', agent(1), text('a'))
    expect(() => s.router.messages.send(one, 'card', agent(1), text('a'))).toThrow('component_limit_exceeded')
    // Another agent still reaches the same instance; the same agent still reaches another instance.
    s.router.messages.send(one, 'card', agent(2), text('a'))
    s.router.messages.send(two, 'card', agent(1), text('a'))
    // Per agent across instances (fan-out): 30 in the second.
    for (let i = 0; i < COMPONENT_MESSAGE_PAIR_RATE; i++) s.router.messages.send(three, 'card', agent(1), text('a'))
    for (let i = 0; i < COMPONENT_MESSAGE_AGENT_RATE - 2 * COMPONENT_MESSAGE_PAIR_RATE - 1; i++) s.router.messages.send(four, 'card', agent(1), text('a'))
    expect(() => s.router.messages.send(four, 'card', agent(1), text('a'))).toThrow('component_limit_exceeded')
    expect(s.events(four)).toHaveLength(COMPONENT_MESSAGE_AGENT_RATE - 2 * COMPONENT_MESSAGE_PAIR_RATE - 1)
    s.tick(1000)
    s.router.messages.send(four, 'card', agent(1), text('a'))
    // Per instance: 60 in the second from many agents.
    const busy = s.attach()
    await s.call(busy, 'on', { event: 'message' })
    for (let i = 0; i < COMPONENT_MESSAGE_INSTANCE_RATE; i++) s.router.messages.send(busy, 'card', { agentId: `agent-${Math.floor(i / COMPONENT_MESSAGE_PAIR_RATE)}`, name: 'A', provider: 'claude' }, text('a'))
    expect(() => s.router.messages.send(busy, 'card', agent(9), text('a'))).toThrow('component_limit_exceeded')
    expect(s.events(busy)).toHaveLength(COMPONENT_MESSAGE_INSTANCE_RATE)
    s.router.close()
  })
  it('keeps counter cardinality bounded: refusals create nothing, a full map refuses without evicting, expiry sweeps', async () => {
    const s = setup()
    const target = s.attach()
    await s.call(target, 'on', { event: 'message' })
    // One saturated instance, 2000 distinct agents in the same second: only the admitted ones hold counters.
    let delivered = 0, refused = 0
    for (let i = 0; i < 2000; i++) {
      try { s.router.messages.send(target, 'card', { agentId: `agent-${i}`, name: 'A', provider: 'claude' }, text('a')); delivered++ } catch (error) { expect((error as Error).message).toBe('component_limit_exceeded'); refused++ }
    }
    expect({ delivered, refused }).toEqual({ delivered: COMPONENT_MESSAGE_INSTANCE_RATE, refused: 2000 - COMPONENT_MESSAGE_INSTANCE_RATE })
    expect(s.router.messages.size()).toEqual({ instances: 1, agents: COMPONENT_MESSAGE_INSTANCE_RATE, pairs: COMPONENT_MESSAGE_INSTANCE_RATE })
    s.router.detach(target.instance)
    expect(s.router.messages.size()).toEqual({ instances: 0, agents: COMPONENT_MESSAGE_INSTANCE_RATE, pairs: 0 })
    // Expiry: the agents' windows go at the next sweep (at most a second later).
    s.tick(1000)
    const next = s.attach()
    await s.call(next, 'on', { event: 'message' })
    s.router.messages.send(next, 'card', agent(1), text('a'))
    expect(s.router.messages.size()).toEqual({ instances: 1, agents: 1, pairs: 1 })
    // Full map in one second (many instances, a new agent per message): the next new agent is refused, no live budget is
    // evicted (an agent already counted keeps its window and its limit), and a second later there is room again.
    s.tick(1000)
    const targets: ComponentBinding[] = []
    for (let i = 0; i < Math.ceil((COMPONENT_MESSAGE_COUNTERS + 1) / COMPONENT_MESSAGE_INSTANCE_RATE) + 1; i++) {
      const each = s.attach()
      await s.call(each, 'on', { event: 'message' })
      targets.push(each)
    }
    let n = 0
    const fresh = (each: ComponentBinding) => s.router.messages.send(each, 'card', { agentId: `fill-${n++}`, name: 'A', provider: 'claude' }, text('a'))
    s.router.messages.send(targets[0], 'card', agent(2), text('a'))
    for (let i = 1; i < COMPONENT_MESSAGE_COUNTERS; i++) fresh(targets[Math.floor(i / COMPONENT_MESSAGE_INSTANCE_RATE) + 1])
    expect(s.router.messages.size().agents).toBe(COMPONENT_MESSAGE_COUNTERS)
    expect(() => fresh(targets.at(-1)!)).toThrow('component_limit_exceeded')
    expect(s.router.messages.size().agents).toBe(COMPONENT_MESSAGE_COUNTERS)
    for (let i = 1; i < COMPONENT_MESSAGE_PAIR_RATE; i++) s.router.messages.send(targets[0], 'card', agent(2), text('a'))
    expect(() => s.router.messages.send(targets[0], 'card', agent(2), text('a'))).toThrow('component_limit_exceeded')
    s.tick(1000)
    fresh(targets.at(-1)!)
    expect(s.router.messages.size().agents).toBe(1)
    s.router.close()
  })
  it('detach clears the instance counters and nothing reaches a reloaded card through the old binding', async () => {
    const s = setup()
    const target = s.attach()
    await s.call(target, 'on', { event: 'message' })
    s.router.messages.send(target, 'card', agent(1), text('a'))
    expect(s.router.messages.size()).toMatchObject({ instances: 1, pairs: 1 })
    s.router.detach(target.instance)
    expect(s.router.messages.size()).toMatchObject({ instances: 0, pairs: 0 })
    expect(() => s.router.messages.send(target, 'card', agent(1), text('a'))).toThrow('component_document_changed')
    // A new connection of the same instance id with another generation: the old binding is refused, never redirected,
    // and the listening state starts empty.
    const fresh = s.attach(accepting, 'card', { ...target, generation: 2 })
    expect(() => s.router.messages.send(target, 'card', agent(1), text('a'))).toThrow('component_document_changed')
    expect(() => s.router.messages.send(fresh, 'card', agent(1), text('a'))).toThrow('component_not_listening')
    // A dead connection (alive() false) is no target.
    const dead = binding()
    s.router.attach(dead, accepting, () => {}, () => false)
    expect(() => s.router.messages.status(dead)).toThrow('component_document_changed')
    s.router.close()
  })
  it('a preview is reachable only as a preview, a card only as a card', async () => {
    const s = setup()
    const preview = s.attach(accepting, 'preview')
    const card = s.attach()
    for (const target of [preview, card]) await s.call(target, 'on', { event: 'message' })
    expect(() => s.router.messages.send(preview, 'card', agent(), text('a'))).toThrow('component_document_changed')
    expect(() => s.router.messages.status(preview)).toThrow('component_document_changed')
    expect(() => s.router.messages.send(card, 'preview', agent(), text('a'))).toThrow('component_document_changed')
    s.router.messages.send(preview, 'preview', { agentId: 'preview', name: 'Teste', provider: 'preview' }, text('a'))
    expect(s.events(preview)[0].value.from).toEqual({ agentId: 'preview', name: 'Teste', provider: 'preview' })
    expect(s.events(card)).toEqual([])
    s.router.close()
  })
})

describe('SDK on(message) (v1.3)', () => {
  type BrowserPort = { postMessage: ReturnType<typeof vi.fn>, start: ReturnType<typeof vi.fn>, onmessage?: (event: { data: unknown }) => void }
  type Sdk = { on: (event: string, listener: (value: unknown) => void) => () => void }
  function sdk() {
    let windowMessage!: (event: { source: unknown, data: unknown, ports: BrowserPort[] }) => void
    const parent = { postMessage: vi.fn() }
    const window: { staticcore?: Sdk } = {}
    const console = { error: vi.fn(), log: vi.fn(), info: vi.fn(), warn: vi.fn() }
    runInNewContext(componentSdk, { parent, window, console, crypto: { randomUUID }, TextEncoder, queueMicrotask, addEventListener: (name: string, callback: typeof windowMessage) => { if (name === 'message') windowMessage = callback }, removeEventListener: () => {}, setTimeout, clearTimeout })
    windowMessage({ source: parent, data: { version: 1, kind: 'hello', instance: 'instance', nonce: 'nonce' }, ports: [] })
    const port: BrowserPort = { postMessage: vi.fn(), start: vi.fn() }
    windowMessage({ source: parent, data: { version: 1, kind: 'component:port', instance: 'instance' }, ports: [port] })
    const sent = (event: string) => port.postMessage.mock.calls.map(([message]) => message).filter(message => (message.method === 'on' || message.method === 'off') && message.params.event === event).map(message => message.method)
    const deliver = (value: unknown) => port.onmessage!({ data: { version: 1, kind: 'event', event: 'message', seq: 1, value } })
    return { staticcore: window.staticcore!, sent, deliver, console }
  }
  it('sends on at the first listener and off after the last; a throwing listener goes to console.error only', () => {
    const t = sdk()
    const seen: unknown[] = []
    const stopA = t.staticcore.on('message', () => { throw new Error('boom') })
    const stopB = t.staticcore.on('message', value => seen.push(value))
    expect(t.sent('message')).toEqual(['on'])
    const envelope = { id: 'i', from: agent(), at: 1, payload: { contador: 5 } }
    expect(() => t.deliver(envelope)).not.toThrow()
    expect(seen).toEqual([envelope])
    expect(t.console.error).toHaveBeenCalledTimes(1)
    stopA()
    stopA()
    expect(t.sent('message')).toEqual(['on'])
    stopB()
    expect(t.sent('message')).toEqual(['on', 'off'])
    stopB()
    expect(t.sent('message')).toEqual(['on', 'off'])
    t.staticcore.on('message', () => {})
    expect(t.sent('message')).toEqual(['on', 'off', 'on'])
    expect(() => t.staticcore.on('nope', () => {})).toThrow('component_protocol_invalid')
  })
})
