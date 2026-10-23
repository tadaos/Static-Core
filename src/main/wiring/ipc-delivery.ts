import { app } from 'electron'
import { accessSync, constants } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { DeliveryCaptureInput, DeliveryCaptureResult, DeliveryCaptureSaveInput, ResolveDelivery, type DeliveryQueueSnapshot, type QueueSnapshot } from '../../../packages/protocol'
import type { ManagedSession } from '../session-registry'
import { FixtureCapture } from '../delivery/capture'
import { codexVersionInfo } from '../codex-launch'
import { NO_AGENT, agentQueue } from '../agent-queue'
import type { Core } from './core'
import type { Services } from './dispatcher'
import type { PipeState } from './pipe-server'
import type { Dispatcher } from '../dispatcher'

// The dispatcher's reasons (§6.2), as the queue shows them.
const DELIVERY_REASONS: Record<string, string> = {
  target_exited: 'Sessão encerrada.',
  delivery_host_required: 'Entrega automática indisponível nesta execução.',
  paused: 'Entrega pausada neste card.',
  awaiting_session_start: 'O agente ainda está iniciando.',
  awaiting_invocation_start: 'Aguardando o agente começar a rodar neste terminal.',
  delivery_disabled: 'Este terminal não recebe pedidos de LLM (shell ou preset sem entrega).',
  detector_unavailable: 'Entrega automática ainda não validada para este agente.',
  launch_baseline_unavailable: 'Agente iniciado sem referência do prompt do shell: entrega automática desligada.',
  binding_unavailable: 'Card do agente não encontrado no layout.',
  delivery_unknown: 'Um pedido anterior ficou sem confirmação: resolva-o na fila.',
  hook_never_connected: 'O hook do agente nunca se conectou ao app: confira a configuração de hooks.',
  hook_auth_failed: 'O hook do agente falhou na autenticação com o app.',
  hook_rejected: 'O app recusou o SessionStart do agente.',
  hook_session_start_missing: 'O hook conectou, mas o SessionStart do agente não chegou.'
}

// The card's Fila and its delivery state (6.2 §5-§6), the Claude binary's trust, and the dev fixture capture.
export function wireDelivery(core: Core, { dispatcher, agentScreens }: Services, pipe: PipeState) {
  const { store, requests, id, registry, claudeTrust, claudeBinaries, handle } = core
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
  // Why automatic delivery to this agent is off, if it is; shown next to its queue. The dispatcher decides (§6.2);
  // main adds only the pipe's state, and the Claude binary's trust as information (never a gate).
  const deliveryStatus = (session: ManagedSession): QueueSnapshot['delivery'] => explained(session, dispatcher.deliveryStatus(session.id))
  // The dispatcher's reason (a code) in words, gated by the pipe; the Claude binary's trust as information only.
  // The hook diagnostics go along on every path, the pipe's failures included.
  const explained = (session: ManagedSession, { enabled, reason, hooks: diagnostics }: ReturnType<Dispatcher['deliveryStatus']>): QueueSnapshot['delivery'] => {
    const hooks = diagnostics ? { hooks: diagnostics } : {}
    if (pipe.error) return { enabled: false, reason: `Pipe do CLI indisponível: ${pipe.error}`, ...hooks }
    if (!pipe.server) return { enabled: false, reason: 'Pipe do CLI ainda não está pronto.', ...hooks }
    const binary = claudeBinaries.get(session.id), trust = claudeTrust.state(binary)
    const offer = session.version && binary?.sha256 && (trust === 'available' || trust === 'trusted') ? { trust: { state: trust, version: session.version, sha256: binary.sha256 } } : {}
    const why = reason === 'provider_session_changed' ? `A sessão do agente mudou (/clear, fork ou resume): ${session.shellId ? 'rode o agente de novo neste terminal' : 'abra um novo terminal'} para voltar a receber pedidos.` : reason && (DELIVERY_REASONS[reason] ?? `Entrega automática desligada: ${reason}`)
    const late = session.deliveryReason ? `Última tentativa adiada: ${DELIVERY_REASONS[session.deliveryReason] ?? session.deliveryReason}` : null
    return { enabled, reason: enabled ? late : why, ...offer, ...hooks }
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
}
