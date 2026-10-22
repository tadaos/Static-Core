import { spawn, type ChildProcess } from 'node:child_process'
import { AgentProviderSchema, InvocationReserveResultSchema } from '../../packages/protocol/invocations'
import type { Credentials } from './client'
import { InvocationClient } from './invocation-client'

export function invocationEnvironment(source: NodeJS.ProcessEnv, credentials: Credentials, extra: Record<string, string>) {
  const env = Object.fromEntries(Object.entries(source).filter(([key, value]) => value !== undefined && (['CODEX_HOME', 'CLAUDE_CONFIG_DIR'].includes(key.toUpperCase()) || !/^(CLAUDE|MAESTRI_|CODEX_|STCORE_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$|NODE_EXTRA_CA_CERTS$|NODE_TLS_REJECT_UNAUTHORIZED$)/i.test(key))))
  return { ...env, ...extra, STCORE_PIPE: credentials.pipe, STCORE_SESSION: credentials.sessionId, STCORE_GENERATION: String(credentials.generation), STCORE_TOKEN: credentials.token }
}

export async function runAgent(argv: string[], credentials: Credentials, options: { cwd?: string; env?: NodeJS.ProcessEnv; spawn?: typeof spawn; signals?: Pick<NodeJS.Process, 'on' | 'off'> } = {}): Promise<number> {
  const provider = AgentProviderSchema.parse(argv[0]), cwd = options.cwd ?? process.cwd()
  const client = await InvocationClient.connect(credentials)
  let child: ChildProcess | undefined, alive = false, lost = false
  const signals = options.signals ?? process
  // The console sends Ctrl+C to the child too. Keep the wrapper/channel alive until the child exits.
  const interrupt = () => { if (!alive) client.close() }
  client.onDisconnect = () => { lost = true; if (alive) child?.kill() }
  signals.on('SIGINT', interrupt)
  try {
    const reserved = InvocationReserveResultSchema.parse(await client.rpc('invocation.reserve', { provider, argv: argv.slice(1), cwd }, 30000))
    if (client.closed) throw new Error('Lifecycle closed before spawn; nothing launched')
    const { launch, invocationId } = reserved
    const environment = invocationEnvironment(options.env ?? process.env, { ...credentials, sessionId: invocationId, generation: reserved.generation, token: reserved.token }, launch.env)
    let spawnError: Error | undefined
    const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
      try {
        child = (options.spawn ?? spawn)(launch.file, launch.args, { shell: false, stdio: 'inherit', cwd, env: environment })
        alive = true
        child.once('error', error => { spawnError = error; alive = false; resolve({ code: null, signal: null }) })
        child.once('exit', (code, signal) => { alive = false; resolve({ code, signal }) })
      } catch (error) { spawnError = error as Error; resolve({ code: null, signal: null }) }
    })
    // Wait for spawn, not just allocation of the ChildProcess object (ENOENT has no PID).
    const spawned = child && await new Promise<boolean>(resolve => {
      child!.once('spawn', () => resolve(true)); child!.once('error', () => resolve(false))
    })
    if (spawned) {
      try { await client.rpc('invocation.started', { invocationId, pid: child!.pid }) }
      catch (error) { if (alive) child!.kill(); await exit; throw error }
    }
    const result = await exit
    try {
      if (!client.closed) await client.rpc('invocation.ended', { invocationId, exitCode: result.code, signal: result.signal })
    } catch (error) { if (spawnError || result.code === null) throw error }
    if (spawnError) throw new Error('Could not start prepared agent')
    if (lost && result.code === null) throw new Error('staticCore lifecycle connection lost; agent ended without relaunch')
    return result.code ?? 1
  } finally {
    if (alive) child?.kill()
    signals.off('SIGINT', interrupt)
    client.close()
  }
}
