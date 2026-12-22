import { expect, it } from 'vitest'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { serveMcp } from './mcp'
import { RpcApplicationError } from './errors'
import type { RpcCall } from '../hooks/dispatch'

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

it('asks a terminal and waits for its reply, keeping an unanswered request open', async () => {
  let polls = 0
  const c = client((method, params) => {
    if (method === 'send') return { id: params.requestId, outcome: 'pending', delivery_state: 'queued' }
    if (method === 'status') return ++polls < 3 ? { id: params.requestId, outcome: 'pending' } : { id: params.requestId, outcome: 'replied', result: 'resposta' }
    throw new Error('unexpected')
  })
  await c.ready
  expect(await c.tool('ask', { target: 'Codex', text: 'Agente aqui:\r\npergunta' })).toEqual({ content: [{ type: 'text', text: 'resposta' }] })
  expect(c.calls[0]).toEqual(['send', expect.objectContaining({ target: 'Codex', body: 'Agente aqui:\npergunta', askBack: true })])
  // Never expired by the tool: the agent waits again with status.
  polls = -1000
  const open = await c.tool('ask', { target: 'Codex', text: 'outra', wait_seconds: 2 })
  expect(open.isError).toBeUndefined()
  expect(open.content[0].text).toMatch(/^No reply yet after 2 s; request [0-9a-f-]{36} stays open/)
  expect(c.calls.some(([method]) => method === 'expire')).toBe(false)
  await c.close()
})

it('caps the wait under Codex, whose MCP tools time out at 60 s', async () => {
  const c = client((method, params) => ({ id: params.requestId, outcome: 'pending' }), 'codex-mcp-client')
  await c.ready
  expect((await c.tool('status', { request_id: 'request-0001', wait_seconds: 600 })).content[0].text).toContain('after 55 s')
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

it('starts an agent and waits for its answer, saying how to follow one that still works', async () => {
  let polls = 0
  const row = { agent: 'ana-1--sub-1', provider: 'codex', state: 'running', task: 'revise' }
  const c = client((method, params) => method === 'agent.status' && !params.agent ? [row] : method === 'agent.status' && ++polls > 2 ? { ...row, state: 'completed', result: 'tudo certo' } : row)
  await c.ready
  expect(await c.tool('agent_spawn', { provider: 'codex', task: 'revise' })).toEqual({ content: [{ type: 'text', text: 'Answer of agent "ana-1--sub-1" (codex):\n\ntudo certo' }] })
  expect(c.calls[0]).toEqual(['agent.spawn', { provider: 'codex', task: 'revise' }])
  // At once: nothing is polled, and the text says the answer must be fetched.
  const before = c.calls.length
  expect((await c.tool('agent_ask', { agent: 'ana-1--sub-1', text: 'mais', wait_seconds: 0 })).content[0].text).toContain('call agent_status with agent "ana-1--sub-1"')
  expect(c.calls.length).toBe(before + 1)
  expect((await c.tool('agent_status', {})).content[0].text).toBe('- ana-1--sub-1 (codex): running; task: "revise"')
  expect((await c.tool('agent_spawn', { provider: 'outro', task: 'x' })).isError).toBe(true)
  await c.close()
})
