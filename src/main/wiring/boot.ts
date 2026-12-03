import { app } from 'electron'
import { performance } from 'node:perf_hooks'
import { AutoResumeCancelInput, AutoResumeSnapshotInput, type AutoResumeProgress, type DeliveryBinding, type ReopenResult } from '../../../packages/protocol'
import { migrateTerminal } from '../card-data'
import { loadPresets, presetFor } from '../presets'
import { AutoResume } from '../auto-resume'
import { HeldRequests } from '../restart-hold'
import type { ReopenOptions } from '../reopen'
import type { Core } from './core'
import type { Launches } from './launches'
import type { Services } from './dispatcher'

// §6.5 §3: the boot's serial queue, through reopen only. It starts once the pipe settled (an agent typed in a card
// reserves its invocation through it).
export function wireBoot(core: Core, launches: Launches, { dispatcher }: Services, reopen: (workspaceId: string, nodeId: string, options: ReopenOptions) => Promise<ReopenResult>) {
  const { store, window, registry, requests, handle } = core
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
  // D47: what the last shutdown held goes to its card's resumed agent once both ends are known, checked on each
  // progress and every second; what is still held 60 s after every card's resume ended fails. A resume cancelled by
  // the shutdown settles nothing: what is held stays held for the next boot.
  const held = new HeldRequests({ requests, registry, fileOrigin: (workspaceId, nodeId) => {
    const workspace = store.list().find(project => project.id === workspaceId)
    return !!workspace && !workspace.closed && workspace.layout.nodes.some(node => node.id === nodeId && node.type === 'file')
  }, card: (workspaceId, nodeId) => {
    const node = store.workspace(workspaceId).layout.nodes.find(node => node.id === nodeId && node.type === 'terminal')
    return node ? { sessionId: typeof node.data.sessionId === 'string' ? node.data.sessionId : undefined } : undefined
  } }, core.bootCards)
  let expiry: ReturnType<typeof setTimeout> | undefined
  const heldTimer = setInterval(() => settle(), 1000)
  heldTimer.unref()
  const settle = (progress?: AutoResumeProgress) => {
    if (core.state.shuttingDown) { clearInterval(heldTimer); clearTimeout(expiry); return }
    try { if (progress) held.progress(progress); else held.settle() } catch { /* Settled at the next tick or the deadline. */ }
    if (!expiry && held.bootEnded()) {
      expiry = setTimeout(() => { clearInterval(heldTimer); if (!core.state.shuttingDown) try { held.settle(); held.expire() } catch { /* Database closed. */ } }, 60000)
      expiry.unref()
    }
  }
  const autoResume = new AutoResume({
    clock: { now: () => performance.now(), wallNow: () => Date.now() },
    deadline: (at, parent) => AbortSignal.any([parent, AbortSignal.timeout(Math.max(0, Math.ceil(at - performance.now())))]),
    noAutorun: launches.noAutorun,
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
    observeReady: (binding, signal, onReadiness) => dispatcher.observeResumeReady(binding, signal, onReadiness),
    providers: preset => { const { detector } = presetFor(loadPresets(app.getPath('userData')).presets, preset); return { detector: detector === 'claude' || detector === 'codex' } },
    association: cardId => { try { return registry.associationForCard(cardId).state } catch { return 'unchanged' } },
    emit: progress => {
      settle(progress)
      if (!window.isDestroyed()) window.webContents.send('auto-resume:progress', progress)
    }
  })
  handle('auto-resume:state', workspace => autoResume.snapshot(AutoResumeSnapshotInput.parse({ workspaceId: workspace }).workspaceId))
  handle('auto-resume:cancel', (workspace, node) => { const input = AutoResumeCancelInput.parse({ workspaceId: workspace, nodeId: node }); return autoResume.cancel(input.workspaceId, input.nodeId) })
  return autoResume
}
