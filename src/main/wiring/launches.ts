import { app } from 'electron'
import { transportEnvironment } from '../transport'
import { randomUUID } from 'node:crypto'
import { resolveCommand } from '../terminals'
import { detectClaudeVersion, prepareClaudeLaunch, releaseClaudeLaunch } from '../claude-launch'
import { Invocations } from '../invocations'
import { invocationPreparer } from '../agent-invocation'
import { loadPresets } from '../presets'
import { startupLauncher, type LaunchStartup, type StartupLifecycle } from '../startup-launch'
import { launchBaselines } from '../launch-baselines'
import { prepareCodexLaunch, detectCodexVersion } from '../codex-launch'
import { preferredRole } from '../session-services'
import { installStcoreSkill } from '../primer'
import { shellLaunch } from '../shell-launch'
import { agentIdentity, rememberIdentity } from '../identity'
import { prepareWorkRoot } from '../files/work-root'
import type { Core } from './core'

// The cards' startup commands (§6.1 §4), the agents typed in them (invocations, L4.4) and every PTY launch.
export function createLaunches(core: Core) {
  const { env, runtimeDir, store, requests, state, links, registry, terminals, shellPrompts, roleList, agentCommands, shellCwds, launchedProviders } = core
  const workRoot = (workspaceId: string) => prepareWorkRoot(app.getPath('userData'), workspaceId)
  // §6.1 §4: the cards' startup commands run with Enter, except under STCORE_NO_AUTORUN=1 (read once, here).
  // lifecycle: the raw-execution reservation of presets without hooks (§6.2 §7), its baseline the prompt the ticket
  // was typed at (never ticket.seq, which counts any output). Once it runs, the card's remembered edges bind to it.
  const rawLifecycle = registry.startupLifecycle(agentId => requests.targetExited(agentId), (shellId, ticket) => {
    const prompt = shellPrompts.get(shellId)
    if (!prompt || prompt.generation !== ticket.generation) throw new Error('shell_prompt_unknown')
    return { promptRevision: prompt.promptRevision, promptSeq: prompt.promptSeq }
  })
  const launchedIn = (shellId: string, provider: string) => {
    launchedProviders.set(shellId, provider)
    try { links.persistCardData(registry.get(shellId).workspaceId) } catch (error) { console.error('staticCore: card data not saved', error) }
  }
  // A raw execution runs in the card's effective cwd, recorded with it before the Enter (§6.5 §2): a failure there
  // cancels the reservation, and no Enter is written.
  const rawPresets = new Map<string, string>()
  const lifecycle: StartupLifecycle = {
    reserve: (card, ticket) => {
      const reservation = rawLifecycle.reserve(card, ticket)
      rememberIdentity(registry.get(reservation.binding.agentId), card.command ?? (card.preset === 'antigravity' ? 'agy' : card.preset))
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
      // A raw agent now runs in the card: components see it (§6.4 §8).
      links.componentEvent(reservation.binding.workspaceId, 'agents')
    },
    cancelled: (reservation, info) => { rawPresets.delete(reservation.launchId); rawLifecycle.cancelled(reservation, info) }
  }
  const noAutorun = process.env.STCORE_NO_AUTORUN === '1'
  const codexHooks = () => loadPresets(app.getPath('userData')).presets.find(preset => preset.id === 'codex')?.hooks ?? false
  const claudeHooks = () => loadPresets(app.getPath('userData')).presets.find(preset => preset.id === 'claude')?.hooks ?? false
  const startup = startupLauncher({ terminals, noAutorun, presets: () => loadPresets(app.getPath('userData')).presets, lifecycle })
  const launchStartup: LaunchStartup = (card, command, options) => {
    const identity = agentIdentity(command)
    return startup({ ...card, preset: identity.preset ?? 'shell' }, command, options)
  }
  // The shell prompt each agent started from (§6.2), by agent id: TUI delivery's deliveryLaunchBaseline.
  const baselines = launchBaselines(terminals)
  registry.onRevoke(id => baselines.forget(id))
  const invocations = new Invocations(registry, requests, baselines.preparer(invocationPreparer({
    runtimeDir, hookCommand: env.hookCommand, codexHooks, claudeHooks, skill: installStcoreSkill, workRoot,
    role: (workspaceId, provider) => {
      const name = preferredRole(store, workspaceId, provider)
      const role = name ? roleList(workspaceId).find(role => role.name === name) : undefined
      if (name && !role) throw new Error(`Role ${name} não encontrada`)
      return role
    },
    resolve: (provider, args) => resolveCommand(provider, process.env, args),
    claudeVersion: () => detectClaudeVersion(resolveCommand('claude')),
    codexVersion: () => detectCodexVersion(),
    remember: (shellId, command) => { agentCommands.set(shellId, command); links.persistCardData(registry.get(shellId).workspaceId) }
  })))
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
    if (state.shuttingDown) return Promise.reject(new Error('O app está encerrando: nenhum terminal novo foi aberto'))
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
    let options: string[] = [], launchEnv: Record<string, string> = {}, providerId: string | undefined = resume, version: string | null = null
    // One cleanup for every step up to the spawn. prepareClaudeLaunch removes its own files when it fails; after it
    // succeeds they are released here.
    let prepared = false, registered = false
    try {
      const root = program === 'pwsh' ? undefined : await workRoot(workspaceId)
      if (program === 'claude') {
        installStcoreSkill('claude')
        const claude = await prepareClaudeLaunch({ sessionId, cwd: workspace.cwd, roleText: role?.instructions, dispatcherCommand: env.hookCommand('bash'), hooks: claudeHooks(), runtimeDir, resume, workRoot: root })
        prepared = true
        options = claude.args; launchEnv = claude.env; providerId = claude.providerId; version = claude.version
      } else if (program === 'codex') {
        // Only the role in developer_instructions (the stcore skill replaces the primer, D16); the card's hash stays the role's.
        installStcoreSkill('codex')
        options = prepareCodexLaunch({ roleText: role?.instructions, dispatcherCommand: env.hookCommand('powershell'), hooks: codexHooks(), resume, workRoot: root }).args
        version = await detectCodexVersion()
      } else {
        // `claude`/`codex` typed in the card are functions that hand the invocation to `stcore agent` (L4.4).
        // Under the smoke, the shell does not touch the user's PowerShell history (shell-launch.ts).
        const shell = shellLaunch(env.externalNode(), env.cliScript, { isolated: process.env.STCORE_SHELL_ISOLATION === '1' })
        options = shell.args; launchEnv = shell.env
      }
      // Fechar may have started during the awaits above: checked again with nothing registered or spawned yet.
      if (closing.has(workspace.id) || store.workspace(workspace.id).closed) throw closedError()
      // The registry entry exists before the spawn, so the session's first hook can already authenticate.
      const session = registry.create(workspace.id, program, { id: sessionId, providerId, version: version ?? undefined })
      rememberIdentity(session, program)
      session.workRoot = root
      registered = true
      if (role) session.role = { name: role.name, hash: role.hash, source: role.source, path: role.path }
      const directory = program === 'pwsh' && cwd ? cwd : workspace.cwd
      if (program === 'pwsh') shellCwds.set(sessionId, directory)
      // A legacy direct card is its own agent, with no shell prompt before it runs; its cwd, set before the spawn, arms
      // the conversation discovery (5.10).
      else { baselines.direct(sessionId); registry.setExecutionCwd(session.id, session.generation, directory) }
      const transportEnv = transportEnvironment(core.transport, registry.credentials(sessionId))
      terminals.launch(workspace.id, program, directory, { args: options, env: { ...launchEnv, ...transportEnv }, id: sessionId, generation: session.generation })
      links.publishLive()
      return { id: sessionId, generation: session.generation, version, ...(role ? { role: { name: role.name, source: role.source, path: role.path, hash: role.hash } } : {}) }
    } catch (error) {
      if (registered) registry.revoke(sessionId)
      if (prepared) releaseClaudeLaunch(runtimeDir, sessionId)
      throw error
    }
  }
  return { launchedIn, noAutorun, launchStartup, baselines, invocations, launching, closing, launch }
}
export type Launches = ReturnType<typeof createLaunches>
