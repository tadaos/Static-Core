import { app, dialog, protocol } from 'electron'
import type { BootTerminals } from './boot-terminals'
import { configureInstance } from './wiring/environment'
import { createCore } from './wiring/core'
import { createLaunches } from './wiring/launches'
import { createDispatcher } from './wiring/dispatcher'
import { wirePortalAndEdges } from './wiring/portal'
import { startPipeServer } from './wiring/pipe-server'
import { wireWorkspaces } from './wiring/ipc-workspaces'
import { wireNoteLink } from './wiring/note-link'
import { wireNoteImage } from './wiring/note-image'
import { wireTerminals } from './wiring/ipc-terminals'
import { wireBoot } from './wiring/boot'
import { wireShutdown } from './wiring/shutdown'
import { wireComponents } from './wiring/components'
import { componentScheme } from './components/protocol'
import { fileScheme } from './files/views'
import { extractorScheme } from './files/extractor'
import { wireFiles } from './wiring/files'
import { showcaseScheme } from './showcase/views'
import { wireShowcases } from './wiring/showcase'
import { wireEngine } from './wiring/engine'
import { wireNotifications } from './wiring/notifications'
import { wireResources } from './wiring/resources'
import { wireWorktrees } from './wiring/worktrees'
import { WebviewAttach } from './webview-attach'

// The main process, composed in the order its parts must exist (each module's comments say why):
// 1. the store, migrated before any launch, with the boot's cards taken; the window; the registry; the terminals;
// 2. every launch and startup command;
// 3. the dispatcher (what an agent card's tools reach);
// 4. PortalViews, then the CDP broker (a Portal command needs its card connected to the agent's);
// 5. the pipe of the agent cards' stcore servers;
// 6. the renderer's IPC (workspaces, terminals, custom components; their scheme is registered before the app is ready; the
//    agent engine, started only when an agent card asks), the ordered shutdown and the load; last, the boot's terminals.
// A module that needs a later one gets it through core.links or a getter, read only at run time.
const env = configureInstance()
protocol.registerSchemesAsPrivileged([componentScheme, fileScheme, extractorScheme, showcaseScheme])
if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(() => {
  const core = createCore(env)
  // Opening the app again brings this one forward.
  app.on('second-instance', () => {
    if (core.window.isDestroyed()) return
    if (core.window.isMinimized()) core.window.restore()
    core.window.show(); core.window.focus()
  })
  const launches = createLaunches(core)
  const push = wireNotifications(core)
  const services = createDispatcher(core, push)
  const attach = new WebviewAttach(core.window.webContents)
  const edges = wirePortalAndEdges(core, launches, services, attach)
  const files = wireFiles(core, launches, attach, services.dispatcher)
  services.dispatcher.useFiles(files.reads)
  const showcases = wireShowcases(core, attach, services.dispatcher)
  const pipe = startPipeServer(core, services)
  let bootTerminals: BootTerminals | undefined
  const boot = () => bootTerminals!
  const { creating } = wireWorkspaces(core, launches, edges, boot, files, showcases)
  wireNoteLink(core.window)
  wireNoteImage(core.window)
  const { reopen } = wireTerminals(core, launches, creating, boot)
  bootTerminals = wireBoot(core, reopen)
  const components = wireComponents(core, launches, services)
  const engine = wireEngine(core, services.dispatcher, push)
  wireWorktrees(core, engine.client)
  wireResources(core, edges, files, showcases, components, services.dispatcher, engine.client)
  wireShutdown(core, services, bootTerminals, pipe, {
    async close() {
      const ended = engine.close()
      try { files.close(); showcases.close(); components.close() } finally { await ended }
    }
  })
  void bootTerminals.start(core.bootCards)
}).catch(error => {
  // Without this a failed boot (a database of a newer version) stays as a process with no window that holds the instance.
  console.error('[boot]', error)
  dialog.showErrorBox('O staticCore não abriu', `Não foi possível iniciar o aplicativo.\n\n${error instanceof Error ? error.message : error}`)
  app.exit(1)
})
app.on('window-all-closed', () => app.quit())
