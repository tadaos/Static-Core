import { app } from 'electron'
import { applySandboxAcl, startPipe } from '../pipe'
import type { Core } from './core'
import type { Services } from './dispatcher'

// The named pipe of the agent cards' stcore MCP servers (engine-access.ts).
export function startPipeServer({ env, state, registry, pipeName }: Core, { dispatcher }: Services) {
  const pipe = { server: null as { close(): Promise<void> } | null }
  const abort = new AbortController()
  app.once('before-quit', () => abort.abort())
  void startPipe({ pipe: pipeName, registry, signal: abort.signal, describe: { instance: env.instance, version: app.getVersion() }, applyAcl: () => applySandboxAcl(pipeName, env.aclHelper), handler: (session, method, params) => dispatcher.rpc(session, method, params) })
    .then(server => { if (state.shuttingDown) void server.close(); else pipe.server = server }, error => { console.error(`[stcore pipe] startup failed: ${error instanceof Error ? error.message : error}`) })
  return pipe
}
export type PipeState = ReturnType<typeof startPipeServer>
