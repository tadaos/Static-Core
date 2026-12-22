import { app, protocol } from 'electron'
import type { AutoResume } from './auto-resume'
import { configureInstance } from './wiring/environment'
import { createCore } from './wiring/core'
import { createLaunches } from './wiring/launches'
import { createDispatcher } from './wiring/dispatcher'
import { wirePortalAndEdges } from './wiring/portal'
import { wireCardSync } from './wiring/card-sync'
import { startPipeServer } from './wiring/pipe-server'
import { wireWorkspaces } from './wiring/ipc-workspaces'
import { wireNoteLink } from './wiring/note-link'
import { wireNoteImage } from './wiring/note-image'
import { wireTerminals } from './wiring/ipc-terminals'
import { agentTerminalCreator } from './wiring/terminal-create'
import { loadPresets } from './presets'
import { wireBoot } from './wiring/boot'
import { wireDelivery } from './wiring/ipc-delivery'
import { wireShutdown } from './wiring/shutdown'
import { wireComponents } from './wiring/components'
import { componentScheme } from './components/protocol'
import { fileScheme } from './files/views'
import { extractorScheme } from './files/extractor'
import { wireFiles } from './wiring/files'
import { wireEngine } from './wiring/engine'
import { wireNotifications } from './wiring/notifications'
import { wireResources } from './wiring/resources'
import { wireWorktrees } from './wiring/worktrees'
import { WebviewAttach } from './webview-attach'

// The main process, composed in the order its parts must exist (each module's comments say why):
// 1. the store, migrated before any launch, with the boot's cards taken; the window; the registry; the terminals and
//    their shell-prompt listener, before any launch;
// 2. the startup launcher, the invocations and every launch;
// 3. the dispatcher and its TUI delivery host;
// 4. PortalViews, then the CDP broker (a Portal command needs its card connected to the agent's);
// 5. the card data main writes, kept in step with the registry;
// 6. the CLI's pipe, which starts the dispatcher and then the boot's auto-resume;
// 7. the renderer's IPC (workspaces, terminals, the boot, delivery, custom components; their scheme is registered
//    before the app is ready; the agent engine, started only when an agent card asks), and last the ordered shutdown
//    and the load.
// A module that needs a later one gets it through core.links or a getter, read only at run time.
const env = configureInstance()
protocol.registerSchemesAsPrivileged([componentScheme, fileScheme, extractorScheme])
if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(() => {
  const core = createCore(env)
  const launches = createLaunches(core)
  const push = wireNotifications(core)
  const services = createDispatcher(core, launches, push)
  const attach = new WebviewAttach(core.window.webContents)
  const edges = wirePortalAndEdges(core, launches, services, attach)
  const files = wireFiles(core, launches, attach, services.dispatcher)
  services.dispatcher.useFiles(files.reads)
  const cards = wireCardSync(core, launches)
  let autoResume: AutoResume | undefined
  const boot = () => autoResume!
  const pipe = startPipeServer(core, launches, services, cards, boot)
  const { creating } = wireWorkspaces(core, launches, edges, cards, boot, files)
  wireNoteLink(core.window)
  wireNoteImage(core.window)
  const { reopen, createTerminal } = wireTerminals(core, launches, cards, creating, boot)
  services.dispatcher.useTerminalCreate(agentTerminalCreator(core.store, createTerminal, () => loadPresets(app.getPath('userData')).presets))
  autoResume = wireBoot(core, launches, services, reopen)
  wireDelivery(core, services, pipe)
  const components = wireComponents(core, launches, services)
  const engine = wireEngine(core, services.dispatcher, push)
  wireWorktrees(core, engine.client)
  wireResources(core, edges, files, components, services.dispatcher, engine.client)
  wireShutdown(core, launches, services, autoResume, pipe, { close() { engine.close(); files.close(); components.close() } })
})
app.on('window-all-closed', () => app.quit())
