import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { COMPONENT_EXPOSED_VIEW_BYTES, COMPONENT_MESSAGE_SEEN_BYTES, COMPONENT_MESSAGE_SEEN_LIMIT, ComponentBinding, ComponentManifest, type ComponentCardSummary, type ComponentExposedView, type ComponentMessagesSeen } from '../../../packages/protocol/components'
import { Store } from '../store'
import { ComponentCardSummaries, ComponentMessageFeed, ExposedCardWatch, cardSummary, exposedKeys, exposedReaders, exposedText, throttled } from './exposed-view'
import { ComponentExposed } from './exposed'
import { acceptSummary, addSeen, ago, bytesLabel, cardIndicators, messageStatusLabel, messagesLabel, nodeSummary } from '../../renderer/menus/component-exposed'

describe('exposed view (plan decision 8)', () => {
  it('shows a value as pretty JSON text, cut at 4 KiB on a character boundary', () => {
    expect(exposedText({ a: [1, '<b>x</b>'] })).toEqual({ text: '{\n  "a": [\n    1,\n    "<b>x</b>"\n  ]\n}', truncated: false })
    const small = exposedText('a'.repeat(COMPONENT_EXPOSED_VIEW_BYTES - 2))
    expect(small).toEqual({ text: `"${'a'.repeat(COMPONENT_EXPOSED_VIEW_BYTES - 2)}"`, truncated: false })
    // Multi-byte characters straddling the cut are dropped whole, never split into U+FFFD.
    const cut = exposedText('é'.repeat(COMPONENT_EXPOSED_VIEW_BYTES))
    expect(cut.truncated).toBe(true)
    expect(Buffer.byteLength(cut.text)).toBeLessThanOrEqual(COMPONENT_EXPOSED_VIEW_BYTES)
    expect(cut.text).not.toContain('�')
    expect(cut.text.startsWith('"éé')).toBe(true)
  })
  it('lists the declared keys first (not set when absent), then the undeclared ones', () => {
    const keys = exposedKeys([{ key: 'contador', label: 'Cliques', description: 'n' }, { key: 'saudacao', label: 'Saudação' }], {
      values: { extra: { value: true, bytes: 4, updatedAt: 5, revision: 2 }, contador: { value: 3, bytes: 1, updatedAt: 4, revision: 1 } }
    })
    expect(keys).toEqual([
      { key: 'contador', label: 'Cliques', description: 'n', declared: true, bytes: 1, updatedAt: 4, value: '3', truncated: false },
      { key: 'saudacao', label: 'Saudação', description: null, declared: true, bytes: null, updatedAt: null, value: null, truncated: false },
      { key: 'extra', label: null, description: null, declared: false, bytes: 4, updatedAt: 5, value: 'true', truncated: false }
    ])
    // JSON null is a value, not "not set".
    expect(exposedKeys([], { values: { nulo: { value: null, bytes: 4, updatedAt: 1, revision: 1 } } })[0].value).toBe('null')
  })
  it('throttles to one run per interval, the last change always delivered', () => {
    let now = 0
    const timers: { at: number, run: () => void }[] = []
    const run = vi.fn()
    const push = throttled(run, 500, {
      now: () => now,
      setTimeout: ((callback: () => void, wait: number) => { timers.push({ at: now + wait, run: callback }); return timers.length as unknown as ReturnType<typeof setTimeout> }) as unknown as typeof setTimeout,
      clearTimeout: (() => { timers.length = 0 }) as unknown as typeof clearTimeout
    })
    push.trigger()
    expect(run).toHaveBeenCalledTimes(1)
    now = 100; push.trigger(); push.trigger(); push.trigger()
    expect(run).toHaveBeenCalledTimes(1)
    expect(timers).toHaveLength(1)
    expect(timers[0].at).toBe(500)
    now = 500; timers.shift()!.run()
    expect(run).toHaveBeenCalledTimes(2)
    now = 1200; push.trigger()
    expect(run).toHaveBeenCalledTimes(3)
    // Cancelled (the dialog closed): the pending run never happens.
    now = 1300; push.trigger(); push.cancel()
    expect(timers).toHaveLength(0)
    expect(run).toHaveBeenCalledTimes(3)
  })
  it('the watched dialog follows Quem lê on layout saves (edge removed, added, renamed) with no new expose', () => {
    const store = new Store(':memory:')
    const workspace = store.create('P', 'C:\\'), other = store.create('Q', 'C:\\')
    const component = randomUUID(), terminal = randomUUID(), loose = randomUUID()
    const node = (id: string, type: string, title: string) => ({ id, type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title } })
    const layout = (edges: { id: string, source: string, target: string }[], name = 'Codex') => ({ nodes: [node(component, 'component', 'Olá'), node(terminal, 'terminal', name), node(loose, 'terminal', 'Solto')], edges })
    const edge = { id: randomUUID(), source: terminal, target: component }
    store.saveLayout(workspace.id, layout([edge]))
    let now = 0
    const timers: (() => void)[] = []
    const sent: ComponentExposedView[] = []
    const view = vi.fn((target: { workspaceId: string, nodeId: string }): ComponentExposedView => ({
      ...target, instance: null, revision: 0, readers: exposedReaders(store.workspace(target.workspaceId).layout, target.nodeId), keys: [], messages: null
    }))
    const watch = new ExposedCardWatch({ view, send: next => sent.push(next), timers: {
      now: () => now,
      setTimeout: ((callback: () => void) => { timers.push(callback); return timers.length as unknown as ReturnType<typeof setTimeout> }) as unknown as typeof setTimeout,
      clearTimeout: (() => { timers.length = 0 }) as unknown as typeof clearTimeout
    } })
    const stop = store.onLayoutSaved(id => watch.layoutSaved(id))
    // Not watched: a save sends nothing.
    store.saveLayout(workspace.id, layout([edge]))
    expect(sent).toHaveLength(0)
    expect(watch.get({ workspaceId: workspace.id, nodeId: component }).readers).toEqual([{ nodeId: terminal, title: 'Codex' }])
    // The edge removed by any writer: the next view says nobody reads, without the component publishing.
    store.saveLayout(workspace.id, layout([]))
    expect(sent.at(-1)!.readers).toEqual([])
    // Added back and renamed within the same half second: one trailing view with the newest layout.
    now = 100
    store.saveLayout(workspace.id, layout([edge]))
    store.saveLayout(workspace.id, layout([edge], 'Codex 2'))
    expect(sent).toHaveLength(1)
    now = 500; timers.shift()!()
    expect(sent).toHaveLength(2)
    expect(sent.at(-1)!.readers).toEqual([{ nodeId: terminal, title: 'Codex 2' }])
    // Another workspace's save, another node's exposed change, a preview: nothing.
    now = 2000
    store.saveLayout(other.id, { nodes: [], edges: [] })
    watch.exposedChanged({ workspaceId: workspace.id, nodeId: loose }, 'card')
    watch.exposedChanged({ workspaceId: workspace.id, nodeId: component }, 'preview')
    expect(sent).toHaveLength(2)
    // This node's exposed change does send.
    watch.exposedChanged({ workspaceId: workspace.id, nodeId: component }, 'card')
    expect(sent).toHaveLength(3)
    // Unwatched (the dialog closed): saves go quiet again.
    now = 4000
    watch.unwatch()
    store.saveLayout(workspace.id, layout([]))
    expect(sent).toHaveLength(3)
    stop()
    store.db.close()
  })
  it('labels age and size', () => {
    expect(ago(null, 0)).toBe('—')
    expect(ago(1000, 3000)).toBe('agora')
    expect(ago(0, 12_000)).toBe('há 12 s')
    expect(ago(0, 125_000)).toBe('há 2 min')
    expect(ago(0, 7_300_000)).toBe('há 2 h')
    expect(bytesLabel(null)).toBe('—')
    expect(bytesLabel(12)).toBe('12 B')
    expect(bytesLabel(1536)).toBe('1.5 KiB')
    expect(bytesLabel(65536)).toBe('64 KiB')
  })
  it('the Olá template declares contador and saudacao and exposes them only on events', () => {
    const root = join(process.cwd(), 'components', 'hello')
    const manifest = ComponentManifest.parse(JSON.parse(readFileSync(join(root, 'component.json'), 'utf8')))
    expect(manifest.exposes?.map(expose => expose.key)).toEqual(['contador', 'saudacao'])
    const script = readFileSync(join(root, 'hello.js'), 'utf8')
    expect(script).toContain("publicar('contador', cliques)")
    expect(script).toContain("publicar('saudacao'")
    expect(readFileSync(join(root, 'index.html'), 'utf8')).toContain('id="add"')
  })
  it('the Olá template declares messages and shows them only as text; only a finite contador moves the counter', () => {
    const root = join(process.cwd(), 'components', 'hello')
    const manifest = ComponentManifest.parse(JSON.parse(readFileSync(join(root, 'component.json'), 'utf8')))
    expect(manifest.messages?.description).toContain('contador')
    const script = readFileSync(join(root, 'hello.js'), 'utf8')
    expect(script).toContain("staticcore.on('message'")
    expect(script).toContain('Number.isFinite(payload.contador)')
    expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/)
    expect(script).toContain("$('message-text').textContent")
    expect(readFileSync(join(root, 'index.html'), 'utf8')).toContain('id="message-text"')
  })
})

describe('card indicator summary (acabamentos A1)', () => {
  const fakeTimers = (clock: { now: number }, timers: (() => void)[]) => ({
    now: () => clock.now,
    setTimeout: ((callback: () => void) => { timers.push(callback); return timers.length as unknown as ReturnType<typeof setTimeout> }) as unknown as typeof setTimeout,
    clearTimeout: (() => { timers.length = 0 }) as unknown as typeof clearTimeout
  })
  it('counts values, readers and listening per component node, never names or values', () => {
    const store = new Store(':memory:')
    const workspace = store.create('P', 'C:\\')
    const component = randomUUID(), idle = randomUUID(), a = randomUUID(), b = randomUUID(), note = randomUUID()
    const node = (id: string, type: string, title: string) => ({ id, type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title } })
    store.saveLayout(workspace.id, {
      nodes: [node(component, 'component', 'Olá'), node(idle, 'component', 'Parado'), node(a, 'terminal', 'Codex'), node(b, 'terminal', 'Claude'), node(note, 'note', 'Nota')],
      edges: [{ id: randomUUID(), source: a, target: component }, { id: randomUUID(), source: component, target: b }, { id: randomUUID(), source: note, target: idle }]
    })
    const exposed = new ComponentExposed({})
    const binding = ComponentBinding.parse({ workspaceId: workspace.id, nodeId: component, componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    exposed.open(binding, 'card')
    exposed.expose(binding, 'segredo', { senha: 'xyz-senha' })
    exposed.expose(binding, 'contador', 3)
    const live = (nodeId: string) => nodeId === component ? { keyCount: exposed.count(binding.instance)!.keys, listening: true } : undefined
    const summary = cardSummary(workspace.id, store.workspace(workspace.id).layout, live)
    expect(summary).toEqual({ workspaceId: workspace.id, nodes: { [component]: { keyCount: 2, readerCount: 2, listening: true }, [idle]: { keyCount: 0, readerCount: 0, listening: false } } })
    const text = JSON.stringify(summary)
    for (const leak of ['segredo', 'contador', 'xyz-senha', 'Codex', 'Claude', 'Olá', a, b]) expect(text).not.toContain(leak)
    // Closed (the instance removed): counted as none.
    exposed.close(binding.instance)
    expect(exposed.count(binding.instance)).toBeUndefined()
    store.db.close()
  })
  it('snapshots on activate, then broadcasts the active workspace only, throttled, recomputed on layout and instance changes', () => {
    const store = new Store(':memory:')
    const workspace = store.create('P', 'C:\\'), other = store.create('Q', 'C:\\')
    const component = randomUUID(), terminal = randomUUID()
    const node = (id: string, type: string) => ({ id, type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'x' } })
    const edge = { id: randomUUID(), source: terminal, target: component }
    const layout = (edges: typeof edge[]) => ({ nodes: [node(component, 'component'), node(terminal, 'terminal')], edges })
    store.saveLayout(workspace.id, layout([edge]))
    const state = { keys: 1, listening: false, present: true }
    const clock = { now: 0 }, timers: (() => void)[] = []
    const sent: ComponentCardSummary[] = []
    const summaries = new ComponentCardSummaries({
      summary: id => cardSummary(id, store.workspace(id).layout, () => state.present ? { keyCount: state.keys, listening: state.listening } : undefined),
      send: next => sent.push(next), timers: fakeTimers(clock, timers)
    })
    const stop = store.onLayoutSaved(id => summaries.changed(id))
    // Nothing active: nothing goes out.
    store.saveLayout(workspace.id, layout([edge]))
    expect(sent).toHaveLength(0)
    // Activation answers the full snapshot.
    expect(summaries.activate(workspace.id)).toEqual({ workspaceId: workspace.id, nodes: { [component]: { keyCount: 1, readerCount: 1, listening: false } } })
    // The edge removed: the whole map again, with no reader.
    store.saveLayout(workspace.id, layout([]))
    expect(sent.at(-1)!.nodes[component]).toEqual({ keyCount: 1, readerCount: 0, listening: false })
    // Listener and expose within the half second: one trailing map with the newest state.
    clock.now = 100
    state.listening = true; summaries.instanceChanged({ workspaceId: workspace.id }, 'card')
    state.keys = 3; summaries.instanceChanged({ workspaceId: workspace.id }, 'card')
    expect(sent).toHaveLength(1)
    clock.now = 500; timers.shift()!()
    expect(sent).toHaveLength(2)
    expect(sent.at(-1)!.nodes[component]).toEqual({ keyCount: 3, readerCount: 0, listening: true })
    // The instance removed: counted as none.
    clock.now = 2000
    state.present = false; summaries.instanceChanged({ workspaceId: workspace.id }, 'card')
    expect(sent.at(-1)!.nodes[component]).toEqual({ keyCount: 0, readerCount: 0, listening: false })
    // A preview, another workspace: nothing.
    clock.now = 4000
    summaries.instanceChanged({ workspaceId: workspace.id }, 'preview')
    summaries.instanceChanged({ workspaceId: other.id }, 'card')
    store.saveLayout(other.id, { nodes: [], edges: [] })
    expect(sent).toHaveLength(3)
    // Switching: a pending push of the old workspace is dropped and the new one's changes go out.
    clock.now = 4100
    summaries.changed(workspace.id); summaries.changed(workspace.id)
    expect(sent).toHaveLength(4)
    expect(timers).toHaveLength(1)
    expect(summaries.activate(other.id)).toEqual({ workspaceId: other.id, nodes: {} })
    expect(timers).toHaveLength(0)
    summaries.changed(workspace.id)
    expect(sent).toHaveLength(4)
    clock.now = 6000
    summaries.changed(other.id)
    expect(sent).toHaveLength(5)
    expect(sent.at(-1)!.workspaceId).toBe(other.id)
    // None active (null), then closed: quiet.
    expect(summaries.activate(null)).toBeNull()
    clock.now = 8000
    summaries.changed(other.id)
    expect(sent).toHaveLength(5)
    summaries.activate(workspace.id); summaries.close()
    clock.now = 10000
    summaries.changed(workspace.id)
    expect(sent).toHaveLength(5)
    // A workspace that cannot be read throws on activate and leaves nothing active.
    expect(() => summaries.activate(randomUUID())).toThrow()
    summaries.changed(workspace.id)
    expect(sent).toHaveLength(5)
    stop()
    store.db.close()
  })
  it('renderer: indicators by decision 2 and the summary kept only for the active workspace', () => {
    expect(cardIndicators(undefined)).toEqual({ exposed: null, messages: null })
    // No edge: nothing, even with values and a listener.
    expect(cardIndicators({ keyCount: 3, readerCount: 0, listening: true })).toEqual({ exposed: null, messages: null })
    expect(cardIndicators({ keyCount: 3, readerCount: 2, listening: true })).toEqual({ exposed: '3 valores expostos a 2 agentes', messages: 'Recebe mensagens de agentes conectados' })
    expect(cardIndicators({ keyCount: 1, readerCount: 1, listening: false })).toEqual({ exposed: '1 valor exposto a 1 agente', messages: null })
    expect(cardIndicators({ keyCount: 0, readerCount: 1, listening: true })).toEqual({ exposed: null, messages: 'Recebe mensagens de agentes conectados' })
    const p = randomUUID(), q = randomUUID(), n = randomUUID()
    const ofP = { workspaceId: p, nodes: { [n]: { keyCount: 1, readerCount: 1, listening: false } } }, ofQ = { workspaceId: q, nodes: {} }
    expect(acceptSummary(null, ofP, p)).toBe(ofP)
    // A late one of another workspace is dropped; the kept one stays.
    expect(acceptSummary(ofP, ofQ, p)).toBe(ofP)
    // Switched to q: p's is dropped until q's arrives.
    expect(acceptSummary(ofP, null, q)).toBeNull()
    expect(acceptSummary(ofP, ofQ, q)).toBe(ofQ)
    expect(nodeSummary(ofP, p, n)).toEqual({ keyCount: 1, readerCount: 1, listening: false })
    expect(nodeSummary(ofP, q, n)).toBeUndefined()
    expect(nodeSummary(ofP, p, 'constructor')).toBeUndefined()
  })
})

describe('Mensagens recebidas (plan decision 7)', () => {
  const workspaceId = randomUUID(), nodeId = randomUUID(), other = randomUUID()
  const from = { agentId: 'a1', name: 'Codex', provider: 'codex' }
  const feed = () => {
    let now = 0
    const timers: (() => void)[] = []
    const sent: ComponentMessagesSeen[] = []
    const value = new ComponentMessageFeed({ send: seen => sent.push(seen), now: () => 42, timers: {
      now: () => now,
      setTimeout: ((callback: () => void) => { timers.push(callback); return timers.length as unknown as ReturnType<typeof setTimeout> }) as unknown as typeof setTimeout,
      clearTimeout: (() => { timers.length = 0 }) as unknown as typeof clearTimeout
    } })
    return { value, sent, timers, tick: (at: number) => { now = at } }
  }
  it('keeps and sends nothing while nothing is watched, and only the watched node afterwards', () => {
    const { value, sent } = feed()
    value.record({ workspaceId, nodeId }, from, { kind: 'text', data: 'oi' }, { status: 'delivered' })
    expect(sent).toHaveLength(0)
    value.watch({ workspaceId, nodeId })
    value.record({ workspaceId, nodeId: other }, from, { kind: 'text', data: 'outro' }, { status: 'delivered' })
    expect(sent).toHaveLength(0)
    value.record({ workspaceId, nodeId }, from, { kind: 'json', data: '{"contador":5}' }, { status: 'delivered' })
    expect(sent).toEqual([{ workspaceId, nodeId, items: [{ agent: { name: 'Codex', provider: 'codex' }, at: 42, kind: 'json', payload: '{"contador":5}', truncated: false, status: 'delivered' }] }])
    // No agentId leaves main: only the labels (structurally, so no random UUID can collide).
    expect(Object.keys(sent[0].items[0].agent).sort()).toEqual(['name', 'provider'])
    expect(Object.keys(sent[0].items[0])).not.toContain('agentId')
  })
  it('cuts the payload at 1 KiB before keeping it, records refusals with their code, keeps the last 20, throttles', () => {
    const { value, sent, timers, tick } = feed()
    value.watch({ workspaceId, nodeId })
    value.record({ workspaceId, nodeId }, from, { kind: 'text', data: 'é'.repeat(COMPONENT_MESSAGE_SEEN_BYTES) }, { status: 'refused', reason: 'component_not_listening' })
    const first = sent[0].items[0]
    expect(first.truncated).toBe(true)
    expect(Buffer.byteLength(first.payload)).toBeLessThanOrEqual(COMPONENT_MESSAGE_SEEN_BYTES)
    expect(first.payload).not.toContain('�')
    expect(first).toMatchObject({ status: 'refused', reason: 'component_not_listening' })
    tick(100)
    for (let at = 0; at < COMPONENT_MESSAGE_SEEN_LIMIT + 5; at++) value.record({ workspaceId, nodeId }, from, { kind: 'text', data: `m${at}` }, { status: 'delivered' })
    expect(sent).toHaveLength(1)
    tick(500); timers.shift()!()
    expect(sent[1].items).toHaveLength(COMPONENT_MESSAGE_SEEN_LIMIT)
    expect(sent[1].items[0].payload).toBe('m5')
    expect(addSeen(addSeen([], sent[0].items), sent[1].items).map(item => item.payload).slice(0, 2)).toEqual([`m${COMPONENT_MESSAGE_SEEN_LIMIT + 4}`, `m${COMPONENT_MESSAGE_SEEN_LIMIT + 3}`])
    expect(addSeen(sent[0].items, sent[1].items)).toHaveLength(COMPONENT_MESSAGE_SEEN_LIMIT)
  })
  it('unwatch drops what was pending, and a late unwatch of another node keeps the current watch', () => {
    const { value, sent, timers, tick } = feed()
    value.watch({ workspaceId, nodeId })
    value.record({ workspaceId, nodeId }, from, { kind: 'text', data: 'a' }, { status: 'delivered' })
    tick(100)
    value.record({ workspaceId, nodeId }, from, { kind: 'text', data: 'b' }, { status: 'delivered' })
    value.unwatch({ workspaceId, nodeId: other })
    value.unwatch({ workspaceId, nodeId })
    expect(timers).toHaveLength(0)
    value.record({ workspaceId, nodeId }, from, { kind: 'text', data: 'c' }, { status: 'delivered' })
    expect(sent).toHaveLength(1)
    // Watching another node drops the previous one's pending.
    value.watch({ workspaceId, nodeId })
    tick(2000)
    value.record({ workspaceId, nodeId }, from, { kind: 'text', data: 'd' }, { status: 'delivered' })
    value.watch({ workspaceId, nodeId: other })
    value.unwatch({ workspaceId, nodeId })
    value.record({ workspaceId, nodeId: other }, from, { kind: 'text', data: 'e' }, { status: 'delivered' })
    tick(2500); timers.shift()!()
    expect(sent.at(-1)).toMatchObject({ nodeId: other, items: [{ payload: 'e' }] })
    expect(sent.flatMap(each => each.items.map(item => item.payload))).toEqual(['a', 'd', 'e'])
  })
  it('labels the status and the refusal in the user’s words', () => {
    expect(messageStatusLabel({ status: 'delivered' })).toBe('entregue')
    expect(messageStatusLabel({ status: 'refused', reason: 'component_limit_exceeded' })).toBe('recusado: limite de mensagens ou de tamanho')
    expect(messageStatusLabel({ status: 'refused', reason: 'component_x' })).toBe('recusado: falhou')
    expect(messagesLabel(null)).toContain('não está ativa')
    expect(messagesLabel({ accepted: false, listening: false })).toContain('Não aceita')
    expect(messagesLabel({ accepted: true, listening: true })).toBe('Aceita mensagens e está recebendo')
    expect(messagesLabel({ accepted: true, listening: false })).toContain('não está recebendo')
  })
})
