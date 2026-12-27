import { expect, it } from 'vitest'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { serveMcp } from './mcp'
import { RpcApplicationError } from './errors'
import type { RpcCall } from './client'

const credentials = { pipe: '\\\\.\\pipe\\stcore-test', sessionId: '00000000-0000-4000-8000-000000000000', generation: 1, token: 'a'.repeat(64) }
// A fake app behind the pipe, and an MCP client on the server's stdio.
function client(app: (method: string, params: any) => unknown, clientName = 'claude-code') {
  const calls: [string, any][] = []
  const call: RpcCall = async <T,>(_: unknown, method: string, params: unknown) => { calls.push([method, params]); return await app(method, params) as T }
  let time = 0
  const input = new PassThrough(), output = new PassThrough()
  const served = serveMcp({ input, output, credentials, call, now: () => time, sleep: async ms => { time += ms } })
  const answers = new Map<number, (value: any) => void>()
  createInterface({ input: output }).on('line', line => { const message = JSON.parse(line); answers.get(message.id)?.(message) })
  let next = 0
  const request = (method: string, params?: unknown) => new Promise<any>(resolve => { const id = ++next; answers.set(id, resolve); input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
  const tool = async (name: string, args: unknown) => (await request('tools/call', { name, arguments: args })).result
  const ready = request('initialize', { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: clientName, version: '1' } })
  return { calls, request, tool, ready, close: async () => { input.end(); await served } }
}

it('lists the limits agents need before calling tools', async () => {
  const c = client(() => [])
  await c.ready
  const { tools } = (await c.request('tools/list')).result
  await c.close()
  const description = (name: string) => tools.find((tool: { name: string }) => tool.name === name)?.description
  for (const limit of ['16 KiB', '10/s per agent and card', '60/s per card', '30/s per agent']) {
    expect(description('component_send')).toContain(limit)
  }
  expect(description('component_read')).toContain('8 KiB')
  for (const name of ['note_create', 'note_write', 'note_edit']) expect(description(name)).toContain('65,536')
  expect(description('file_read')).toContain('64 KiB')
  expect(description('file_read')).toContain('cursor')
  expect(description('ask')).toContain('while the user is typing')
})

it('answers the MCP handshake and refuses unknown methods, tools and bad arguments', async () => {
  const c = client(() => [])
  expect((await c.ready).result.protocolVersion).toBe('2025-06-18')
  expect((await c.request('resources/list')).error).toMatchObject({ code: -32601 })
  expect((await c.request('tools/call', { name: 'nope', arguments: {} })).error).toMatchObject({ code: -32602 })
  const bad = await c.tool('note_read', { note: '--name' })
  expect(bad.isError).toBe(true); expect(bad.content[0].text).toContain('Invalid arguments for note_read')
  expect((await c.tool('component_send', { component: 'Quadro', text: 'a', data: '{}' })).isError).toBe(true)
  expect(c.calls).toEqual([])
  await c.close()
})

it('runs a command in a terminal and returns the screen once the shell is back at its prompt', async () => {
  let reads = 0, atPrompt = true
  const c = client((method, params) => {
    if (method === 'send') return { atPrompt, promptRevision: 4 }
    if (method === 'check') return { lines: [`leitura ${++reads}`, ''], exited: false, promptRevision: reads < 3 ? 4 : 5 }
    throw new Error('unexpected')
  })
  await c.ready
  expect(await c.tool('ask', { target: 'Servidor', text: 'npm test\r\n' })).toEqual({ content: [{ type: 'text', text: 'leitura 3' }] })
  expect(c.calls[0]).toEqual(['send', { target: 'Servidor', text: 'npm test' }])
  // Still running when the wait ends: the command goes on, sent once.
  reads = -1000
  const open = await c.tool('ask', { target: 'Servidor', text: 'npm run dev', wait_seconds: 2 })
  expect(open.isError).toBeUndefined()
  expect(open.content[0].text).toMatch(/^Still running after 2 s; .*Do not send it again: call check[^\n]*\nleitura -/)
  expect(c.calls.filter(([method]) => method === 'send')).toHaveLength(2)
  // A program was running there: nothing says when it is done.
  atPrompt = false
  expect((await c.tool('ask', { target: 'Servidor', text: 'q' })).content[0].text).toContain('A program is running in that terminal and got the text')
  expect((await c.tool('send', { target: 'Servidor', text: '' })).content[0].text).toContain('typed into the program')
  expect(c.calls.at(-1)).toEqual(['send', { target: 'Servidor', text: '' }])
  expect((await c.tool('status', { request_id: 'request-0001' }))).toBeUndefined()
  await c.close()
})

it('caps the wait under Codex, whose MCP tools time out at 60 s, and never types a command twice when a read fails', async () => {
  let fails = false
  const c = client(method => { if (method === 'send') return { atPrompt: true, promptRevision: 1 }; if (fails) throw new Error('caiu'); return { lines: ['x'], promptRevision: 1 } }, 'codex-mcp-client')
  await c.ready
  expect((await c.tool('ask', { target: 'S', text: 'x', wait_seconds: 600 })).content[0].text).toContain('after 55 s')
  fails = true
  const failed = await c.tool('ask', { target: 'S', text: 'x' })
  expect(failed.isError).toBe(true); expect(failed.content[0].text).toContain('The command was entered, but the screen could not be read (caiu)')
  await c.close()
})

it('turns app refusals into tool errors with the same message, and screenshots into images', async () => {
  const binding = { workspaceId: 'w', portalId: '11111111-1111-4111-8111-111111111111', instance: '22222222-2222-4222-8222-222222222222', generation: 3 }
  const c = client((method, params) => {
    if (method === 'check') throw new RpcApplicationError('Agente não está conectado a Codex. Peça ao usuário para ligar os dois cards no canvas.')
    if (method === 'list') return [{ id: 'self', self: true, title: 'Agente', type: 'agent' }, { id: binding.portalId, nodeId: binding.portalId, title: 'Site', type: 'portal', state: 'available', binding }]
    if (method === 'portal.command' && params.operation.command === 'screenshot') return { ok: true, binding, data: { format: 'png', data: 'iVBORw0KGgo=', width: 10, height: 20 } }
    if (method === 'portal.command') return { ok: false, binding, code: 'portal_dialog_open', mayHaveActed: false, dialog: { type: 'alert', message: 'oi', defaultPrompt: '' } }
    throw new Error('unexpected')
  })
  await c.ready
  expect(await c.tool('check', { target: 'Codex' })).toEqual({ isError: true, content: [{ type: 'text', text: 'stcore check: Agente não está conectado a Codex. Peça ao usuário para ligar os dois cards no canvas.' }] })
  expect((await c.tool('portal_screenshot', { portal: 'Site' })).content[0]).toEqual({ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' })
  expect(c.calls.at(-1)).toEqual(['portal.command', { portalId: binding.portalId, instance: binding.instance, generation: 3, operation: { command: 'screenshot', format: 'png' } }])
  const clicked = await c.tool('portal_click', { portal: 'Site', x: 5, y: 6 })
  expect(clicked.isError).toBe(true); expect(clicked.content[0].text).toContain('portal_dialog_open')
  expect(c.calls.at(-1)?.[1].operation).toEqual({ command: 'click', point: { x: 5, y: 6 } })
  expect((await c.tool('portal_read', { portal: 'Outro' })).content[0].text).toContain('No connected Portal "Outro"')
  await c.close()
})

it('opens a document in a File card, and a refusal is a tool error with its hint', async () => {
  const file = { nodeId: 'n', title: 'ata.docx', format: 'docx', status: 'capturing', revision: null }
  const c = client((_, params) => params.path === 'ata.docx' ? { ok: true, untrusted: true, file, created: true } : { ok: false, untrusted: true, error: 'file_outside_project', hint: 'Only files inside' })
  await c.ready
  expect(JSON.parse((await c.tool('file_open', { path: 'ata.docx' })).content[0].text)).toMatchObject({ file, created: true })
  expect(c.calls).toEqual([['file.open', { path: 'ata.docx' }]])
  const refused = await c.tool('file_open', { path: '../x.docx' })
  expect(refused.isError).toBe(true); expect(refused.content[0].text).toContain('Only files inside')
  expect((await c.tool('file_open', { path: '' })).isError).toBe(true)
  const { tools } = (await c.request('tools/list')).result
  expect(tools.find((tool: { name: string }) => tool.name === 'show').description).toContain('file_open')
  await c.close()
})

it('shows files in a showcase, with what went in and what did not', async () => {
  const c = client(method => {
    if (method === 'list') return [{ self: true, title: 'Ana', type: 'agent' }, { title: 'Landing', type: 'showcase', items: 2, chosen: { title: 'A', path: 'C:\\p\\a.html' } }]
    return { name: 'Landing', nodeId: 'n', created: true, total: 1, items: [{ path: 'C:\\p\\a.html', id: 'i', title: 'A', kind: 'html' }, { path: 'x', error: 'File not found' }] }
  })
  await c.ready
  const input = { name: 'Landing', items: [{ path: 'a.html', title: 'A\tb', note: 'uma\nduas' }, { path: 'x' }], mode: 'append' }
  expect((await c.tool('show', input)).content[0].text).toBe('Created showcase "Landing", now with 1 item. Use this exact name to update it.\n- "A" (html)\n- NOT shown: "x": File not found')
  expect(c.calls).toEqual([['showcase.show', input]])
  expect((await c.tool('show', { items: [] })).isError).toBe(true)
  expect((await c.tool('show', { items: Array(25).fill({ path: 'a' }) })).isError).toBe(true)
  expect(c.calls).toHaveLength(1)
  expect((await c.tool('list', {})).content[0].text).toContain('  - name: "Landing"; items: 2; chosen by the user: "A" (C:\\p\\a.html)')
  expect((await c.ready).result.instructions).toContain('with show')
  await c.close()
})

it.each(['running', 'waiting', 'failed', 'completed', 'interrupted', 'cancelled'])('reports the immediate %s state for both agent tools', async state => {
  const agent = 'ana-1--sub-1'
  const result = state === 'failed' ? 'Not logged in' : 'Review complete'
  const c = client(() => ({ agent, provider: 'codex', state, task: 'review', result: result + ' '.repeat(5000) + 'tail' }))
  await c.ready
  for (const reply of [await c.tool('agent_spawn', { provider: 'codex', task: 'review' }), await c.tool('agent_ask', { agent, text: 'review' })]) {
    const message = reply.content[0].text
    if (state === 'running') {
      expect(message).toMatch(/is working on it.*task_result/)
      continue
    }
    expect(message).not.toMatch(/is working on it|task_result/)
    expect(message).toContain(state)
    if (state === 'waiting') continue
    expect(message).toContain('Do not wait')
    expect(message).toContain(result)
    expect(message).toContain('agent_status')
    expect(message).not.toContain('tail')
  }
  await c.close()
})

it('puts an agent to work at once, saying that its answer comes by itself', async () => {
  const row = { agent: 'ana-1--sub-1', provider: 'codex', state: 'running', task: 'revise' }
  const c = client((method, params) => method !== 'agent.status' ? row : params.agent ? { ...row, state: 'completed', result: 'tudo certo' } : [row])
  await c.ready
  expect((await c.tool('agent_spawn', { provider: 'codex', task: 'revise' })).content[0].text).toMatch(/^Agent "ana-1--sub-1" \(codex\) is working on it\. Its answer comes to you by itself/)
  expect((await c.tool('agent_ask', { agent: 'ana-1--sub-1', text: 'mais' })).content[0].text).toContain('do not poll')
  expect(c.calls).toEqual([['agent.spawn', { provider: 'codex', task: 'revise' }], ['agent.ask', { agent: 'ana-1--sub-1', text: 'mais' }]])
  expect((await c.tool('agent_status', {})).content[0].text).toBe('- ana-1--sub-1 (codex): running; task: "revise"')
  expect((await c.tool('agent_status', { agent: 'ana-1--sub-1' })).content[0].text).toBe('- ana-1--sub-1 (codex): completed; task: "revise"\n\ntudo certo')
  expect((await c.tool('agent_spawn', { provider: 'outro', task: 'x' })).isError).toBe(true)
  await c.close()
})
