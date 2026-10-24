import { expect, it } from 'vitest'
import { build } from 'vite'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { dispatcherCommand } from '../hooks/settings'
import { invocationEnvironment } from '../cli/agent'
import { prepareCodexLaunch } from './codex-launch'
import { SessionRegistry } from './session-registry'
import { startPipe } from './pipe'

// Codex 0.164.0 hooks/registry.rs captures vars_os(), NOT create_env's
// shell_environment_policy. command_runner.rs replays that snapshot after
// env_clear(), excluding only NON_INHERITABLE_ENV_VARS (none are STCORE_*).
it.skipIf(process.platform !== 'win32')('runs the real generated Codex hook under both Windows shells and authenticates its frame', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stcore hook $x & '))
  const pipe = `\\\\.\\pipe\\stcore-test-${randomUUID()}`
  const registry = new SessionRegistry(pipe), shell = registry.create(randomUUID(), 'pwsh')
  const agent = registry.reserveInvocation(shell.id, 'codex', root)
  const cli = join(root, 'index.cjs'), node = join(root, 'node.exe')
  const frames: unknown[] = []
  const server = await startPipe({ pipe, registry, applyAcl: async () => {}, handler(session, method, params) { frames.push({ id: session.id, method, params }); return {} } })
  try {
    await build({ configFile: false, logLevel: 'silent', build: { target: 'node24', outDir: root, emptyOutDir: false, lib: { entry: resolve('src/cli/index.ts'), formats: ['cjs'], fileName: () => 'index.cjs' }, rollupOptions: { external: [/^node:/] } } })
    await copyFile(process.execPath, node)
    const credentials = registry.credentials(agent.id)
    const env = invocationEnvironment(process.env, credentials, {})
    for (const key of Object.keys(env)) if (/^(CODEX_EXEC_SERVER_NOISE_AUTH_TOKEN|NODE_REPL_AUTH_TOKEN|CODEX_GUARDIAN_DECISIONS_API_KEY|OPENAI_FEDERATION_RULE_ID|OPENAI_IDENTITY_TOKEN_FILE|OPENAI_WORKLOAD_IDENTITY_CONTEXT)$/i.test(key)) delete env[key as keyof typeof env]
    const args = prepareCodexLaunch({ dispatcherCommand: dispatcherCommand(node, cli, 'powershell'), hooks: true, resume: randomUUID() }).args
    const command = JSON.parse(/command=("(?:\\.|[^"\\])*")/.exec(args.find(arg => arg.startsWith('hooks.SessionStart='))!)![1]) as string
    expect(JSON.stringify(args)).not.toContain(credentials.token)
    expect(Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le')).not.toContain(credentials.token)
    const run = async (outer: string, line: string, environment: NodeJS.ProcessEnv = env) => {
      const argv = outer === 'cmd.exe' ? ['/d', '/s', '/c', `"${line}"`] : ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', line]
      return await new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
        const child = spawn(outer, argv, { env: environment, windowsHide: true, windowsVerbatimArguments: outer === 'cmd.exe' })
        let stdout = '', stderr = ''
        let settled = false
        // Bound each shell separately, including startup. spawn's timeout can
        // leave close waiting for inherited stdio in a nested PowerShell child.
        const finish = (error?: Error, code: number | null = null) => {
          if (settled) return
          settled = true; clearTimeout(timer)
          if (error) {
            child.kill(); child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
            reject(error)
          } else done({ code, stdout, stderr })
        }
        const timer = setTimeout(() => finish(new Error(`${outer}: startup/hook deadline (15 s); stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)}`)), 15000)
        child.stdout.on('data', chunk => { stdout += chunk }); child.stderr.on('data', chunk => { stderr += chunk })
        child.on('error', error => finish(error)); child.on('close', code => finish(undefined, code))
        child.stdin.on('error', error => finish(error))
        child.stdin.end(JSON.stringify({ hook_event_name: 'SessionStart', session_id: randomUUID(), source: 'resume' }))
      })
    }
    // Reproduce the old command's failure before Node/CLI ever opens the pipe.
    const old = await run('cmd.exe', `& '${node}' '${cli}' hook SessionStart`)
    expect(old.code).not.toBe(0); expect(old.stderr).not.toBe(''); expect(frames).toHaveLength(0)
    for (const outer of ['cmd.exe', 'powershell.exe']) expect(await run(outer, command)).toEqual({ code: 0, stdout: '{}\n', stderr: '' })
    expect(frames).toHaveLength(2)
    for (const frame of frames) expect(frame).toMatchObject({ id: agent.id, method: 'hook.event', params: { event: 'SessionStart', payload: { source: 'resume' } } })
    expect(registry.hookDiagnostics(agent.id).lastPipeAt).not.toBeNull()
    // A hypothetically stripped environment does NOT confirm or send anything.
    const stripped = Object.fromEntries(Object.entries(env).filter(([key]) => !/^STCORE_/i.test(key)))
    expect(await run('cmd.exe', command, stripped)).toEqual({ code: 0, stdout: '{}\n', stderr: '' })
    expect(frames).toHaveLength(2)
    await server.close()
    expect(await run('cmd.exe', command)).toEqual({ code: 0, stdout: '{}\n', stderr: 'stcore hook: rpc_failed\n' })
  } finally { await server.close(); registry.close(); await rm(root, { recursive: true, force: true }) }
  // Five independently bounded processes, plus build and cleanup. Production
  // hook/RPC deadlines remain unchanged; this is only the integration budget.
}, 120000)
