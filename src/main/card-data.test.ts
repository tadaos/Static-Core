import { describe, expect, it } from 'vitest'
import { configureTerminal, migrateLayout, migrateTerminal, migrateTitles, withMainData } from './card-data'
import type { Layout } from '../../packages/protocol'

const node = (id: string, type: string, data: Record<string, unknown>) => ({ id, type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: id, ...data } })
const ID = '0199a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a2b', OTHER = '7d1c5a52-3f0e-4a8e-9a0c-2b3c4d5e6f70'
const clone = (layout: Layout): Layout => JSON.parse(JSON.stringify(layout))

describe('card data owned by main', () => {
  it('a Portal’s url is main’s (§6.3): a save keeps the saved one and cannot plant one', () => {
    const saved: Layout = { nodes: [node('p', 'portal', { url: 'http://localhost:1/a' }), node('q', 'portal', {}), node('n', 'note', {})], edges: [] }
    const planted = clone(saved)
    for (const each of planted.nodes) each.data.url = 'https://evil.example/'
    expect(withMainData(planted, saved).nodes.map(node => node.data.url)).toEqual(['http://localhost:1/a', undefined, undefined])
  })
  it('the session id is main’s: a save keeps the saved one; only main’s own write sets a new one', () => {
    const saved: Layout = { nodes: [node('t', 'terminal', { program: 'pwsh', sessionId: 'current', startup: '', autoRun: false }), node('u', 'terminal', { program: 'pwsh', startup: '', autoRun: false })], edges: [] }
    const stale = clone(saved)
    stale.nodes[0].data.sessionId = 'old'
    stale.nodes[1].data.sessionId = 'planted'
    stale.nodes.push(node('new', 'terminal', { program: 'pwsh', sessionId: 'planted' }))
    expect(withMainData(clone(stale), saved).nodes.map(node => node.data.sessionId)).toEqual(['current', undefined, undefined])
    expect(withMainData(clone(stale), saved, 'layout').nodes.map(node => node.data.sessionId)).toEqual(['old', 'planted', 'planted'])
  })
  it('keeps the saved startup, cwd and autoRun whatever a save sends; a new Terminal is a bare shell; an agent card keeps its folder', () => {
    const options = { startup: 'npm run dev', cwd: 'C:\\outro', autoRun: true }
    const saved: Layout = { nodes: [node('t', 'terminal', { program: 'pwsh', sessionId: 's', ...options })], edges: [] }
    const planted = clone(saved)
    Object.assign(planted.nodes[0].data, { program: 'codex', startup: 'calc', autoRun: false })
    delete planted.nodes[0].data.cwd
    planted.nodes.push(node('new', 'terminal', { startup: 'calc', cwd: 'C:\\x', autoRun: true }), node('a', 'agent', { cwd: 'C:\\copia' }))
    const result = withMainData(planted, saved)
    expect(result.nodes[0].data).toEqual(saved.nodes[0].data)
    expect(result.nodes[1].data).toEqual({ title: 'new', program: 'pwsh', startup: '', autoRun: false })
    expect(result.nodes[2].data).toEqual({ title: 'a', cwd: 'C:\\copia' })
  })
})

describe('Terminal migration and options (§6.1, card:configure)', () => {
  it('opens a card that ran an agent as a plain terminal: its command stays as text, never run at boot', () => {
    const agent = { provider: 'claude', providerId: ID, cwd: 'C:\\p' }
    // What the old version kept of the agent stays, unread.
    expect(migrateTerminal({ title: 'Claude', program: 'pwsh', sessionId: 's', preset: 'claude', startup: 'claude --model opus', cwd: 'C:\\p', autoResume: true, agent }))
      .toEqual({ title: 'Claude', program: 'pwsh', sessionId: 's', startup: 'claude --model opus', cwd: 'C:\\p', autoRun: false, agent })
    for (const data of [{ preset: 'opencode' }, { preset: 'shell', agent }, { preset: 'meu', agentCommand: { provider: 'codex', argv: [] } }])
      expect(migrateTerminal({ title: 'T', program: 'pwsh', startup: 'x', autoResume: true, ...data })).toMatchObject({ startup: 'x', autoRun: false })
    // A terminal that only ran a command keeps running it.
    expect(migrateTerminal({ title: 'T', program: 'pwsh', preset: 'meu', startup: 'npm run dev', autoResume: true })).toEqual({ title: 'T', program: 'pwsh', startup: 'npm run dev', autoRun: true })
    expect(migrateTerminal({ title: 'T', program: 'pwsh', preset: 'shell', startup: '', autoResume: false })).toEqual({ title: 'T', program: 'pwsh', startup: '', autoRun: false })
    // From before v5: the program was the agent itself, sometimes only in the title.
    expect(migrateTerminal({ title: 'Legado', program: 'codex', providerId: ID })).toEqual({ title: 'Legado', program: 'pwsh', providerId: ID, startup: '', autoRun: false })
    expect(migrateTerminal({ title: 'claude' })).toEqual({ title: 'claude', program: 'pwsh', startup: '', autoRun: false })
  })
  it('migrates a layout once, terminals only', () => {
    const layout: Layout = { nodes: [node('t', 'terminal', { program: 'pwsh' }), node('n', 'note', {})], edges: [] }
    const once = migrateLayout(layout)
    expect(once.changed).toBe(true)
    expect(once.layout.nodes[1]).toBe(layout.nodes[1])
    expect(migrateLayout(once.layout)).toEqual({ layout: once.layout, changed: false })
  })
  it('nomes únicos: the boot migration fixes empty and repeated names once', () => {
    const layout: Layout = { nodes: [node('a', 'note', { title: 'A' }), node('b', 'portal', { title: 'a' }), node('c', 'note', { title: 'A #2' }), node('d', 'terminal', { title: 'claude' }), node('e', 'terminal', { title: 'Claude', program: 'pwsh' }), node('f', 'component', { title: '' })], edges: [] }
    const once = migrateTitles(layout)
    expect(once.layout.nodes.map(each => each.data.title)).toEqual(['A', 'a #3', 'A #2', 'claude', 'Claude #2', 'Componente'])
    expect(once.changes.map(change => change.nodeId)).toEqual(['b', 'e', 'f'])
    expect(migrateTitles(once.layout)).toEqual({ layout: once.layout, changes: [] })
  })
  it('nomes únicos: configure refuses another card’s name (any case), its own in another case is fine', () => {
    const layout: Layout = { nodes: [node(ID, 'terminal', { title: 'T', program: 'pwsh', startup: '', autoRun: false }), node(OTHER, 'note', { title: 'Nota' })], edges: [] }
    const options = { title: 'nota', startup: '', autoRun: false }
    expect(() => configureTerminal(clone(layout), ID, options, () => true)).toThrow('Já existe outro card chamado "nota"')
    expect(configureTerminal(clone(layout), ID, { ...options, title: ' t ' }, () => true).nodes[0].data.title).toBe('t')
  })
  it('configures only an existing Terminal, with an existing absolute cwd', () => {
    const exists = (path: string) => path === 'C:\\outro'
    const layout = (): Layout => ({ nodes: [node(ID, 'terminal', { program: 'pwsh', startup: '', autoRun: false, cwd: 'C:\\velho' }), node(OTHER, 'note', {})], edges: [] })
    const options = { title: 'Servidor', startup: 'npm run dev', autoRun: true }
    expect(configureTerminal(layout(), ID, { ...options, cwd: 'C:\\outro' }, exists).nodes[0].data).toEqual({ title: 'Servidor', program: 'pwsh', startup: 'npm run dev', autoRun: true, cwd: 'C:\\outro' })
    expect(configureTerminal(layout(), ID, { ...options, cwd: ' ' }, exists).nodes[0].data).not.toHaveProperty('cwd')
    for (const cwd of ['relativo', 'C:\\sumiu']) expect(() => configureTerminal(layout(), ID, { ...options, cwd }, exists)).toThrow('pasta')
    expect(() => configureTerminal(layout(), OTHER, options, exists)).toThrow('inexistente')
  })
})
