import { app, BrowserWindow, ipcMain } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { Store } from '../store'
import { Terminals } from '../terminals'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { instancePipe } from '../pipe'
import { migrateLayout, migrateTitles } from '../card-data'
import { edgeConnections } from '../connections'
import { Conversations } from '../conversations'
import { coalesceLinkActivity, type ReportLinkActivity } from '../link-activity'
import type { LinkActivity } from '../../../packages/protocol'
import type { Environment } from './environment'
import { forwardNoteCards, forwardNoteChanges } from './note-events'

// What the wiring modules share. links: functions a later module provides (the live count, a change
// custom components subscribe to), called only at run time, once every module is wired.
export type Links = {
  publishLive(): void
  // A project was closed or removed: its conversations' credentials end (engine-access.ts).
  pruneAccess(): void
  // The project changed for its components (name, folder, closed or removed).
  componentEvent(workspaceId: string): void
}

// The store (migrated before any launch), the window, the registry and the terminals, in the order they must exist.
export function createCore(env: Environment) {
  mkdirSync(app.getPath('userData'), { recursive: true })
  const store = new Store(join(app.getPath('userData'), 'workspace.sqlite'))
  const requests = new Requests(store.db)
  // §6.1 §5: Terminal cards of a version that ran agents in them become plain ones, once, before any launch.
  for (const workspace of store.list()) { const { layout, changed } = migrateLayout(workspace.layout); if (changed) store.saveLayout(workspace.id, layout) }
  // plano-nomes-unicos: names unique per workspace (open or closed), once, before any name reaches a component.
  for (const workspace of store.list()) {
    const { layout, changes } = migrateTitles(workspace.layout)
    if (!changes.length) continue
    store.saveLayout(workspace.id, layout)
    console.log(`[names] workspace ${workspace.id}: ${changes.map(change => `${change.nodeId} ${JSON.stringify(change.from)} → ${JSON.stringify(change.to)}`).join('; ')}`)
  }
  // §6.5: the Terminal cards the boot opens, in the saved order of workspaces and nodes, taken before any launch.
  // A closed workspace (A4) is not restored.
  const bootCards = store.list().filter(workspace => !workspace.closed).flatMap(workspace => workspace.layout.nodes.filter(node => node.type === 'terminal').map(node => ({ workspaceId: workspace.id, nodeId: node.id })))
  const window = new BrowserWindow({ width: 1450, height: 950, backgroundColor: '#090c10', icon: app.isPackaged ? join(process.resourcesPath, 'icon.ico') : join(app.getAppPath(), 'assets/icon.ico'), title: `staticCore · ${env.instance}`, webPreferences: { preload: join(__dirname, '../preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true } })
  // A component's frame has no network by its CSP, which does not cover WebRTC: no UDP of its own leaves the window.
  window.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  // Main's own requests (a component's staticcore.http) have no page to answer for them: Electron would give the site the
  // person's first certificate. The views that open sites refuse on their own guest.
  app.on('select-client-certificate', (event, contents, _url, _list, callback) => { if (!contents) { event.preventDefault(); callback() } })
  forwardNoteChanges(store, window)
  const noteCards = forwardNoteCards(store, window)
  const state = { shuttingDown: false, closed: false }
  const links: Links = { publishLive() {}, pruneAccess() {}, componentEvent() {} }
  const id = z.string().uuid()
  const pipeName = instancePipe(env.instance), registry = new SessionRegistry(pipeName)
  // Contrato 6.10: filled from the saved layouts, once for one from before it, and kept in step with them.
  const conversations = registry.conversations = new Conversations(store)
  // A connection between two cards is the whole permission (5.34): every request check reads the saved layout.
  const connections = edgeConnections(store, registry)
  requests.connections = connections.connected
  // This window owns the workspaces in this store. Resolve to layout nodes, so that both ends share the pair's limit.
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
    try { registry.revoke(id) } catch {}
    shellCwds.delete(id)
    links.publishLive()
  })
  // The cwd each Terminal's shell started in, by its PTY's id.
  const shellCwds = new Map<string, string>()
  // Every IPC handler answers only the window's own main frame.
  const handle = (name: string, handler: (...args: any[]) => unknown) => ipcMain.handle(name, (event, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('Origem IPC recusada')
    return handler(...args)
  })
  return { env, store, conversations, requests, bootCards, window, noteCards, state, links, linkActivity, noteAppendActivity, id, pipeName, registry, terminals, shellCwds, handle }
}
export type Core = ReturnType<typeof createCore>
