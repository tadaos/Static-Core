import { app, BrowserWindow, dialog, ipcMain, session } from 'electron'
import { accessSync, constants, existsSync, mkdirSync } from 'node:fs'
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { performance } from 'node:perf_hooks'
import { AutoResumeCancelInput, AutoResumeSnapshotInput, CapabilitySchema, DeliveryCaptureInput, DeliveryCaptureResult, DeliveryCaptureSaveInput, PortalNode, ResolveDelivery, WorkspaceNameSchema, type DeliveryQueueSnapshot, CardAreaSchema, LayoutSchema, LaunchSchema, TerminalOptionsSchema, type DeliveryBinding, type Layout, type QueueSnapshot, type ReopenResult, type StartupResult } from '../../packages/protocol'
import { Store } from './store'
import { Terminals, resolveCommand } from './terminals'
import { Requests } from './requests'
import { roles } from './roles'
import { SessionRegistry, type ManagedSession } from './session-registry'
import { applySandboxAcl, instancePipe, startPipe } from './pipe'
import { Dispatcher, type WorkspaceName } from './dispatcher'
import { ClaudeTrust, hashBinary, type ClaudeBinary } from './claude-trust'
import { detectClaudeVersion, prepareClaudeLaunch, releaseClaudeLaunch } from './claude-launch'
import { Invocations } from './invocations'
import { invocationPreparer, type AgentCommand } from './agent-invocation'
import { configureTerminal, migrateLayout, migrateTerminal, withMainData } from './card-data'
import { checkStartup, effectiveCwd, isDirectory, loadPresets, presetFor, secretWarning } from './presets'
import { startupLauncher, type LaunchStartup, type StartupLifecycle } from './startup-launch'
import { AutoResume } from './auto-resume'
import { FixtureCapture } from './delivery/capture'
import { PortalViews } from './portal/views'
import { PortalBroker } from './portal/broker'
import { PortalGrantConfirmation, PortalInterruptInput } from '../../packages/protocol/portal'
import { PortalNavigation } from './portal/navigation'
import { launchBaselines } from './launch-baselines'
import type { LaunchBaseline } from './delivery/host'
import { onConfirmedStart } from './invocation-started'
import { prepareCodexLaunch, detectCodexVersion, codexVersionInfo } from './codex-launch'
import { preferredRole, sessionServices } from './session-services'
import { edgeCapabilities } from './capabilities'
import { NO_AGENT, agentQueue, agentTerminal } from './agent-queue'
import { regrantCard } from './edge-regrant'
import { cardReopener } from './reopen'
import { primerText } from './primer'
import { shellLaunch } from './shell-launch'
import { dispatcherCommand } from '../hooks/settings'

const instance = process.env.STCORE_INSTANCE || (app.isPackaged ? 'stable' : 'dev')
if (!/^[a-zA-Z0-9_-]{1,32}$/.test(instance)) throw new Error('STCORE_INSTANCE inválida')
if (process.env.STCORE_DATA_DIR && !isAbsolute(process.env.STCORE_DATA_DIR)) throw new Error('STCORE_DATA_DIR precisa ser um caminho absoluto')
app.setPath('userData', process.env.STCORE_DATA_DIR || join(app.getPath('appData'), 'staticCore', instance))
// The stcore CLI and the pipe ACL helper live outside the asar when packaged (extraResources).
const cliDirectory = app.isPackaged ? join(process.resourcesPath, 'cli') : join(__dirname, '../cli')
const aclHelper = app.isPackaged ? join(process.resourcesPath, 'pipe-acl.ps1') : join(__dirname, 'pipe-acl.ps1')
// Hooks run the CLI with an absolute external Node (Node 24 is a requirement for now). Without both, sessions get
// no hooks, never see SessionStart, and automatic delivery stays off.
const cliScript = join(cliDirectory, 'index.cjs')
const externalNode = () => (process.env.Path ?? process.env.PATH ?? '').split(delimiter).map(directory => join(directory.replace(/^"|"$/g, ''), 'node.exe')).find(file => existsSync(file))
function hookCommand(shell: 'bash' | 'powershell') {
  const node = externalNode()
  return node && existsSync(cliScript) ? dispatcherCommand(node, cliScript, shell) : null
}
// The dispatcher's reasons (§6.2), as the queue shows them.
const DELIVERY_REASONS: Record<string, string> = {
  target_exited: 'Sessão encerrada.',
  delivery_host_required: 'Entrega automática indisponível nesta execução.',
  paused: 'Entrega pausada neste card.',
  awaiting_session_start: 'O agente ainda está iniciando.',
  delivery_disabled: 'Este terminal não recebe pedidos de LLM (shell ou preset sem entrega).',
  detector_unavailable: 'Entrega automática ainda não validada para este agente.',
  launch_baseline_unavailable: 'Agente iniciado sem referência do prompt do shell: entrega automática desligada.',
  binding_unavailable: 'Card do agente não encontrado no layout.',
  delivery_unknown: 'Um pedido anterior ficou sem confirmação: resolva-o na fila.'
}
if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(() => {
  mkdirSync(app.getPath('userData'), { recursive: true })
  const runtimeDir = join(app.getPath('userData'), 'runtime')
  const store = new Store(join(app.getPath('userData'), 'workspace.sqlite'))
  // Its delivery backfill reads v4 claude/codex cards as they were saved, so it runs before the migration below.
  const requests = new Requests(store.db)
  // §6.1 §5: Terminal cards from before v5 get their preset and startup, once, before any launch.
  for (const workspace of store.list()) { const { layout, changed } = migrateLayout(workspace.layout, workspace.cwd); if (changed) store.saveLayout(workspace.id, layout) }
  // §6.5 §3: the Terminal cards the boot restores, in the saved order of workspaces and nodes, taken before any launch.
  // A closed workspace (A4) is not restored.
  const bootCards = store.list().filter(workspace => !workspace.closed).flatMap(workspace => workspace.layout.nodes.filter(node => node.type === 'terminal').map(node => ({ workspaceId: workspace.id, nodeId: node.id })))
  const window = new BrowserWindow({ width: 1450, height: 950, backgroundColor: '#12151d', title: `staticCore · ${instance}`, webPreferences: { preload: join(__dirname, '../preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true } })
  let shuttingDown = false, closed = false
  const id = z.string().uuid()
  const pipeName = instancePipe(instance)
  const registry = new SessionRegistry(pipeName)
  // Binary identity of each Claude session, captured at launch; the opt-in is matched against it.
  const claudeTrust = new ClaudeTrust(join(app.getPath('userData'), 'claude-trust.json')), claudeBinaries = new Map<string, ClaudeBinary>()
  const terminals = new Terminals(event => { if (!window.isDestroyed()) window.webContents.send('terminal:event', event) }, id => {
    if (shuttingDown) return
    requests.targetExited(id)
    claudeBinaries.delete(id)
    shellPrompts.delete(id)
    try { const session = registry.get(id); if (session.active) registry.revoke(id); if (session.provider === 'claude') releaseClaudeLaunch(runtimeDir, id) } catch {}
    publishLive()
  })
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
  // §6.1 §4: the cards' startup commands run with Enter, except under STCORE_NO_AUTORUN=1 (read once, here).
  // lifecycle: the raw-execution reservation of presets without hooks (§6.2 §7), its baseline the prompt the ticket
  // was typed at (never ticket.seq, which counts any output). Once it runs, the card's remembered edges bind to it.
  const rawLifecycle = registry.startupLifecycle(agentId => requests.targetExited(agentId), (shellId, ticket) => {
    const prompt = shellPrompts.get(shellId)
    if (!prompt || prompt.generation !== ticket.generation) throw new Error('shell_prompt_unknown')
    return { promptRevision: prompt.promptRevision, promptSeq: prompt.promptSeq }
  })
  // §6.5 §1: the provider each card really launched last in this run; another one than the saved conversation's ends
  // it (card-data.ts), written at once.
  const launchedProviders = new Map<string, string>()
  const launchedIn = (shellId: string, provider: string) => {
    launchedProviders.set(shellId, provider)
    try { persistCardData(registry.get(shellId).workspaceId) } catch (error) { console.error('staticCore: card data not saved', error) }
  }
  // A raw execution runs in the card's effective cwd, recorded with it before the Enter (§6.5 §2): a failure there
  // cancels the reservation, and no Enter is written.
  const rawPresets = new Map<string, string>()
  const lifecycle: StartupLifecycle = {
    reserve: (card, ticket) => {
      const reservation = rawLifecycle.reserve(card, ticket)
      try { registry.setExecutionCwd(reservation.binding.agentId, reservation.binding.generation, shellCwds.get(card.sessionId) ?? store.workspace(card.workspaceId).cwd) }
      catch (error) { rawLifecycle.cancelled(reservation, { reason: 'reserve_failed', mayHaveBeenSent: false }); throw error }
      rawPresets.set(reservation.launchId, card.preset)
      return reservation
    },
    submitted: (reservation, info) => {
      rawLifecycle.submitted(reservation, info)
      const preset = rawPresets.get(reservation.launchId)
      rawPresets.delete(reservation.launchId)
      if (preset) launchedIn(reservation.binding.cardId, preset)
    },
    cancelled: (reservation, info) => { rawPresets.delete(reservation.launchId); rawLifecycle.cancelled(reservation, info) }
  }
  const noAutorun = process.env.STCORE_NO_AUTORUN === '1'
  const startup = startupLauncher({ terminals, noAutorun, presets: () => loadPresets(app.getPath('userData')).presets, lifecycle })
  const launchStartup: LaunchStartup = async (card, command, options) => {
    const result = await startup(card, command, options)
    if (result.submitted === true && registry.activeInvocation(card.sessionId)) regrant(card.sessionId)
    return result
  }
  // The shell prompt each agent started from (§6.2), by agent id: TUI delivery's deliveryLaunchBaseline.
  const baselines = launchBaselines(terminals)
  registry.onRevoke(id => baselines.forget(id))
  const invocations = new Invocations(registry, requests, baselines.preparer(invocationPreparer({
    runtimeDir, hookCommand, primer: primerText, binaries: claudeBinaries, hash: hashBinary,
    role: (workspaceId, provider) => {
      const name = preferredRole(store, workspaceId, provider)
      const role = name ? roleList(workspaceId).find(role => role.name === name) : undefined
      if (name && !role) throw new Error(`Role ${name} não encontrada`)
      return role
    },
    resolve: (provider, args) => resolveCommand(provider, process.env, args),
    claudeVersion: () => detectClaudeVersion(resolveCommand('claude')),
    codexVersion: () => detectCodexVersion(),
    remember: (shellId, command) => { agentCommands.set(shellId, command); persistCardData(registry.get(shellId).workspaceId) }
  })))
  // Card names for `stcore` targets, read from the saved layout of the caller's workspace only (Plano §16, L1.2).
  const workspaceNames = (workspaceId: string): WorkspaceName[] => store.workspace(workspaceId).layout.nodes.flatMap(node =>
    node.type === 'terminal' || node.type === 'note' || node.type === 'portal' ? [{ nodeId: node.id, title: node.data.title, type: node.type, ...(node.type === 'terminal' && node.data.sessionId ? { sessionId: node.data.sessionId } : {}) }] : [])
  // Adapters and `stcore check` address the agent (invocation id); its screen is its shell's PTY (agentTerminal).
  const agentScreens = agentTerminal(registry, terminals)
  const dispatcher = new Dispatcher(registry, requests, {}, sessionServices(store, requests, roleList, id => agentScreens.inspect(id)), workspaceNames)
  // TUI delivery (§6.2): the host types into the agent's screen. The preset is the execution's own (an invocation's
  // provider, a raw launch's preset), never the card's current options; an unknown one has no delivery.
  dispatcher.useTuiDelivery({
    terminal: { inspect: (id, options) => agentScreens.inspect(id, options), write: (id, text) => agentScreens.write(id, text) },
    deliveryLaunchBaseline: baselines.get,
    preset: agent => {
      const id = agent.rawPreset ?? (agent.provider === 'pwsh' ? undefined : agent.provider)
      if (!id) return undefined
      const { delivery, detector, hooks } = presetFor(loadPresets(app.getPath('userData')).presets, id)
      return { delivery, detector, hooks }
    }
  })
  // Portal cards (§6.3, B3.3a): PortalViews owns each card's <webview> guest (attach token, partition per workspace,
  // navigation policy). Only a Portal node of an open workspace's saved layout gets one; data.url is main's, written
  // as each navigation commits. Local network: localhost yes, private addresses only by a workspace policy (none yet).
  // Built before the capabilities: a portal grant binds the Portal's current instance and generation.
  const portalNode = (workspace: unknown, node: unknown) => PortalNode.parse({ workspaceId: workspace, portalId: node })
  const portals = new PortalViews({
    embedder: window.webContents,
    ownsNode: node => { try { const workspace = store.workspace(node.workspaceId); return !workspace.closed && workspace.layout.nodes.some(each => each.id === node.portalId && each.type === 'portal') } catch { return false } },
    sessionForPartition: partition => session.fromPartition(partition),
    navigation: new PortalNavigation(() => ({ allowPrivate: false })),
    deactivate: node => { if (!window.isDestroyed()) window.webContents.send('portal:deactivate', { workspaceId: node.workspaceId, portalId: node.portalId }) },
    persistUrl: (node, url) => {
      const layout = store.workspace(node.workspaceId).layout, saved = layout.nodes.find(each => each.id === node.portalId && each.type === 'portal')
      if (!saved) throw new Error('portal_not_found')
      if (saved.data.url === url) return
      saved.data.url = url
      store.saveLayout(node.workspaceId, layout)
    }
  })
  portals.lifecycle.onProgress(progress => { if (!window.isDestroyed()) window.webContents.send('portal:progress', progress) })
  // The Portal's current binding: the canonical snapshot, while its instance is not destroyed.
  const currentPortal = (node: PortalNode) => { try { const state = portals.lifecycle.snapshot(node); return state.destroyed ? undefined : state } catch { return undefined } }
  const capabilities = edgeCapabilities(store, registry, requests, {
    binding: node => currentPortal(node)?.binding,
    onInvalidate: listener => portals.lifecycle.onInvalidate(listener),
    grantChanged: (node, hasGrant) => { const state = currentPortal(node); if (state) portals.lifecycle.update(state.binding, { hasGrant }) }
  })
  // The CDP broker (§6.3, B3.2): an agent's command runs while it is the live, current agent of its card (same
  // workspace and generation; an invocation still its shell's active one), its workspace open, and its edge grants it.
  const portalBroker = new PortalBroker({
    views: portals,
    permits: (actor, binding) => capabilities.permitsPortal(actor, binding),
    live: actor => {
      try {
        const agent = registry.get(actor.agentId), workspace = store.workspace(actor.workspaceId)
        const current = !agent.shellId || registry.activeInvocation(agent.shellId)?.id === agent.id
        return agent.active && current && agent.workspaceId === actor.workspaceId && agent.generation === actor.generation && !workspace.closed && !closing.has(actor.workspaceId)
      } catch { return false }
    },
    revokeNode: node => capabilities.revokePortalNode(node)
  })
  // A revoked grant cancels the Portal's queue, keeping the owner (the broker's own navigation is not its revocation).
  capabilities.onPortalRevoke((node, owner) => portalBroker.permissionRevoked(node, owner))
  dispatcher.usePortal({ broker: portalBroker, lifecycle: portals.lifecycle })
  // Interromper (the card's band) and Fechar/Remover of its workspace: the Portal's grants go and its queue stops.
  const interruptPortals = (workspaceId: string) => {
    for (const node of store.workspace(workspaceId).layout.nodes) if (node.type === 'portal') { try { portalBroker.interrupt(workspaceId, node.id) } catch { /* Nothing granted. */ } }
  }
  // Card data owned by main (card-data.ts): the session ids main set, the registry's association for each card's
  // conversation (§6.5 §1) and the Terminals' last agent commands, else what is saved for the node.
  const withProviderIds = (workspaceId: string, layout: Layout, sessions: 'saved' | 'layout' = 'saved') => withMainData(layout, store.workspace(workspaceId).layout, {
    providerId: sessionId => { try { const session = registry.get(sessionId); return session.providerConfirmed && session.providerId ? session.providerId : undefined } catch { return undefined } },
    // A session of an earlier run (or not a card) is unknown to the registry: what is saved stays.
    agent: sessionId => { try { return registry.associationForCard(sessionId) } catch { return { state: 'unchanged' } } },
    launched: sessionId => launchedProviders.get(sessionId),
    command: sessionId => agentCommands.get(sessionId)
  }, sessions)
  // Written when it changes (SessionStart, a new agent command), in case the renderer does not save the layout again;
  // a card not saved yet gets it on its first save through withProviderIds.
  const persistCardData = (workspaceId: string) => {
    const layout = store.workspace(workspaceId).layout, before = JSON.stringify(layout)
    const after = withProviderIds(workspaceId, JSON.parse(before) as Layout)
    if (JSON.stringify(after) !== before) store.saveLayout(workspaceId, after)
  }
  const rememberProvider = (session: ManagedSession) => persistCardData(session.workspaceId)
  // The remembered edge selection of a card, granted again to whoever holds it now (edge-regrant.ts).
  const regrant = (cardId: string) => {
    try { const { workspaceId } = registry.get(cardId); regrantCard(store.workspace(workspaceId).layout, cardId, (edgeId, selection) => capabilities.authorize(workspaceId, edgeId, selection)) } catch {}
  }
  // An invocation that ended leaves its shell as the card's end again (never from a registry/socket callback's throw).
  registry.onRevoke(id => {
    if (shuttingDown) return
    try { const { shellId } = registry.get(id); if (shellId && registry.get(shellId).active) regrant(shellId) } catch {}
  })
  // A SessionStart that came before `invocation.started`: the card's conversation is persisted once it started.
  onConfirmedStart(invocations, registry, shell => persistCardData(shell.workspaceId))
  // §6.5 §1: a confirmed or invalidated conversation is written at once, before anything else reads the card.
  registry.onAssociation(cardId => {
    try { persistCardData(registry.get(cardId).workspaceId) } catch (error) { console.error('staticCore: card conversation not saved', error) }
  })
  // An agent typed in a card really launched once it started (its process runs), not when it was reserved.
  const lifecycleOf = invocations.connection.bind(invocations)
  invocations.connection = () => {
    const connection = lifecycleOf()
    return { ...connection, rpc: async (shell, method, input) => {
      const result = await connection.rpc(shell, method, input)
      if (method === 'invocation.started') { const agent = registry.activeInvocation(shell.id); if (agent?.invocationState === 'running') launchedIn(shell.id, agent.provider) }
      return result
    } }
  }
  let pipe: { close(): Promise<void> } | null = null, pipeError: string | null = null
  void startPipe({ pipe: pipeName, registry, invocations, applyAcl: () => applySandboxAcl(pipeName, aclHelper), handler: async (session, method, params) => {
    const result = await dispatcher.rpc(session, method, params)
    if (method === 'hook.event' && (params as { event?: unknown }).event === 'SessionStart' && session.providerConfirmed) {
      rememberProvider(session)
      // A new agent in a Terminal card, confirmed: the card's edges bind to it.
      if (session.shellId && session.active && registry.activeInvocation(session.shellId) === session) regrant(session.shellId)
    }
    return result
  } })
    .then(server => { if (shuttingDown) void server.close(); else { pipe = server; dispatcher.start() } }, error => { pipeError = String(error instanceof Error ? error.message : error) })
    .then(() => { if (!shuttingDown) void autoResume.start(bootCards) })
  const handle = (name: string, handler: (...args: any[]) => unknown) => ipcMain.handle(name, (event, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('Origem IPC recusada')
    return handler(...args)
  })
  // Every workspace, the closed ones too (the renderer's "Fechados" list).
  handle('workspace:list', () => store.list())
  // "Abrir projeto": a folder already a project (open, or closed: opened again) is that project, not a second one.
  handle('workspace:create', async () => {
    const result = await dialog.showOpenDialog(window, { title: 'Pasta do projeto', properties: ['openDirectory'] })
    if (result.canceled) return null
    const folder = result.filePaths[0], same = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() === resolve(folder).toLowerCase() : resolve(path) === resolve(folder)
    const known = store.list().find(workspace => same(workspace.cwd))
    if (!known) return store.create(basename(folder), folder)
    if (known.closed) store.setClosed(known.id, false)
    return store.workspace(known.id)
  })
  // A4: the workspace's name and cwd (its modal). The cwd is where its new terminals start (a card's own cwd wins);
  // running ones stay where they are.
  handle('workspace:update', (workspace, input) => {
    const workspaceId = id.parse(workspace), { name, cwd } = z.object({ name: WorkspaceNameSchema, cwd: z.string().trim().min(1).max(1024) }).strict().parse(input)
    if (!isAbsolute(cwd) || !isDirectory(cwd)) throw new Error('A pasta do projeto precisa ser um caminho absoluto existente')
    store.rename(workspaceId, name); store.setCwd(workspaceId, cwd)
    return store.workspace(workspaceId)
  })
  handle('workspace:pick-folder', async (workspace) => {
    const result = await dialog.showOpenDialog(window, { title: 'Pasta do projeto', defaultPath: store.workspace(id.parse(workspace)).cwd, properties: ['openDirectory'] })
    return result.canceled ? null : result.filePaths[0]
  })
  // Fechar: its boot items stop, its terminals end (with their agents), and it leaves the sidebar; nothing is deleted
  // (uncertain requests stay until Remover).
  // The gate comes before the first await: a launch already preparing is refused before it spawns (or spawned and is
  // stopped here). A stop only asks; the workspace closes once every terminal of it was seen ending (its exit revokes
  // the session), else Fechar fails and the workspace stays open with what still runs.
  handle('workspace:close', async workspace => {
    const workspaceId = id.parse(workspace), { layout } = store.workspace(workspaceId)
    if (closing.has(workspaceId)) throw new Error('Este projeto já está sendo fechado')
    closing.add(workspaceId)
    try {
      interruptPortals(workspaceId)
      for (const node of layout.nodes) await autoResume.cancel(workspaceId, node.id)
      await Promise.allSettled([...launching].filter(([, owner]) => owner === workspaceId).map(([started]) => started))
      const running = () => registry.list(workspaceId).filter(session => session.active && !session.shellId)
      await Promise.allSettled(running().map(session => terminals.stop(session.id)))
      for (const until = Date.now() + 5000; running().length && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 100))
      const left = running().length
      if (left) throw new Error(`${left === 1 ? '1 terminal não encerrou' : `${left} terminais não encerraram`}: o projeto continua aberto; tente Fechar de novo`)
      store.setClosed(workspaceId, true)
    } finally { closing.delete(workspaceId); publishLive() }
  })
  handle('workspace:reopen', workspace => { const workspaceId = id.parse(workspace); store.setClosed(workspaceId, false); return store.workspace(workspaceId) })
  // Remover: only a closed workspace, confirmed by typing its name.
  handle('workspace:remove', (workspace, typed) => {
    const workspaceId = id.parse(workspace), { name, closed } = store.workspace(workspaceId)
    if (!closed) throw new Error('Feche o projeto antes de removê-lo')
    if (z.string().parse(typed).trim() !== name) throw new Error('Digite o nome do projeto para confirmar')
    interruptPortals(workspaceId)
    store.remove(workspaceId)
  })
  // Live terminals by workspace (the sidebar's indicator), sent when a terminal starts or ends.
  handle('workspace:live', () => liveCounts())
  function liveCounts() { return Object.fromEntries(store.list().map(workspace => [workspace.id, registry.list(workspace.id).filter(session => session.active && !session.shellId).length])) }
  function publishLive() { if (!window.isDestroyed()) window.webContents.send('workspace:live', liveCounts()) }
  // Nodes main created (terminal:create) that the renderer has not saved yet: it learns them when the call returns,
  // so a save it sent before that (even one crossing the reply) does not remove them.
  const creating = new Map<string, Set<string>>()
  handle('layout:save', (workspace, layout) => {
    const workspaceId = id.parse(workspace), parsed = LayoutSchema.parse(layout), pending = creating.get(workspaceId)
    if (pending?.size) for (const node of store.workspace(workspaceId).layout.nodes) {
      if (!pending.has(node.id)) continue
      if (parsed.nodes.some(other => other.id === node.id)) pending.delete(node.id)
      else parsed.nodes.push(node)
    }
    store.saveLayout(workspaceId, withProviderIds(workspaceId, parsed))
  })
  // A drawn Terminal (A1c, §6.1 §8): the shell starts in the card's effective cwd, main saves the node (as Reabrir
  // does) and runs its startup with Enter.
  handle('terminal:create', async (workspace, input, rawArea) => {
    const workspaceId = id.parse(workspace), options = TerminalOptionsSchema.parse(input), area = CardAreaSchema.parse(rawArea)
    const workspaceCwd = store.workspace(workspaceId).cwd, presets = loadPresets(app.getPath('userData')).presets
    const nodeId = randomUUID()
    const cwd = options.cwd?.trim() ? options.cwd.trim() : undefined
    // Validated as card:configure does, before anything starts.
    const draft: Layout = { nodes: [{ id: nodeId, type: 'terminal', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: options.title, program: 'pwsh' } }], edges: [] }
    configureTerminal(draft, nodeId, options, presets, isDirectory)
    const session = await launch(workspaceId, 'pwsh', null, undefined, effectiveCwd(cwd, workspaceCwd))
    const pending = creating.get(workspaceId) ?? new Set<string>()
    creating.set(workspaceId, pending.add(nodeId))
    try {
      const layout = store.workspace(workspaceId).layout
      layout.nodes.push({ id: nodeId, type: 'terminal', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { ...draft.nodes[0].data, sessionId: session.id } })
      store.saveLayout(workspaceId, layout)
    } catch (error) { pending.delete(nodeId); void terminals.stop(session.id).catch(() => {}); throw error }
    // The node is saved: the renderer must learn it, so a startup that throws is reported as not run.
    const startup: StartupResult = await launchStartup({ workspaceId, nodeId, sessionId: session.id, preset: options.preset }, options.startup)
      .catch(() => ({ prefilled: false, submitted: false, reason: 'rejected' }) as const)
    return { nodeId, sessionId: session.id, startup }
  })
  handle('presets:list', () => loadPresets(app.getPath('userData')))
  handle('presets:check', startup => checkStartup(startup))
  handle('card:configure', (workspace, node, options) => {
    const workspaceId = id.parse(workspace), parsed = TerminalOptionsSchema.parse(options)
    store.saveLayout(workspaceId, configureTerminal(store.workspace(workspaceId).layout, id.parse(node), parsed, loadPresets(app.getPath('userData')).presets, isDirectory))
    return { warning: secretWarning(parsed.startup) }
  })
  handle('note:save',(workspace, note, content, revision) => store.saveNote(id.parse(workspace), id.parse(note), z.string().max(65536).parse(content), z.number().int().nonnegative().parse(revision)))
  handle('role:list', workspace => roleList(workspace).map(({ instructions: _, ...role }) => role))
  handle('terminal:launch', async input => {
    const args = LaunchSchema.parse(input)
    // An explicit choice wins; otherwise the role a session asked for the next session (role.set).
    // undefined = the project's default (set by `stcore role set`); null = the user explicitly chose no role.
    const roleName = args.role !== undefined ? args.role : args.program === 'pwsh' ? null : preferredRole(store, args.workspaceId, args.program)
    return launch(args.workspaceId, args.program, roleName)
  })
  // resume: the provider conversation to continue ("Continuar conversa"); the role is looked up again by name, so its
  // hash is recomputed. The registry pre-binds the id, but only the SessionStart hook confirms it (L1.3b).
  // Launches still preparing (version probes, hashing) when the app starts closing; the shutdown waits for them.
  // Each one with its workspace: Fechar waits for that workspace's own.
  const launching = new Map<Promise<unknown>, string>()
  // Workspaces Fechar is closing (A4): from its first step on, no launch of theirs starts, and one already preparing is
  // refused right before it registers and spawns.
  const closing = new Set<string>()
  const closedError = () => new Error('Projeto fechado: abra-o de novo para iniciar terminais')
  // cwd: a Terminal card's effective cwd (§6.1 §1), the workspace's when absent; remembered for its agents' cwd.
  function launch(workspaceId: string, program: 'pwsh' | 'claude' | 'codex', roleName: string | null, resume?: string, cwd?: string) {
    if (shuttingDown) return Promise.reject(new Error('O app está encerrando: nenhum terminal novo foi aberto'))
    if (closing.has(workspaceId)) return Promise.reject(closedError())
    const started = prepareAndLaunch(workspaceId, program, roleName, resume, cwd)
    launching.set(started, workspaceId)
    void started.catch(() => {}).finally(() => launching.delete(started))
    return started
  }
  async function prepareAndLaunch(workspaceId: string, program: 'pwsh' | 'claude' | 'codex', roleName: string | null, resume?: string, cwd?: string) {
    const workspace = store.workspace(workspaceId)
    if (workspace.closed) throw closedError()
    const role = roleName ? roleList(workspace.id).find(role => role.name === roleName) : undefined
    if (roleName && !role) throw new Error(`Role ${roleName} não encontrada`)
    if (role && program === 'pwsh') throw new Error('Role disponível apenas para agentes')
    if (resume && program === 'pwsh') throw new Error('Shell comum não tem conversa para continuar')
    const sessionId = randomUUID()
    let options: string[] = [], launchEnv: Record<string, string> = {}, providerId: string | undefined = resume, version: string | null = null, binary: ClaudeBinary | undefined
    // One cleanup for every step up to the spawn. prepareClaudeLaunch removes its own files when it fails; after it
    // succeeds they are released here.
    let prepared = false, registered = false
    try {
      if (program === 'claude') {
        const claude = await prepareClaudeLaunch({ sessionId, cwd: workspace.cwd, roleText: role?.instructions, dispatcherCommand: hookCommand('bash'), runtimeDir, resume })
        prepared = true
        options = claude.args; launchEnv = claude.env; providerId = claude.providerId; version = claude.version
        binary = { version, sha256: version ? await hashBinary(resolveCommand('claude').file) : null }
      } else if (program === 'codex') {
        // Primer before the role in developer_instructions (L2.2); the card's hash stays the role's.
        options = prepareCodexLaunch({ primerText: primerText('codex'), roleText: role?.instructions, dispatcherCommand: hookCommand('powershell'), resume }).args
        version = await detectCodexVersion()
      } else {
        // `claude`/`codex` typed in the card are functions that hand the invocation to `stcore agent` (L4.4).
        // Under the smoke, the shell does not touch the user's PowerShell history (shell-launch.ts).
        const shell = shellLaunch(externalNode(), cliScript, { isolated: process.env.STCORE_SHELL_ISOLATION === '1' })
        options = shell.args; launchEnv = shell.env
      }
      // Fechar may have started during the awaits above: checked again with nothing registered or spawned yet.
      if (closing.has(workspace.id) || store.workspace(workspace.id).closed) throw closedError()
      // The registry entry exists before the spawn, so the session's first hook can already authenticate.
      const session = registry.create(workspace.id, program, { id: sessionId, providerId, version: version ?? undefined })
      registered = true
      if (role) session.role = { name: role.name, hash: role.hash, source: role.source, path: role.path }
      if (binary) claudeBinaries.set(sessionId, binary)
      const directory = program === 'pwsh' && cwd ? cwd : workspace.cwd
      if (program === 'pwsh') shellCwds.set(sessionId, directory)
      // A legacy direct card is its own agent, with no shell prompt before it runs.
      else baselines.direct(sessionId)
      terminals.launch(workspace.id, program, directory, { args: options, env: { ...launchEnv, ...registry.environment(sessionId) }, id: sessionId, generation: session.generation, pathPrepend: existsSync(cliDirectory) ? [cliDirectory] : [] })
      publishLive()
      return { id: sessionId, generation: session.generation, version, ...(role ? { role: { name: role.name, source: role.source, path: role.path, hash: role.hash } } : {}) }
    } catch (error) {
      if (registered) registry.revoke(sessionId)
      claudeBinaries.delete(sessionId)
      if (prepared) releaseClaudeLaunch(runtimeDir, sessionId)
      throw error
    }
  }
  const reopen = cardReopener({
    layout: workspaceId => store.workspace(workspaceId).layout,
    // Reopen sets the card's new session: main's own write.
    save: (workspaceId, layout) => store.saveLayout(workspaceId, withProviderIds(workspaceId, layout, 'layout')),
    sessions: workspaceId => registry.list(workspaceId),
    launch: (workspaceId, program, roleName, cwd) => launch(workspaceId, program, roleName, undefined, cwd),
    stop: sessionId => terminals.stop(sessionId),
    workspaceCwd: workspaceId => store.workspace(workspaceId).cwd,
    presets: () => loadPresets(app.getPath('userData')).presets,
    launchStartup,
    authorize: (workspaceId, edgeId, selection) => capabilities.authorize(workspaceId, edgeId, selection)
  })
  // Reabrir/Continuar cancel the card's boot item and wait for it first (§6.5 §3); never a second Enter beside it.
  handle('terminal:reopen', async (workspace, node, resume): Promise<ReopenResult> => {
    const workspaceId = id.parse(workspace), nodeId = id.parse(node), options = { resume: z.boolean().parse(resume) }
    await autoResume.cancel(workspaceId, nodeId)
    return reopen(workspaceId, nodeId, options)
  })
  // §6.5 §3: the boot's serial queue, through reopen only. It starts once the pipe settled (an agent typed in a card
  // reserves its invocation through it).
  const waitBinding = async (workspaceId: string, nodeId: string, cardId: string, signal: AbortSignal): Promise<DeliveryBinding | null> => {
    while (!signal.aborted) {
      try {
        if (!registry.get(cardId).active) return null
        const agent = registry.activeInvocation(cardId)
        if (agent?.invocationState === 'running') return { workspaceId, nodeId, cardId, agentId: agent.id, generation: agent.generation }
      } catch { return null }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return null
  }
  const autoResume = new AutoResume({
    clock: { now: () => performance.now(), wallNow: () => Date.now() },
    deadline: (at, parent) => AbortSignal.any([parent, AbortSignal.timeout(Math.max(0, Math.ceil(at - performance.now())))]),
    noAutorun,
    card: (workspaceId, nodeId) => {
      try {
        const workspace = store.workspace(workspaceId), node = workspace.layout.nodes.find(node => node.id === nodeId)
        if (node?.type !== 'terminal' || registry.list(workspaceId).some(session => session.id === node.data.sessionId && session.active)) return undefined
        const data = migrateTerminal(node.data, workspace.cwd)
        return { preset: String(data.preset), startup: typeof data.startup === 'string' ? data.startup : '', autoResume: data.autoResume === true, agent: Boolean(data.agent) }
      } catch { return undefined }
    },
    reopen: (workspaceId, nodeId, { resume, enter, signal }) => reopen(workspaceId, nodeId, { resume, enter, signal }),
    waitBinding,
    observeReady: (binding, signal) => dispatcher.observeResumeReady(binding, signal),
    providers: preset => { const { detector } = presetFor(loadPresets(app.getPath('userData')).presets, preset); return { detector: detector === 'claude' || detector === 'codex' } },
    association: cardId => { try { return registry.associationForCard(cardId).state } catch { return 'unchanged' } },
    emit: progress => { if (!window.isDestroyed()) window.webContents.send('auto-resume:progress', progress) }
  })
  handle('auto-resume:state', workspace => autoResume.snapshot(AutoResumeSnapshotInput.parse({ workspaceId: workspace }).workspaceId))
  handle('auto-resume:cancel', (workspace, node) => { const input = AutoResumeCancelInput.parse({ workspaceId: workspace, nodeId: node }); return autoResume.cancel(input.workspaceId, input.nodeId) })
  // Dev only (6.2): a real delivery fixture from a card's agent screen, sanitized by FixtureCapture. Main fixes where it
  // goes (the checkout's fixtures, never a path from the renderer) and offers it only in an unpackaged run whose
  // checkout is writable. The card's binding is resolved from main's layout (node.sessionId -> its card -> its current
  // agent), checked before and after each read; the save takes only the preview's id and digest, once confirmed.
  const fixtures = join(app.getAppPath(), 'src', 'main', 'fixtures')
  const captureAvailable = () => { if (app.isPackaged) return false; try { accessSync(fixtures, constants.W_OK); return true } catch { return false } }
  const capture = new FixtureCapture({
    fixturesRoot: join(fixtures, 'delivery'),
    inspect: (agentId, options) => agentScreens.inspect(agentId, options),
    resolve: input => {
      const node = store.workspace(input.workspaceId).layout.nodes.find(node => node.id === input.nodeId && node.type === 'terminal')
      const cardId = node?.data.sessionId, agent = cardId ? registry.agentForCard(cardId) : undefined
      if (!cardId || !agent || agent.workspaceId !== input.workspaceId || (agent.provider !== 'claude' && agent.provider !== 'codex')) return undefined
      return { binding: { workspaceId: input.workspaceId, nodeId: input.nodeId, cardId, agentId: agent.id, generation: agent.generation }, preset: agent.provider }
    }
  })
  handle('portal:create', (workspace, node) => {
    const target = portalNode(workspace, node), saved = store.workspace(target.workspaceId).layout.nodes.find(each => each.id === target.portalId)
    return portals.create(target, typeof saved?.data.url === 'string' && saved.data.url ? saved.data.url : undefined)
  })
  handle('portal:bounds', input => portals.updateBounds(input))
  handle('portal:navigate', input => portals.navigate(input))
  handle('portal:history', input => portals.history(input))
  handle('portal:state', (workspace, node) => { try { return portals.lifecycle.snapshot(portalNode(workspace, node)) } catch { return null } })
  handle('portal:destroy', (workspace, node) => { try { portals.destroy(portals.lifecycle.snapshot(portalNode(workspace, node)).binding) } catch { /* Already gone. */ } })
  // The human's controls over an agent driving the page (B3.3b): Interromper needs no binding (it revokes the node's
  // grants and cancels its queue); Retomar automação, after the user closed DevTools, gives the page a new generation.
  handle('portal:interrupt', input => { const node = PortalInterruptInput.parse(input); portalBroker.interrupt(node.workspaceId, node.portalId) })
  handle('portal:recover', input => { portalBroker.recover(PortalNode.parse(input)) })
  handle('delivery:capture:available', () => captureAvailable())
  handle('delivery:capture', async input => {
    if (!captureAvailable()) throw new Error('capture_unavailable')
    return DeliveryCaptureResult.parse(await capture.capture(DeliveryCaptureInput.parse(input)))
  })
  handle('delivery:capture:save', async input => {
    if (!captureAvailable()) throw new Error('capture_unavailable')
    const { captureId, confirmed, digest } = DeliveryCaptureSaveInput.parse(input)
    return capture.save(captureId, { confirmed, digest })
  })
  handle('terminal:snapshot', session => terminals.snapshot(id.parse(session)))
  handle('terminal:input', (session, data) => terminals.input(id.parse(session), z.string().max(65536).parse(data)))
  // Pre-typed agent command (L4.4): written at the shell's idle prompt, never with Enter; false when it gave up.
  // The renderer only needs whether the text was typed; the ticket is for submit, in main (launchStartup, A1c).
  handle('terminal:prefill', async (session, text) => (await terminals.prefill(id.parse(session), z.string().max(512).parse(text))).ok)
  handle('terminal:resize', (session, cols, rows) => terminals.resize(id.parse(session), z.number().int().min(10).max(400).parse(cols), z.number().int().min(3).max(200).parse(rows)))
  handle('terminal:stop', session => terminals.stop(id.parse(session)))
  // Why automatic delivery to this agent is off, if it is; shown next to its queue. The dispatcher decides (§6.2);
  // main adds only the pipe's state, and the Claude binary's trust as information (never a gate).
  const deliveryStatus = (session: ManagedSession): QueueSnapshot['delivery'] => explained(session, dispatcher.deliveryStatus(session.id))
  // The dispatcher's reason (a code) in words, gated by the pipe; the Claude binary's trust as information only.
  const explained = (session: ManagedSession, { enabled, reason }: { enabled: boolean; reason: string | null }): QueueSnapshot['delivery'] => {
    if (pipeError) return { enabled: false, reason: `Pipe do CLI indisponível: ${pipeError}` }
    if (!pipe) return { enabled: false, reason: 'Pipe do CLI ainda não está pronto.' }
    const binary = claudeBinaries.get(session.id), trust = claudeTrust.state(binary)
    const offer = session.version && binary?.sha256 && (trust === 'available' || trust === 'trusted') ? { trust: { state: trust, version: session.version, sha256: binary.sha256 } } : {}
    const why = reason === 'provider_session_changed' ? `A sessão do agente mudou (/clear, fork ou resume): ${session.shellId ? 'rode o agente de novo neste terminal' : 'abra um novo terminal'} para voltar a receber pedidos.` : reason && (DELIVERY_REASONS[reason] ?? `Entrega automática desligada: ${reason}`)
    return { enabled, reason: enabled ? (session.deliveryReason ? `Última tentativa adiada: ${session.deliveryReason}` : null) : why, ...offer }
  }
  // The card's Fila (6.2 §5-§6), by its stable node: the dispatcher's snapshot (shown with no agent too, for an uncertain
  // request still blocking the card), its reasons in words, and the agent's version information.
  const queueSnapshot = (workspaceId: string, nodeId: string): DeliveryQueueSnapshot => {
    const snapshot = dispatcher.queueState({ workspaceId, nodeId })
    const agent = snapshot.agent ? registry.get(snapshot.agent.binding.agentId) : undefined
    const { blockedBy } = snapshot.delivery
    if (!agent) return { ...snapshot, delivery: { enabled: false, reason: blockedBy.length ? DELIVERY_REASONS.delivery_unknown : NO_AGENT, blockedBy } }
    const status = explained(agent, snapshot.delivery)
    return { ...snapshot, delivery: { ...status, enabled: status.enabled && !blockedBy.length, blockedBy, ...(agent.provider === 'codex' ? { codexVersion: codexVersionInfo(agent.version) } : {}) } }
  }
  // By card (L4.4 F3): the card's current agent, captured once; the actions name the agent the user saw.
  const queues = agentQueue({ registry, requests, delivery: agent => ({ ...deliveryStatus(agent), ...(agent.provider === 'codex' ? { codexVersion: codexVersionInfo(agent.version) } : {}) }) })
  handle('queue:state', (workspace, node): DeliveryQueueSnapshot => queueSnapshot(id.parse(workspace), id.parse(node)))
  // The three actions on an uncertain request (6.2 §6), as the workspace's local operator: the original binding of the
  // row seen, and for resend the card's current agent the user confirmed (expectedTarget).
  handle('delivery:resolve', input => { const parsed = ResolveDelivery.parse(input); store.workspace(parsed.binding.workspaceId); return dispatcher.resolveDelivery(parsed, { actor: 'desktop', workspaceId: parsed.binding.workspaceId, source: 'desktop' }) })
  // Opt-in per binary + version + adapter, only from the renderer; it never skips readiness checks.
  handle('claude:trust', (card, expected, trusted) => {
    const agent = queues.agent(id.parse(card), id.parse(expected)), binary = claudeBinaries.get(agent.id)
    if (agent.provider !== 'claude' || !binary) throw new Error('Sessão sem binário do Claude identificado')
    if (z.boolean().parse(trusted)) claudeTrust.grant(binary); else claudeTrust.revoke(binary)
  })
  handle('queue:pause', (card, expected, paused) => dispatcher.pauseCard(id.parse(card), id.parse(expected), z.boolean().parse(paused)))
  const queueRow = (card: unknown, expected: unknown, requestId: unknown) => queues.row(id.parse(card), id.parse(expected), z.string().max(80).parse(requestId))
  // Atomic in SQL: only queued+pending rows are withdrawn; the dispatcher revalidates the same state in onAttempt.
  handle('queue:cancel', (card, expected, requestId) => { requests.operatorCancel(queueRow(card, expected, requestId).id) })
  handle('edge:status', workspace => capabilities.status(id.parse(workspace)))
  // confirmation: the proof the renderer froze from the edge status before its identity dialog (portal only); an old
  // one is refused by authorize (agent_changed / portal_generation_changed), never taken as the current identity.
  handle('edge:authorize', (workspace, edgeId, selection, confirmation) => capabilities.authorize(id.parse(workspace), z.string().max(200).parse(edgeId), z.array(CapabilitySchema).max(4).parse(selection),
    confirmation === undefined ? undefined : PortalGrantConfirmation.parse(confirmation)))
  handle('edge:revoke', (workspace, edgeId) => capabilities.revoke(id.parse(workspace), z.string().max(200).parse(edgeId)))
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  app.on('before-quit', event => {
    if (closed) return
    event.preventDefault()
    if (shuttingDown) return
    shuttingDown = true
    // Layout saves the renderer already sent land first. Pending deliveries may still record an uncertain outcome: wait
    // for them before closing the pipe and the db. Terminals end with their whole process tree before the db closes.
    // Launches in flight either spawn before terminals.close (and are ended with the rest) or are refused by it.
    // The boot's queue and its observers stop first (§6.5 §3); an item in a launch ends with it, bounded.
    const resumed = Promise.race([autoResume.close(), new Promise(resolve => setTimeout(resolve, 5000))])
    const launched = resumed.then(() => Promise.race([Promise.allSettled([...launching.keys()]), new Promise(resolve => setTimeout(resolve, 10000))]))
    void flushLayout().then(() => launched).then(() => dispatcher.close()).catch(() => {}).then(() => invocations.close()).catch(() => {}).then(() => pipe?.close()).catch(() => {})
      .then(() => { registry.close(); return terminals.close() }).catch(() => {}).finally(() => {
        store.close()
        closed = true; app.quit()
      })
  })
  // The window's X goes through the same ordered shutdown, with the renderer still alive to flush its saves.
  window.on('close', event => { if (!closed) { event.preventDefault(); app.quit() } })
  // A renderer that does not answer (crashed, still loading) is not waited for.
  const flushLayout = () => window.isDestroyed() ? Promise.resolve() : new Promise<void>(resolve => {
    const done = (event?: Electron.IpcMainEvent) => {
      if (event && event.sender !== window.webContents) return
      ipcMain.removeListener('app:flushed', done); clearTimeout(timer); resolve()
    }
    const timer = setTimeout(done, 2000)
    ipcMain.on('app:flushed', done)
    window.webContents.send('app:flush')
  })
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
})
app.on('window-all-closed', () => app.quit())
