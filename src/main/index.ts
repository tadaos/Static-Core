import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { existsSync, mkdirSync } from 'node:fs'
import { basename, delimiter, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CapabilitySchema, LayoutSchema, LaunchSchema, type Layout, type QueueSnapshot, type ReopenResult } from '../../packages/protocol'
import { Store } from './store'
import { Terminals, resolveCommand } from './terminals'
import { Requests } from './requests'
import { roles } from './roles'
import { SessionRegistry, type ManagedSession } from './session-registry'
import { applySandboxAcl, instancePipe, startPipe } from './pipe'
import { Dispatcher, type WorkspaceName } from './dispatcher'
import { createClaudeDelivery } from './claude-delivery'
import { CLAUDE_VERSIONS } from './claude-readiness'
import { ClaudeTrust, hashBinary, type ClaudeBinary } from './claude-trust'
import { prepareClaudeLaunch, releaseClaudeLaunch } from './claude-launch'
import { createCodexDelivery } from './codex-delivery'
import { prepareCodexLaunch } from './codex-launch'
import { preferredRole, sessionServices } from './session-services'
import { edgeCapabilities } from './capabilities'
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
function hookCommand(shell: 'bash' | 'powershell') {
  const cli = join(cliDirectory, 'index.cjs')
  const node = (process.env.Path ?? process.env.PATH ?? '').split(delimiter).map(directory => join(directory.replace(/^"|"$/g, ''), 'node.exe')).find(file => existsSync(file))
  return node && existsSync(cli) ? dispatcherCommand(node, cli, shell) : null
}
if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(() => {
  mkdirSync(app.getPath('userData'), { recursive: true })
  const runtimeDir = join(app.getPath('userData'), 'runtime')
  const store = new Store(join(app.getPath('userData'), 'workspace.sqlite'))
  const requests = new Requests(store.db)
  const window = new BrowserWindow({ width: 1450, height: 950, backgroundColor: '#12151d', title: `staticCore · ${instance}`, webPreferences: { preload: join(__dirname, '../preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } })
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
    try { const session = registry.get(id); if (session.active) registry.revoke(id); if (session.provider === 'claude') releaseClaudeLaunch(runtimeDir, id) } catch {}
  })
  // Codex delivery (queue/bootstrap) stays disabled until its adapter lands.
  const roleList = (workspace: string) => roles(store.workspace(id.parse(workspace)).cwd, join(homedir(), '.stcore', 'roles'))
  // Card names for `stcore` targets, read from the saved layout of the caller's workspace only (Plano §16, L1.2).
  const workspaceNames = (workspaceId: string): WorkspaceName[] => store.workspace(workspaceId).layout.nodes.flatMap(node =>
    node.type === 'terminal' || node.type === 'note' ? [{ nodeId: node.id, title: node.data.title, type: node.type, ...(node.data.sessionId ? { sessionId: node.data.sessionId } : {}) }] : [])
  // Codex delivery needs a bound provider id and a bootstrapped session; no hooks or bootstrap are triggered yet.
  const dispatcher = new Dispatcher(registry, requests, {
    claude: createClaudeDelivery({ terminals, version: id => claudeTrust.rules(claudeBinaries.get(id)) }),
    codex: createCodexDelivery({ registry, inspect: id => terminals.inspect(id) })
  }, sessionServices(store, requests, roleList, id => terminals.inspect(id)), workspaceNames)
  const capabilities = edgeCapabilities(store, registry, requests)
  // data.providerId belongs to main (L1.3, "Continuar conversa"): the id the session's SessionStart confirmed in this
  // run, else the one already saved for the node. Whatever the renderer sends is ignored.
  const withProviderIds = (workspaceId: string, layout: Layout) => {
    const saved = new Map(store.workspace(workspaceId).layout.nodes.map(node => [node.id, node.data.providerId]))
    const confirmed = new Map(registry.list(workspaceId).flatMap(session => session.providerConfirmed && session.providerId ? [[session.id, session.providerId] as const] : []))
    for (const node of layout.nodes) {
      const providerId = (node.data.sessionId ? confirmed.get(node.data.sessionId) : undefined) ?? saved.get(node.id)
      delete node.data.providerId
      if (node.type === 'terminal' && typeof providerId === 'string') node.data.providerId = providerId
    }
    return layout
  }
  // Written when SessionStart arrives, in case the renderer does not save the layout again; a card not saved yet gets
  // it on its first save through withProviderIds.
  const rememberProvider = (session: ManagedSession) => {
    const layout = store.workspace(session.workspaceId).layout
    if (layout.nodes.some(node => node.data.sessionId === session.id && node.data.providerId !== session.providerId)) store.saveLayout(session.workspaceId, withProviderIds(session.workspaceId, layout))
  }
  let pipe: { close(): Promise<void> } | null = null, pipeError: string | null = null
  void startPipe({ pipe: pipeName, registry, applyAcl: () => applySandboxAcl(pipeName, aclHelper), handler: async (session, method, params) => {
    const result = await dispatcher.rpc(session, method, params)
    if (method === 'hook.event' && (params as { event?: unknown }).event === 'SessionStart' && session.providerConfirmed) rememberProvider(session)
    return result
  } })
    .then(server => { if (shuttingDown) void server.close(); else { pipe = server; dispatcher.start() } }, error => { pipeError = String(error instanceof Error ? error.message : error) })
  const handle = (name: string, handler: (...args: any[]) => unknown) => ipcMain.handle(name, (event, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('Origem IPC recusada')
    return handler(...args)
  })
  handle('workspace:list', () => store.list())
  handle('workspace:create', async () => {
    const result = await dialog.showOpenDialog(window, { title: 'Pasta do projeto', properties: ['openDirectory'] })
    if (result.canceled) return null
    return store.create(basename(result.filePaths[0]), result.filePaths[0])
  })
  handle('layout:save', (workspace, layout) => { const workspaceId = id.parse(workspace); store.saveLayout(workspaceId, withProviderIds(workspaceId, LayoutSchema.parse(layout))) })
  handle('note:save', (workspace, note, content, revision) => store.saveNote(id.parse(workspace), id.parse(note), z.string().max(65536).parse(content), z.number().int().nonnegative().parse(revision)))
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
  async function launch(workspaceId: string, program: 'pwsh' | 'claude' | 'codex', roleName: string | null, resume?: string) {
    const workspace = store.workspace(workspaceId)
    const role = roleName ? roleList(workspace.id).find(role => role.name === roleName) : undefined
    if (roleName && !role) throw new Error(`Role ${roleName} não encontrada`)
    if (role && program === 'pwsh') throw new Error('Role disponível apenas para agentes')
    if (resume && program === 'pwsh') throw new Error('Shell comum não tem conversa para continuar')
    const sessionId = randomUUID()
    let options: string[] = [], providerId: string | undefined = resume, version: string | null = null, binary: ClaudeBinary | undefined
    if (program === 'claude') {
      const prepared = await prepareClaudeLaunch({ sessionId, cwd: workspace.cwd, roleText: role?.instructions, dispatcherCommand: hookCommand('bash'), runtimeDir, resume })
      options = prepared.args; providerId = prepared.providerId; version = prepared.version
      binary = { version, sha256: version ? await hashBinary(resolveCommand('claude').file) : null }
    } else if (program === 'codex') {
      // Hooks per invocation; Codex asks the user to review their trust natively. No bootstrap turn is sent:
      // the session becomes deliverable after a human turn (UserPromptSubmit + Stop of the same turn).
      options = prepareCodexLaunch({ roleText: role?.instructions, dispatcherCommand: hookCommand('powershell'), bootstrap: false, resume }).args
    }
    // The registry entry exists before the spawn, so the session's first hook can already authenticate.
    const session = registry.create(workspace.id, program, { id: sessionId, providerId, version: version ?? undefined })
    if (role) session.role = { name: role.name, hash: role.hash, source: role.source, path: role.path }
    if (binary) claudeBinaries.set(sessionId, binary)
    try {
      terminals.launch(workspace.id, program, workspace.cwd, { args: options, env: registry.environment(sessionId), id: sessionId, generation: session.generation, pathPrepend: existsSync(cliDirectory) ? [cliDirectory] : [] })
    } catch (error) {
      registry.revoke(sessionId); claudeBinaries.delete(sessionId)
      if (program === 'claude') releaseClaudeLaunch(runtimeDir, sessionId)
      throw error
    }
    return { id: sessionId, generation: session.generation, version, ...(role ? { role: { name: role.name, source: role.source, path: role.path, hash: role.hash } } : {}) }
  }
  // "Reabrir" (resume=false) or "Continuar conversa" (resume=true) for a card whose session ended or belongs to an
  // earlier run (Plano §16, L1.3). The node keeps its id and edges; the capabilities the user last chose on those edges
  // (data.capabilities) are granted again, through the same authorize path, wherever the other end is live.
  handle('terminal:reopen', async (workspaceInput, nodeInput, resumeInput): Promise<ReopenResult> => {
    const workspaceId = id.parse(workspaceInput), nodeId = id.parse(nodeInput), resume = z.boolean().parse(resumeInput)
    const node = store.workspace(workspaceId).layout.nodes.find(node => node.id === nodeId)
    if (node?.type !== 'terminal') throw new Error('Card de terminal inexistente')
    const previous = registry.list(workspaceId).find(session => session.id === node.data.sessionId)
    if (previous?.active) throw new Error('O terminal deste card ainda está ativo')
    const program = LaunchSchema.shape.program.parse(previous?.provider ?? node.data.program ?? node.data.title)
    if (resume && typeof node.data.providerId !== 'string') throw new Error('Este card não tem conversa registrada para continuar')
    const role = node.data.role as { name?: string } | undefined
    const session = await launch(workspaceId, program, role?.name ?? null, resume ? String(node.data.providerId) : undefined)
    // Edges are authorized against the saved layout, so the new session id goes there first.
    const layout = store.workspace(workspaceId).layout, saved = layout.nodes.find(node => node.id === nodeId)
    if (!saved) { terminals.stop(session.id); throw new Error('O card foi removido durante a reabertura') }
    const { role: _, ...data } = saved.data
    saved.data = { ...data, program, sessionId: session.id, ...(session.role ? { role: session.role } : {}) }
    store.saveLayout(workspaceId, withProviderIds(workspaceId, layout))
    const granted: ReopenResult['granted'] = {}
    for (const edge of layout.edges) {
      const remembered = edge.data?.capabilities ?? []
      if (!remembered.length || (edge.source !== nodeId && edge.target !== nodeId)) continue
      // The other end may be closed; its own reopen grants the edge later. The label shows what is in effect.
      try { granted[edge.id] = capabilities.authorize(workspaceId, edge.id, remembered) } catch {}
    }
    return { session, program, granted }
  })
  handle('terminal:snapshot', session => terminals.snapshot(id.parse(session)))
  handle('terminal:input', (session, data) => terminals.input(id.parse(session), z.string().max(65536).parse(data)))
  handle('terminal:resize', (session, cols, rows) => terminals.resize(id.parse(session), z.number().int().min(10).max(400).parse(cols), z.number().int().min(3).max(200).parse(rows)))
  handle('terminal:stop', session => terminals.stop(id.parse(session)))
  // Why automatic delivery to this session is off, if it is; shown next to its queue.
  const deliveryStatus = (sessionId: string): QueueSnapshot['delivery'] => {
    const session = registry.get(sessionId)
    if (!session.active) return { enabled: false, reason: 'Sessão encerrada.' }
    if (session.deliveryReason === 'provider_session_changed') return { enabled: false, reason: 'A sessão do agente mudou (/clear, fork ou resume): abra um novo terminal para voltar a receber pedidos.' }
    if (pipeError) return { enabled: false, reason: `Pipe do CLI indisponível: ${pipeError}` }
    if (!pipe) return { enabled: false, reason: 'Pipe do CLI ainda não está pronto.' }
    if (session.provider === 'pwsh') return { enabled: false, reason: 'Shell comum não recebe pedidos de LLM.' }
    if (session.provider === 'codex') return session.bootstrapped && session.providerId ? { enabled: true, reason: null } : { enabled: false, reason: 'Aguardando o primeiro turno humano no Codex (hooks revisados pelo usuário).' }
    if (!session.version) return { enabled: false, reason: 'Versão do Claude desconhecida: entrega automática desligada.' }
    const binary = claudeBinaries.get(sessionId), trust = claudeTrust.state(binary)
    const offer = binary?.sha256 && (trust === 'available' || trust === 'trusted') ? { state: trust, version: session.version, sha256: binary.sha256 } : undefined
    if (trust === 'available') return { enabled: false, reason: `Claude ${session.version} não está entre as versões testadas (${CLAUDE_VERSIONS.join(', ')}): entrega automática desligada. Confie nesta versão só depois de rodar a suíte T3 contra ela.`, trust: offer }
    if (trust !== 'known' && trust !== 'trusted') return { enabled: false, reason: `Claude ${session.version}: binário não identificado, entrega automática desligada.` }
    if (!session.bootstrapped) return { enabled: false, reason: 'Aguardando o hook SessionStart da sessão.', trust: offer }
    return { enabled: true, reason: session.deliveryReason ? `Última tentativa adiada: ${session.deliveryReason}` : null, trust: offer }
  }
  handle('queue:state', (session): QueueSnapshot => {
    const sessionId = id.parse(session)
    const rows = requests.list(sessionId).filter(row => row.target === sessionId)
    return {
      paused: registry.get(sessionId).paused,
      delivery: deliveryStatus(sessionId),
      requests: rows.map(row => ({ id: row.id, origin: row.origin, target: row.target, deliveryState: row.delivery_state, outcome: row.outcome, reason: row.reason, createdAt: row.created_at, result: row.result, lateResult: row.late_result, candidate: row.candidate, operatorResolvedAt: row.operator_resolved_at ?? null }))
    }
  })
  // Opt-in per binary + version + adapter, only from the renderer; it never skips readiness checks.
  handle('claude:trust', (session, trusted) => {
    const sessionId = id.parse(session), binary = claudeBinaries.get(sessionId)
    if (registry.get(sessionId).provider !== 'claude' || !binary) throw new Error('Sessão sem binário do Claude identificado')
    if (z.boolean().parse(trusted)) claudeTrust.grant(binary); else claudeTrust.revoke(binary)
  })
  handle('queue:pause', (session, paused) => dispatcher.pause(id.parse(session), z.boolean().parse(paused)))
  const queueRow = (session: unknown, requestId: unknown) => {
    const row = requests.get(z.string().max(80).parse(requestId))
    if (row.target !== id.parse(session)) throw new Error('Pedido não pertence a esta fila')
    return row
  }
  // Atomic in SQL: only queued+pending rows are withdrawn; the dispatcher revalidates the same state in onAttempt.
  handle('queue:cancel', (session, requestId) => { requests.operatorCancel(queueRow(session, requestId).id) })
  // Releases the queue blocked by an uncertain request; outcome and evidence stay, nothing is resent or interrupted.
  handle('queue:resolve', (session, requestId) => { const row = queueRow(session, requestId); requests.resolveUnknown(row.id); void dispatcher.pump(row.target) })
  handle('edge:status', workspace => capabilities.status(id.parse(workspace)))
  handle('edge:authorize', (workspace, edgeId, selection) => capabilities.authorize(id.parse(workspace), z.string().max(200).parse(edgeId), z.array(CapabilitySchema).max(3).parse(selection)))
  handle('edge:revoke', (workspace, edgeId) => capabilities.revoke(id.parse(workspace), z.string().max(200).parse(edgeId)))
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  app.on('before-quit', event => {
    if (closed) return
    event.preventDefault()
    if (shuttingDown) return
    shuttingDown = true
    // Pending deliveries may still record an uncertain outcome: wait for them before closing the pipe and the db.
    void Promise.resolve(dispatcher.close()).catch(() => {}).then(() => pipe?.close()).catch(() => {}).finally(() => {
      registry.close(); terminals.close(); store.close()
      closed = true; app.quit()
    })
  })
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
})
app.on('window-all-closed', () => app.quit())
