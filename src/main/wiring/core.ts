import { app, BrowserWindow, ipcMain } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { z } from 'zod'
import { Store } from '../store'
import { Terminals } from '../terminals'
import { Requests } from '../requests'
import { roles } from '../roles'
import { SessionRegistry, type ManagedSession } from '../session-registry'
import { instancePipe } from '../pipe'
import { releaseClaudeLaunch } from '../claude-launch'
import { migrateLayout, migrateTitles } from '../card-data'
import { edgeConnections } from '../connections'
import { Conversations } from '../conversations'
import { coalesceLinkActivity, type ReportLinkActivity } from '../link-activity'
import type { LinkActivity } from '../../../packages/protocol'
import type { AgentCommand } from '../agent-invocation'
import type { LaunchBaseline } from '../delivery/host'
import type { Environment } from './environment'
import { forwardNoteCards, forwardNoteChanges } from './note-events'

// What the wiring modules share. links: functions a later module provides (the live count, the card data written by
// main, a change custom components subscribe to), called only at run time, once every module is wired.
export type Links = {
  publishLive(): void; persistCardData(workspaceId: string): void
  // A project was closed or removed: its conversations' credentials end (engine-access.ts).
  pruneAccess(): void
  // The project changed for its components (name, folder, closed or removed).
  componentEvent(workspaceId: string): void
  // An agent's activity (idle or busy, for a component's dispatch targets): a hook the dispatcher accepted.
  componentHook(session: ManagedSession, event: 'SessionStart' | 'UserPromptSubmit' | 'Stop', payload: Record<string, unknown>): void
}

// The store (migrated before any launch), the window, the registry and the terminals, in the order they must exist.
export function createCore(env: Environment) {
  mkdirSync(app.getPath('userData'), { recursive: true })
  const runtimeDir = join(app.getPath('userData'), 'runtime')
  const store = new Store(join(app.getPath('userData'), 'workspace.sqlite'))
  // Its delivery backfill reads v4 claude/codex cards as they were saved, so it runs before the migration below.
  const requests = new Requests(store.db)
  // §6.1 §5: Terminal cards from before v5 get their preset and startup, once, before any launch.
  for (const workspace of store.list()) { const { layout, changed } = migrateLayout(workspace.layout, workspace.cwd); if (changed) store.saveLayout(workspace.id, layout) }
  // plano-nomes-unicos: names unique per workspace (open or closed), once, before any name reaches a component.
  for (const workspace of store.list()) {
    const { layout, changes } = migrateTitles(workspace.layout)
    if (!changes.length) continue
    store.saveLayout(workspace.id, layout)
    console.log(`[names] workspace ${workspace.id}: ${changes.map(change => `${change.nodeId} ${JSON.stringify(change.from)} → ${JSON.stringify(change.to)}`).join('; ')}`)
  }
  // §6.5 §3: the Terminal cards the boot restores, in the saved order of workspaces and nodes, taken before any launch.
  // A closed workspace (A4) is not restored.
  const bootCards = store.list().filter(workspace => !workspace.closed).flatMap(workspace => workspace.layout.nodes.filter(node => node.type === 'terminal').map(node => ({ workspaceId: workspace.id, nodeId: node.id })))
  const window = new BrowserWindow({ width: 1450, height: 950, backgroundColor: '#090c10', icon: app.isPackaged ? join(process.resourcesPath, 'icon.ico') : join(app.getAppPath(), 'assets/icon.ico'), title: `staticCore · ${env.instance}`, webPreferences: { preload: join(__dirname, '../preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true } })
  forwardNoteChanges(store, window)
  const noteCards = forwardNoteCards(store, window)
  const state = { shuttingDown: false, closed: false }
  const links: Links = { publishLive() {}, persistCardData() {}, pruneAccess() {}, componentEvent() {}, componentHook() {} }
  const id = z.string().uuid()
  const transport = { pipe: instancePipe(env.instance), cliDirectory: env.cliDirectory }
  const pipeName = transport.pipe
  const registry = new SessionRegistry(pipeName)
  // Contrato 6.10: filled from the saved layouts, once for one from before it, and kept in step with them.
  const conversations = registry.conversations = new Conversations(store)
  // A connection between two cards is the whole permission (5.34): every request check reads the saved layout.
  const connections = edgeConnections(store, registry)
  requests.connections = connections.connected
  // This window owns the workspaces in this store. Resolve to layout nodes so invocations share their card's limit.
  const emitActivity = coalesceLinkActivity(event => window.webContents.send('link:activity', event))
  const reportActivity = (resolve: () => LinkActivity | undefined) => {
    if (state.shuttingDown || window.isDestroyed() || window.webContents.isDestroyed()) return
    try {
      const edge = resolve()
      if (edge) emitActivity(edge)
    } catch { /* Activity feedback must not change the result of an operation. */ }
  }
  const linkActivity: ReportLinkActivity = (from, to) => reportActivity(() => connections.resolve(from, to))
  // The append path already resolves the current note target against the component's edges.
  const noteAppendActivity = (workspace: string, from: string, to: string) => reportActivity(() => ({ workspace, from, to }))
  requests.linkActivity = linkActivity
  const terminals = new Terminals(event => { if (!window.isDestroyed()) window.webContents.send('terminal:event', event) }, id => {
    if (state.shuttingDown) return
    requests.targetExited(id)
    shellPrompts.delete(id)
    try { const session = registry.get(id); if (session.active) registry.revoke(id); if (session.provider === 'claude') releaseClaudeLaunch(runtimeDir, id) } catch {}
    links.publishLive()
  }, undefined, transport)
  terminals.invocationOf = ptyId => registry.activeInvocation(ptyId)?.id ?? null
  // Each shell's last prompt (OSC 633;A), registered before any launch: the baseline of a raw launch (§6.2 §7) and
  // the end of the raw agent running in it.
  const shellPrompts = new Map<string, LaunchBaseline & { generation: number }>()
  terminals.onShellPrompt(event => {
    shellPrompts.set(event.sessionId, { generation: event.generation, promptRevision: event.promptRevision, promptSeq: event.seq })
    registry.shellPrompt(event)
  })
  const roleList = (workspace: string) => roles(store.workspace(id.parse(workspace)).cwd, join(homedir(), '.stcore', 'roles'))
  // `claude`/`codex` typed in a Terminal card (L4.4): the pipe reserves the invocation with the shell's credentials and
  // main prepares the real launch. The role is the project's default for the provider (`stcore role set`).
  // The last agent command of each Terminal in this run, by its PTY's id (data.agentCommand).
  const agentCommands = new Map<string, AgentCommand>()
  // The cwd each Terminal's shell started in, by its PTY's id.
  const shellCwds = new Map<string, string>()
  // §6.5 §1: the provider each card really launched last in this run; another one than the saved conversation's ends
  // it (card-data.ts), written at once.
  const launchedProviders = new Map<string, string>()
  // Every IPC handler answers only the window's own main frame.
  const handle = (name: string, handler: (...args: any[]) => unknown) => ipcMain.handle(name, (event, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('Origem IPC recusada')
    return handler(...args)
  })
  return { env, runtimeDir, store, conversations, requests, bootCards, window, noteCards, state, links, linkActivity, noteAppendActivity, id, pipeName, transport, registry, terminals, shellPrompts, roleList, agentCommands, shellCwds, launchedProviders, handle }
}
export type Core = ReturnType<typeof createCore>
