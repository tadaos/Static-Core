import { expect, it } from 'vitest'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { Dispatcher } from './dispatcher'

// plano-migracao T: the RPC passes only the caller's workspace and card (from its authenticated session) and a preset
// and name; anything else in the input is refused.
it('terminal.create: the caller is the session (an invocation is its shell card); env, command or cwd are refused', async () => {
  const store = new Store(':memory:'), workspace = store.create('p', process.cwd()), registry = new SessionRegistry('pipe'), requests = new Requests(store.db)
  const dispatcher = new Dispatcher(registry, requests)
  try {
    const shell = registry.create(workspace.id, 'pwsh'), agent = registry.create(workspace.id, 'claude')
    agent.shellId = shell.id
    await expect(dispatcher.rpc(shell, 'terminal.create', { preset: 'codex' })).rejects.toThrow('Terminal creation unavailable')
    const calls: unknown[] = []
    dispatcher.useTerminalCreate(async (caller, input) => { calls.push({ caller, input }); return { name: 'Codex' } })
    expect(() => dispatcher.useTerminalCreate(async () => ({}))).toThrow('terminal_create_already_started')
    expect(await dispatcher.rpc(agent, 'terminal.create', { preset: 'codex', name: 'Revisor' })).toEqual({ name: 'Codex' })
    expect(calls).toEqual([{ caller: { workspaceId: workspace.id, cardSession: shell.id }, input: { preset: 'codex', name: 'Revisor' } }])
    for (const extra of [{ cwd: 'C:/' }, { env: { A: '1' } }, { command: 'calc' }, { startup: 'calc' }, { workspaceId: workspace.id }])
      await expect(dispatcher.rpc(agent, 'terminal.create', { preset: 'codex', ...extra })).rejects.toThrow()
    for (const preset of ['', 'Codex', '../x', 'a'.repeat(33)]) await expect(dispatcher.rpc(agent, 'terminal.create', { preset })).rejects.toThrow()
    expect(calls).toHaveLength(1)
  } finally { await dispatcher.close(); store.close() }
})
