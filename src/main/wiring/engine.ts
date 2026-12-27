import { app } from 'electron'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { agentEnvironment } from '../terminals'
import type { Core } from './core'
import { EngineAccess, installationSecret } from '../engine-access'
import { EngineClient } from '../engine-client'
import { CardAreaSchema } from '../../../packages/protocol'
import type { Dispatcher } from '../dispatcher'
import type { Push } from './notifications'

// The agent engine (staticRelay, another repository): a local WebSocket server that runs the agents of the agent
// cards. Main only starts it, on the first engine:connect (or a File or component card's request to an agent card), and hands the
// renderer its port and token; the renderer is its client, and main has one of its own (engine-client.ts). The token
// goes to the engine on stdin (never on the command line or the disk), and the engine ends by itself when that stdin
// closes: with this process, however it ends. Its state (conversations, history) is in <userData>/engine. The engine
// comes with the app: the build bundles the staticrelay package into one file (scripts/build.mjs), a resource of the
// package. STCORE_RELAY_DIR runs the engine's source from that folder (a clone of its repository) instead, to work on
// the engine itself.
type Target = { port: number; token: string }
const START_TIMEOUT = 30_000

export function wireEngine(core: Core, dispatcher: Dispatcher, push: Push) {
  let running: { child: ChildProcess; target: Promise<Target> } | undefined
  let closing = false
  const start = () => {
    const source = process.env.STCORE_RELAY_DIR
    const cli = source ? join(resolve(source), 'src', 'cli.ts') : app.isPackaged ? join(process.resourcesPath, 'engine', 'index.mjs') : join(__dirname, '../engine/index.mjs')
    const node = core.env.externalNode()
    if (!existsSync(cli)) throw new Error(source ? `O motor de agentes não foi encontrado em ${source} (STCORE_RELAY_DIR).` : 'Esta cópia do app foi montada sem o motor de agentes. Rode npm install e monte-a de novo.')
    if (!node) throw new Error('Falta um programa para a IA funcionar: instale o Node.js 24 (nodejs.org), feche e abra o staticCore e tente de novo.')
    const directory = join(app.getPath('userData'), 'engine')
    mkdirSync(directory, { recursive: true })
    const token = randomBytes(24).toString('hex')
    // The agents the engine starts must not take this app's own environment for theirs.
    const child = spawn(node, ['--disable-warning=ExperimentalWarning', cli, 'serve', '--dir', directory, '--token-stdin'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: agentEnvironment(process.env) })
    const entry = { child, target: new Promise<Target>((ready, failed) => {
      let output = '', errors = ''
      const timer = setTimeout(() => { failed(new Error('O motor de agentes não respondeu ao iniciar.')); void kill(child) }, START_TIMEOUT)
      child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
        // Its first line of JSON says where it listens; the rest is its own log.
        if (output.length < 65536) output += chunk
        const port = /\{"listening":(\d+)\}/.exec(output)?.[1]
        if (port) { clearTimeout(timer); ready({ port: Number(port), token }) }
      })
      child.stderr!.setEncoding('utf8').on('data', (chunk: string) => { errors = (errors + chunk).slice(-2000) })
      child.on('error', error => { clearTimeout(timer); failed(new Error(`O motor de agentes não iniciou: ${error.message}`)) })
      child.on('exit', code => {
        clearTimeout(timer)
        if (running === entry) running = undefined
        failed(new Error(`O motor de agentes encerrou ao iniciar (código ${code}). ${errors.trim().split('\n').at(-1) ?? ''}`.trim()))
        if (!core.state.shuttingDown) console.log(`[engine] encerrou (código ${code})`)
      })
    }) }
    child.stdin!.on('error', () => {})
    child.stdin!.write(`${token}\n`)
    // A failed start is reported to whoever asked; the next request starts another.
    entry.target.catch(() => { if (running === entry) running = undefined })
    return entry
  }
  // One engine for the app: a request while it starts waits for the same one, and one after it died starts another.
  const target = () => {
    if (closing) throw new Error('O app está encerrando.')
    return (running ??= start()).target
  }
  // Contrato 6.7: main's own client, for a component's dispatch or a File card's request to an agent card, and for the agents
  // an agent card starts. It connects once the engine runs; only those requests start it from here (list never does).
  const client = new EngineClient({ running: () => running?.target, start: target })
  dispatcher.useEngine(client, (workspaceId, nodeId) => core.store.workspace(workspaceId).layout.nodes.find(node => node.id === nodeId)?.data.title)
  // Contrato 6.10: the conversations of the agents. What the engine does of them (adding, updating and removing agents) is
  // the renderer's sync, from this list.
  const { conversations, id } = core
  client.onConversations = records => conversations.observe(records)
  conversations.onChange(workspaceId => { if (!core.window.isDestroyed()) core.window.webContents.send('conversation:changed', { workspaceId, conversations: conversations.list(workspaceId) }) })
  core.handle('conversation:list', () => conversations.list())
  core.handle('conversation:create', (workspace, node, patch) => conversations.create(id.parse(workspace), id.parse(node), patch ?? {}))
  core.handle('conversation:current', conversation => conversations.setCurrent(id.parse(conversation)))
  core.handle('conversation:rename', (conversation, title) => conversations.rename(id.parse(conversation), title))
  core.handle('conversation:configure', (conversation, patch) => conversations.configure(id.parse(conversation), patch))
  core.handle('conversation:move', (conversation, node) => conversations.move(id.parse(conversation), id.nullable().parse(node)))
  core.handle('conversation:open', (conversation, area) => conversations.openInNewCard(id.parse(conversation), CardAreaSchema.parse(area)))
  core.handle('conversation:delete', conversation => { const removed = conversations.remove(id.parse(conversation)); access.forget(removed.id); return removed })
  core.handle('engine:connect', () => { const started = target(); void started.then(() => client.wake(), () => {}); return started })
  // An agent stopped to ask the person something and its card is not in front of them: a system notification, if
  // they are on. Clicking it brings the window forward and tells the renderer which agent to show.
  core.handle('engine:notify', (input: unknown) => {
    const { agent, title, body } = (input ?? {}) as Record<string, unknown>
    if (typeof agent !== 'string' || !/^[\w-]{1,64}$/.test(agent) || typeof title !== 'string' || typeof body !== 'string') throw new Error('Aviso inválido')
    return push(title, body.slice(0, 500), () => {
      if (core.window.isDestroyed()) return
      if (core.window.isMinimized()) core.window.restore()
      core.window.show(); core.window.focus()
      core.window.webContents.send('engine:reveal', agent)
    })
  })
  // Contrato 6.7, Servidor MCP stcore: per conversation, the `stcore` server the renderer gives its agent (engine-access.ts
  // says what the credential is worth). The server is this app's own CLI (`stcore mcp`), out/cli in dev and
  // resources/cli in the package, run by the external Node.
  const access = new EngineAccess({
    registry: core.registry,
    secret: installationSecret(join(app.getPath('userData'), 'engine-access.key')),
    conversations: () => conversations.live(),
    server: () => {
      const node = core.env.externalNode()
      return node && existsSync(core.env.cliScript) ? { command: node, args: [core.env.cliScript, 'mcp'] } : undefined
    }
  })
  core.links.pruneAccess = () => access.prune()
  core.handle('engine:access', () => access.grant())
  return {
    client,
    // Resolves once the engine's process ended. The renderer, still alive meanwhile, cannot start another.
    async close() {
      closing = true
      const child = running?.child
      running = undefined
      const ended = child && endEngine(child)
      try { client.close(); access.close(); conversations.close() } finally { await ended }
    }
  }
}
const over = (child: ChildProcess) => child.pid === undefined || child.exitCode !== null || child.signalCode !== null
// Its stdin closed, the engine closes its agents and its state by itself; the tree is ended if it does not within `grace`
// ms. Resolves on its exit, or once the kill was tried.
export function endEngine(child: ChildProcess, grace = 4000): Promise<void> {
  if (over(child)) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(() => { void kill(child).then(resolve) }, grace)
    child.once('exit', () => { clearTimeout(timer); resolve() })
    child.stdin?.end()
  })
}
function kill(child: ChildProcess): Promise<void> {
  if (over(child)) return Promise.resolve()
  if (process.platform !== 'win32') { child.kill('SIGTERM'); return Promise.resolve() }
  return new Promise(resolve => { execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => resolve()) })
}
