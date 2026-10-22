import { describe, expect, it } from 'vitest'
import { configureTerminal, migrateLayout, migrateTerminal, withMainData, type LiveCardData } from './card-data'
import type { Layout } from '../../packages/protocol'

const node = (id: string, type: string, data: Record<string, unknown>) => ({ id, type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: id, ...data } })
const ID = '0199a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a2b', OTHER = '7d1c5a52-3f0e-4a8e-9a0c-2b3c4d5e6f70'
const none: LiveCardData = { providerId: () => undefined, agent: () => undefined, command: () => undefined }
const clone = (layout: Layout): Layout => JSON.parse(JSON.stringify(layout))

describe('card data owned by main (L1.3, L4.4)', () => {
  it('ignores what the renderer sends; this run wins over the saved node; a Terminal keeps agent and command', () => {
    const saved: Layout = { nodes: [node('t', 'terminal', { program: 'pwsh', sessionId: 's', agent: { provider: 'claude', providerId: ID }, agentCommand: { provider: 'claude', argv: ['--model', 'opus'] } }), node('n', 'note', {})], edges: [] }
    const planted = clone(saved)
    Object.assign(planted.nodes[0].data, { agent: { provider: 'codex', providerId: OTHER }, agentCommand: { provider: 'codex', argv: ['x'] }, providerId: OTHER })
    Object.assign(planted.nodes[1].data, { agent: { provider: 'codex', providerId: OTHER } })
    expect(withMainData(clone(planted), saved, none).nodes.map(node => node.data)).toEqual(saved.nodes.map(node => node.data))
    const live: LiveCardData = { providerId: () => OTHER, agent: () => ({ provider: 'codex', providerId: OTHER }), command: () => ({ provider: 'codex', argv: ['-m', 'o3'] }) }
    expect(withMainData(clone(planted), saved, live).nodes[0].data).toEqual({ title: 't', program: 'pwsh', sessionId: 's', agent: { provider: 'codex', providerId: OTHER }, agentCommand: { provider: 'codex', argv: ['-m', 'o3'] } })
  })
  it('a legacy card keeps data.providerId; only main turns it into a Terminal', () => {
    const saved: Layout = { nodes: [node('t', 'terminal', { program: 'codex', sessionId: 'old', providerId: ID })], edges: [] }
    expect(withMainData(clone(saved), saved, none).nodes[0].data).toEqual(saved.nodes[0].data)
    const sent = clone(saved)
    sent.nodes[0].data = { ...sent.nodes[0].data, program: 'pwsh', sessionId: 'new' }
    expect(withMainData(sent, saved, none).nodes[0].data).toEqual({ title: 't', program: 'codex', sessionId: 'new', providerId: ID })
  })
  it('a v5 Terminal keeps its program and main fields whatever program or title a save sends', () => {
    const fields = { preset: 'claude', startup: 'claude', autoResume: true, agent: { provider: 'claude', providerId: ID, cwd: CWD } }
    const saved: Layout = { nodes: [node('t', 'terminal', { program: 'pwsh', sessionId: 's', ...fields })], edges: [] }
    const changed = clone(saved)
    changed.nodes[0].data = { title: 't', program: 'codex', sessionId: 's', providerId: OTHER }
    expect(withMainData(changed, saved, none).nodes[0].data).toEqual(saved.nodes[0].data)
    const untitled = clone(saved)
    untitled.nodes[0].data = { title: 'codex', sessionId: 's' }
    expect(withMainData(untitled, saved, none).nodes[0].data).toEqual({ ...saved.nodes[0].data, title: 'codex' })
  })
  it('keeps the saved preset, startup, cwd, autoResume and agent cwd whatever a save sends; a new Terminal is a Shell (§6.1 §1)', () => {
    const options = { preset: 'claude', startup: 'claude --model opus --advisor opus', cwd: 'C:\\outro', autoResume: true }
    const saved: Layout = { nodes: [node('t', 'terminal', { program: 'pwsh', sessionId: 's', ...options, agent: { provider: 'claude', providerId: ID, cwd: CWD } })], edges: [] }
    const planted = clone(saved)
    Object.assign(planted.nodes[0].data, { preset: 'codex', startup: 'calc', autoResume: false, agent: { provider: 'claude', providerId: ID, cwd: 'C:\\x' } })
    delete planted.nodes[0].data.cwd
    planted.nodes.push(node('new', 'terminal', { program: 'pwsh', preset: 'codex', startup: 'calc', cwd: 'C:\\x', autoResume: true }), node('n', 'note', { startup: 'calc' }))
    const result = withMainData(planted, saved, none)
    expect(result.nodes[0].data).toEqual(saved.nodes[0].data)
    expect(result.nodes[1].data).toEqual({ title: 'new', program: 'pwsh', preset: 'shell', startup: '', autoResume: false })
    expect(result.nodes[2].data).toEqual({ title: 'n' })
    // A conversation confirmed in this run carries the cwd its session started in.
    const live: LiveCardData = { ...none, agent: () => ({ provider: 'claude', providerId: OTHER, cwd: 'C:\\novo' }) }
    expect(withMainData(clone(saved), saved, live).nodes[0].data.agent).toEqual({ provider: 'claude', providerId: OTHER, cwd: 'C:\\novo' })
  })
})

const CWD = 'C:\\projetos\\app'
describe('Terminal migration and options (§6.1 §5, card:configure)', () => {
  it('migrates the contract examples, once', () => {
    const legacy = { title: 'Revisor', program: 'claude', sessionId: 'a1b2', providerId: ID }
    expect(migrateTerminal(legacy, CWD)).toEqual({ title: 'Revisor', program: 'pwsh', sessionId: 'a1b2', preset: 'claude', startup: 'claude', autoResume: true, agent: { provider: 'claude', providerId: ID, cwd: CWD } })
    const command = { provider: 'codex', argv: ['--model', 'gpt-5.5', '-c', 'model_reasoning_effort=high'] }
    const remembered = { title: 'Terminal', program: 'pwsh', sessionId: 'c3d4', agent: { provider: 'codex', providerId: ID }, agentCommand: command }
    expect(migrateTerminal(remembered, CWD)).toEqual({ ...remembered, preset: 'codex', startup: 'codex --model gpt-5.5 -c model_reasoning_effort=high', autoResume: true, agent: { provider: 'codex', providerId: ID, cwd: CWD } })
    expect(migrateTerminal({ title: 'Terminal', program: 'pwsh', sessionId: 'e5f6' }, CWD)).toEqual({ title: 'Terminal', program: 'pwsh', sessionId: 'e5f6', preset: 'shell', startup: '', autoResume: false })
    const migrated = migrateTerminal(legacy, CWD)
    expect(migrateTerminal(migrated, 'C:\\outro')).toBe(migrated)
  })
  it('covers the other rows: title as program, no conversation, command of another agent, --advisor kept, unknown program', () => {
    expect(migrateTerminal({ title: 'codex' }, CWD)).toEqual({ title: 'codex', program: 'pwsh', preset: 'codex', startup: 'codex', autoResume: true })
    expect(migrateTerminal({ title: 'x', program: 'codex', providerId: 'bad' }, CWD)).toEqual({ title: 'x', program: 'pwsh', preset: 'codex', startup: 'codex', autoResume: true })
    expect(migrateTerminal({ title: 'x', program: 'pwsh', agent: { provider: 'claude', providerId: ID }, agentCommand: { provider: 'codex', argv: ['-m', 'o3'] } }, CWD)).toMatchObject({ preset: 'claude', startup: 'claude' })
    expect(migrateTerminal({ title: 'x', program: 'pwsh', agentCommand: { provider: 'claude', argv: ['--model', 'opus', '--advisor', 'opus'] } }, CWD)).toEqual({ title: 'x', program: 'pwsh', agentCommand: { provider: 'claude', argv: ['--model', 'opus', '--advisor', 'opus'] }, preset: 'claude', startup: 'claude --model opus --advisor opus', autoResume: true })
    const other = { title: 'x', program: 'bash' }
    expect(migrateTerminal(other, CWD)).toBe(other)
    const layout: Layout = { nodes: [node('t', 'terminal', { program: 'pwsh' }), node('n', 'note', {})], edges: [] }
    const once = migrateLayout(layout, CWD)
    expect(once.changed).toBe(true)
    expect(migrateLayout(once.layout, CWD)).toEqual({ layout: once.layout, changed: false })
  })
  it('configures only an existing Terminal, with a known preset and an existing absolute cwd', () => {
    const presets = [{ id: 'shell' }, { id: 'claude' }], exists = (path: string) => path === 'C:\\outro'
    const layout = (data: Record<string, unknown> = {}): Layout => ({ nodes: [node('0199a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a2b', 'terminal', { program: 'pwsh', preset: 'shell', startup: '', autoResume: false, cwd: 'C:\\velho', ...data }), node(OTHER, 'note', {})], edges: [] })
    const options = { title: 'Claude', preset: 'claude', startup: 'claude --model opus --advisor opus', autoResume: true }
    expect(configureTerminal(layout(), ID, { ...options, cwd: 'C:\\outro' }, presets, exists).nodes[0].data).toEqual({ title: 'Claude', program: 'pwsh', preset: 'claude', startup: 'claude --model opus --advisor opus', autoResume: true, cwd: 'C:\\outro' })
    expect(configureTerminal(layout(), ID, { ...options, cwd: ' ' }, presets, exists).nodes[0].data).not.toHaveProperty('cwd')
    expect(configureTerminal(layout({ preset: 'gone' }), ID, { ...options, preset: 'gone' }, presets, exists).nodes[0].data.preset).toBe('gone')
    expect(() => configureTerminal(layout(), ID, { ...options, preset: 'gone' }, presets, exists)).toThrow('não existe')
    for (const cwd of ['relativo', 'C:\\sumiu']) expect(() => configureTerminal(layout(), ID, { ...options, cwd }, presets, exists)).toThrow('pasta')
    expect(() => configureTerminal(layout(), OTHER, options, presets, exists)).toThrow('inexistente')
    expect(() => configureTerminal(layout({ program: 'codex' }), ID, options, presets, exists)).toThrow('inexistente')
  })
})
