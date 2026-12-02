import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InvocationReserveResultSchema } from '../../packages/protocol/invocations'
import { agentCommandLine, invocationPreparer, planClaude, planCodex, rememberedArgv, type PreparerDeps } from './agent-invocation'
import { Invocations } from './invocations'
import { SessionRegistry } from './session-registry'

const ID = '0199a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a2b'
const BIN = 'C:\\tools\\agent.exe'

describe('the user argv against staticCore flags (L4.4 F1)', () => {
  it('Claude: conflicting flags refuse integration; --resume <id> becomes the expected conversation', () => {
    for (const argv of [['--settings', 'x.json'], ['--settings=x.json'], ['--append-system-prompt-file', 'p.md'], ['--append-system-prompt-file=p.md'], ['-p', 'oi', '--session-id', ID], [`--session-id=${ID}`], ['--resume', ID, '-r', ID], [`--resume=${ID}`, '--resume']])
      expect(() => planClaude(argv)).toThrow(/^invocation_conflict: /)
    expect(planClaude(['--model', 'opus', 'faça X'])).toEqual({ args: ['--model', 'opus', 'faça X'], unbound: false })
    expect(planClaude(['--model', 'opus', '--resume', ID])).toEqual({ args: ['--model', 'opus'], resume: ID, unbound: false })
    expect(planClaude(['-r', ID, '--advisor', 'opus'])).toEqual({ args: ['--advisor', 'opus'], resume: ID, unbound: false })
    expect(planClaude([`--resume=${ID}`])).toEqual({ args: [], resume: ID, unbound: false })
  })
  it('Claude: the user picks the conversation (continue, picker, search, fork) and SessionStart binds it', () => {
    for (const argv of [['--continue'], ['-c'], ['--resume'], ['-r', 'auth bug'], ['--resume', ID, '--fork-session']])
      expect(planClaude(argv)).toEqual({ args: argv, unbound: true })
  })
  it('Codex: hooks and developer_instructions typed refuse integration, as do non-interactive subcommands', () => {
    for (const argv of [['-c', 'hooks.Stop=[]'], ['--config', 'developer_instructions="x"'], ['--config=hooks={}'], ['-chooks.Stop=[]'], ['-c=hooks.Stop=[]'], ['-c=developer_instructions="x"'], ['exec', 'faça X'], ['login'], ['queue', ID, 'oi']])
      expect(() => planCodex(argv)).toThrow(/^invocation_conflict: /)
    // Global options before the subcommand, in every form that carries or takes a value.
    for (const argv of [['-m', 'o3', 'exec', 'x'], ['--search', 'login'], ['-c', 'model="o3"', '--model=o3', '-mo3', '-i', 'a.png', '-s', 'read-only', 'exec', 'x']])
      expect(() => planCodex(argv)).toThrow(/^invocation_conflict: codex (exec|login) /)
    // After `--` a subcommand's name is the prompt.
    expect(planCodex(['--', 'exec'])).toEqual({ args: ['--', 'exec'], unbound: false })
    expect(planCodex(['-c', 'model="o3"', '--search'])).toEqual({ args: ['-c', 'model="o3"', '--search'], unbound: false })
  })
  it('Codex: no bootstrap; resume <id> moves ahead; resume/fork pickers bind at SessionStart', () => {
    expect(planCodex([])).toMatchObject({ unbound: false })
    // Option values and images are not a prompt.
    expect(planCodex(['-m', 'o3', '-C', 'C:\\repo', '-i', 'a.png', 'b.png', '--add-dir', 'docs'])).toMatchObject({ unbound: false })
    expect(planCodex(['-i', 'a.png', '--search', 'corrija o teste'])).toMatchObject({ unbound: false })
    expect(planCodex(['--model=o3', 'corrija o teste'])).toMatchObject({ unbound: false })
    expect(planCodex(['resume', ID, '-m', 'o3'])).toEqual({ args: ['-m', 'o3'], resume: ID, unbound: false })
    expect(planCodex(['-m', 'o3', 'resume', ID, 'continue'])).toEqual({ args: ['-m', 'o3', 'continue'], resume: ID, unbound: false })
    expect(planCodex(['--search', 'fork'])).toEqual({ args: ['--search', 'fork'], unbound: true })
    for (const argv of [['resume'], ['resume', '--last'], ['fork', ID]]) expect(planCodex(argv)).toEqual({ args: argv, unbound: true })
  })
})

describe('the command a card remembers for Reabrir (L4.4 F3)', () => {
  it('keeps the user\'s options and their values; drops prompts, free text and conversation pickers', () => {
    expect(rememberedArgv('claude', ['--model', 'opus', '--advisor', 'opus', 'corrija o bug', '--resume', ID, '--add-dir', 'docs', 'src', '--verbose'])).toEqual(['--model', 'opus', '--advisor', 'opus', '--add-dir', 'docs', 'src', '--verbose'])
    expect(rememberedArgv('claude', ['-c', '--system-prompt', 'segredo', '--append-system-prompt=segredo', '-r', 'busca', '--fork-session', '--model=opus', '--', '--model', 'x'])).toEqual(['--model=opus'])
    // An option outside the lists keeps its name, not its value (the line is reviewed before any Enter).
    expect(rememberedArgv('claude', ['--new-option', 'valor'])).toEqual(['--new-option'])
    expect(rememberedArgv('codex', ['-m', 'o3', 'resume', ID, '--last', '-i', 'a.png', 'b.png', '-c', 'model_reasoning_effort="high"', 'faça X'])).toEqual(['-m', 'o3', '-i', 'a.png', 'b.png', '-c', 'model_reasoning_effort="high"'])
    expect(rememberedArgv('codex', ['--', '-m'])).toEqual([])
  })
  it('never remembers a secret: payload options, unlisted -c keys, unknown options\' values, in every form', () => {
    const SECRET = 'sk-SEGREDO-123'
    const claude = rememberedArgv('claude', [
      '--mcp-config', `{"servers":{"x":{"headers":{"Authorization":"${SECRET}"}}}}`, `--mcp-config={"token":"${SECRET}"}`, '--settings', `{"env":{"K":"${SECRET}"}}`,
      '--agents', `{"a":{"prompt":"${SECRET}"}}`, `--new-option=${SECRET}`, '--new-option', SECRET, `-x${SECRET}`, `--append-system-prompt=${SECRET}`, '--model=opus', '-p'
    ])
    expect(claude).toEqual(['--new-option', '--new-option', '--model=opus', '-p'])
    const codex = rememberedArgv('codex', [
      '-c', `model_providers.x.http_headers.Authorization="${SECRET}"`, `--config=mcp_servers.y.env.TOKEN="${SECRET}"`, `-cshell_environment_policy.set.K="${SECRET}"`, `-c=model_providers.z.env_key="${SECRET}"`,
      '--remote-auth-token-env', SECRET, `--remote=${SECRET}`, `--new-option=${SECRET}`, `-z${SECRET}`, '-c', 'model="o3"', '--config=sandbox_mode="workspace-write"', `-mo3`
    ])
    expect(codex).toEqual(['--new-option', '-c', 'model="o3"', '-c', 'sandbox_mode="workspace-write"', '-mo3'])
    expect(JSON.stringify([claude, codex])).not.toContain('SEGREDO')
  })
  it('a listed option never takes the next option as its value: that one goes through its own filter', () => {
    const SECRET = 'sk-SEGREDO-123'
    expect(rememberedArgv('claude', ['--model', `--mcp-config={"token":"${SECRET}"}`])).toEqual(['--model'])
    expect(rememberedArgv('claude', ['--model', '--mcp-config', `{"token":"${SECRET}"}`, '--model', '--model', 'opus', '--advisor', `--settings=${SECRET}`])).toEqual(['--model', '--model', '--model', 'opus', '--advisor'])
    expect(rememberedArgv('codex', ['-m', `--remote=${SECRET}`])).toEqual(['-m'])
    expect(rememberedArgv('codex', ['-m', `--config=mcp_servers.x.env.TOKEN=${SECRET}`, '-m', '-m', 'o3', '-s', `-cmodel_providers.y.env_key=${SECRET}`])).toEqual(['-m', '-m', '-m', 'o3', '-s'])
    expect(rememberedArgv('codex', ['-c', `--remote=${SECRET}`, '-c', '-c', 'model="o3"'])).toEqual(['-c', 'model="o3"'])
  })
  it('the pre-typed line quotes for PowerShell and falls back to the provider when it does not fit the prefill', () => {
    expect(agentCommandLine({ provider: 'claude', argv: ['--model', 'opus'] })).toBe('claude --model opus ')
    expect(agentCommandLine({ provider: 'claude', argv: ['--add-dir', 'C:\\a b', "it's", 'a,b', '--', '$x', 'it’s'] }, ID)).toBe(`claude --add-dir 'C:\\a b' 'it''s' 'a,b' '--' '$x' 'it’’s' --resume ${ID} `)
    expect(agentCommandLine({ provider: 'codex', argv: ['-m', 'o3'] }, ID)).toBe(`codex -m o3 resume ${ID} `)
    expect(agentCommandLine({ provider: 'codex', argv: ['x'.repeat(600)] }, ID)).toBe(`codex resume ${ID} `)
    expect(agentCommandLine({ provider: 'claude', argv: ['a\u001bb'] })).toBe('claude ')
  })
  it('the preparer remembers the command of a prepared invocation only', async () => {
    const remembered: unknown[] = [], { value } = deps({ remember: (shellId, command) => { remembered.push([shellId, command]) } }), { sessions, shell } = registry()
    await expect(invocationPreparer(value)({ shell, invocation: sessions.reserveInvocation(shell.id, 'codex', 'C:\\repo'), input: { provider: 'codex', argv: ['exec', 'x'], cwd: 'C:\\repo' } })).rejects.toThrow(/^invocation_conflict/)
    sessions.revoke(sessions.activeInvocation(shell.id)!.id)
    await invocationPreparer(value)({ shell, invocation: sessions.reserveInvocation(shell.id, 'codex', 'C:\\repo'), input: { provider: 'codex', argv: ['-m', 'o3', 'segredo'], cwd: 'C:\\repo' } })
    expect(remembered).toEqual([[shell.id, { provider: 'codex', argv: ['-m', 'o3'] }]])
  })
})

function deps(over: Partial<PreparerDeps> = {}) {
  const resolved: string[][] = []
  const value: PreparerDeps = {
    runtimeDir: mkdtempSync(join(tmpdir(), 'stcore-invocation-')),
    hookCommand: shell => `node stcore hook --shell ${shell}`,
    claudeHooks: () => true,
    skill: () => 'unchanged',
    role: () => ({ name: 'revisor', hash: 'f'.repeat(64), source: 'project', path: 'C:\\repo\\.stcore\\roles\\revisor.md', instructions: 'ROLE' }),
    resolve: (_, args) => { resolved.push(args); return { file: BIN, args } },
    claudeVersion: async () => '2.1.305',
    codexVersion: async () => '0.163.0',
    ...over
  }
  return { value, resolved }
}
const registry = () => {
  const sessions = new SessionRegistry('\\\\.\\pipe\\test')
  const shell = sessions.create('00000000-0000-4000-8000-000000000001', 'pwsh')
  return { sessions, shell }
}

describe('preparing the reserved invocation', () => {
  it('adds the current work root to new and resumed commands without putting it in the remembered command or promoting read-only', async () => {
    const root = 'C:\\Dados do app\\arquivo'
    const remembered: string[][] = []
    const { value } = deps({ workRoot: async () => root, remember: (_, command) => remembered.push(command.argv) })
    const prepare = invocationPreparer(value)
    for (const [provider, argv, expected, granted] of [
      ['claude', ['--continue', '--', 'prompt'], ['--continue', '--add-dir=' + root, '--', 'prompt'], root],
      ['claude', ['prompt'], ['prompt', '--add-dir=' + root], root],
      ['codex', ['--add-dir', 'C:\\Extra', '--', 'prompt'], ['--add-dir', root, '--add-dir', 'C:\\Extra', '--', 'prompt'], root],
      ['codex', ['resume', ID, 'prompt'], ['resume', ID, '--add-dir', root, 'prompt'], root],
      ['codex', ['resume', '--last', '-sread-only'], ['resume', '--add-dir', root, '--last', '-sread-only'], undefined]
    ] as const) {
      const { sessions, shell } = registry()
      const invocation = sessions.reserveInvocation(shell.id, provider, 'C:\\repo')
      const result = await prepare({ shell, invocation, input: { provider, argv: [...argv], cwd: 'C:\\repo' } })
      expect(result.launch.args.slice(-expected.length)).toEqual(expected)
      expect(result.workRoot).toBe(granted)
      result.release()
    }
    expect(remembered.flat()).not.toContain(root)
  })
  it('Claude: prepares final argv and files without binary trust; release removes files', async () => {
    const { value, resolved } = deps(), { sessions, shell } = registry()
    const invocation = sessions.reserveInvocation(shell.id, 'claude', 'C:\\repo')
    const prepared = await invocationPreparer(value)({ shell, invocation, input: { provider: 'claude', argv: ['--model', 'opus', '--resume', ID], cwd: 'C:\\repo' } })
    const directory = join(value.runtimeDir, 'claude', invocation.id)
    expect(resolved).toEqual([['--resume', ID, '--settings', join(directory, 'settings.json'), '--append-system-prompt-file', join(directory, 'instructions.md'), '--model', 'opus']])
    expect(prepared.launch).toEqual({ file: BIN, args: resolved[0], env: { DISABLE_AUTOUPDATER: '1' }, preparedFiles: [join(directory, 'settings.json'), join(directory, 'instructions.md')], version: '2.1.305', sha256: null })
    expect(prepared).toMatchObject({ providerId: ID, role: { name: 'revisor', hash: 'f'.repeat(64) } })
    expect(prepared).not.toHaveProperty('bootstrapPrompt')
    expect(readFileSync(join(directory, 'instructions.md'), 'utf8')).toMatch(/ROLE$/)
    // No credential in what goes back to the wrapper.
    expect(JSON.stringify(prepared.launch)).not.toContain(invocation.token)
    prepared.release(); prepared.release()
    expect(existsSync(directory)).toBe(false)
  })
  it('Claude: a new conversation gets its --session-id; --continue gets none and no expected id', async () => {
    const { value, resolved } = deps(), { sessions, shell } = registry()
    const fresh = await invocationPreparer(value)({ shell, invocation: sessions.reserveInvocation(shell.id, 'claude', 'C:\\repo'), input: { provider: 'claude', argv: [], cwd: 'C:\\repo' } })
    expect(resolved[0].slice(0, 2)).toEqual(['--session-id', fresh.providerId])
    fresh.release(); sessions.revoke(sessions.activeInvocation(shell.id)!.id)
    const picked = await invocationPreparer(value)({ shell, invocation: sessions.reserveInvocation(shell.id, 'claude', 'C:\\repo'), input: { provider: 'claude', argv: ['--continue'], cwd: 'C:\\repo' } })
    expect(resolved[1][0]).toBe('--settings')
    expect(resolved[1].at(-1)).toBe('--continue')
    expect(picked.providerId).toBeUndefined()
    picked.release()
  })
  it('Claude: a failure after the files exist removes them; a conflict prepares nothing', async () => {
    const { value } = deps({ resolve: () => { throw new Error('claude só disponível via wrapper .cmd') } }), { sessions, shell } = registry()
    const invocation = sessions.reserveInvocation(shell.id, 'claude', 'C:\\repo')
    await expect(invocationPreparer(value)({ shell, invocation, input: { provider: 'claude', argv: [], cwd: 'C:\\repo' } })).rejects.toThrow('.cmd')
    expect(existsSync(join(value.runtimeDir, 'claude', invocation.id))).toBe(false)
    await expect(invocationPreparer(value)({ shell, invocation, input: { provider: 'claude', argv: ['--settings', 'x'], cwd: 'C:\\repo' } })).rejects.toThrow(/^invocation_conflict: /)
    expect(existsSync(join(value.runtimeDir, 'claude', invocation.id))).toBe(false)
  })
  it('Codex: primer and role, hooks, user argv without bootstrap; resume; null hash', async () => {
    const { value, resolved } = deps(), { sessions, shell } = registry()
    const fresh = await invocationPreparer(value)({ shell, invocation: sessions.reserveInvocation(shell.id, 'codex', 'C:\\repo'), input: { provider: 'codex', argv: ['-m', 'o3'], cwd: 'C:\\repo' } })
    // --no-daemon: the shared app-server daemon would run the card's shell with its own environment, without STCORE_*.
    expect(resolved[0].slice(0, 3)).toEqual(['--no-daemon', '-c', 'developer_instructions=' + JSON.stringify('ROLE')])
    expect(resolved[0].slice(-2)).toEqual(['-m', 'o3'])
    expect(fresh).not.toHaveProperty('bootstrapPrompt')
    expect(fresh.launch).toMatchObject({ env: {}, preparedFiles: [], version: '0.163.0', sha256: null })
    expect(fresh.providerId).toBeUndefined()
    sessions.revoke(sessions.activeInvocation(shell.id)!.id)
    const resumed = await invocationPreparer(value)({ shell, invocation: sessions.reserveInvocation(shell.id, 'codex', 'C:\\repo'), input: { provider: 'codex', argv: ['resume', ID, 'continue'], cwd: 'C:\\repo' } })
    expect(resolved[1].slice(-3)).toEqual(['resume', ID, 'continue'])
    expect(resumed).toMatchObject({ providerId: ID })
    expect(resumed).not.toHaveProperty('bootstrapPrompt')
    sessions.revoke(sessions.activeInvocation(shell.id)!.id)
    await invocationPreparer(value)({ shell, invocation: sessions.reserveInvocation(shell.id, 'codex', 'C:\\repo'), input: { provider: 'codex', argv: ['--no-daemon'], cwd: 'C:\\repo' } })
    expect(resolved[2].filter(arg => arg === '--no-daemon')).toHaveLength(1)
  })
  it('answers a real reservation through the invocation service: valid result, metadata installed, conflict passed on', async () => {
    const { value } = deps(), { sessions, shell } = registry()
    const service = new Invocations(sessions, { targetExited: () => {} }, invocationPreparer(value))
    const connection = service.connection()
    const result = InvocationReserveResultSchema.parse(await connection.rpc(shell, 'invocation.reserve', { provider: 'claude', argv: ['--resume', ID], cwd: 'C:\\repo' }))
    const invocation = sessions.activeInvocation(shell.id)!
    expect(result.invocationId).toBe(invocation.id)
    expect(invocation).toMatchObject({ providerId: ID, version: '2.1.305', role: { name: 'revisor' } })
    connection.close()
    expect(existsSync(join(value.runtimeDir, 'claude', invocation.id))).toBe(false)
    const other = service.connection()
    await expect(other.rpc(shell, 'invocation.reserve', { provider: 'codex', argv: ['exec', 'x'], cwd: 'C:\\repo' })).rejects.toThrow(/^invocation_conflict: codex exec/)
    expect(sessions.activeInvocation(shell.id)).toBeUndefined()
    service.close()
  })
})
