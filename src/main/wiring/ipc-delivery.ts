import { app } from 'electron'
import { accessSync, constants } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { DeliveryCaptureInput, DeliveryCaptureResult, DeliveryCaptureSaveInput, ResolveDelivery, awaitingUserChoice, type DeliveryQueueSnapshot, type QueueSnapshot } from '../../../packages/protocol'
import type { ManagedSession } from '../session-registry'
import { FixtureCapture } from '../delivery/capture'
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
  binding_unavailable: 'Card do agente não encontrado no layout.',
  not_settled: 'Esperando a tela do agente parar de mudar.',
  human_control: 'Você digitou neste terminal há pouco: a entrega espera 3 s.'
}

// D52: a menu or choice in the agent's terminal holds its queue until the user answers it there.
const AWAITING_CHOICE = 'Esperando uma escolha no terminal: o agente mostra um menu que só você responde. Responda no terminal e a fila continua.'

// The card's Fila and its delivery state (6.2 §5-§6), and the dev fixture capture.
export function wireDelivery(core: Core, { dispatcher, agentScreens }: Services, pipe: PipeState) {
  const { store, requests, id, registry, handle } = core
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
  // main adds only the pipe's state.
  const deliveryStatus = (session: ManagedSession): QueueSnapshot['delivery'] => explained(session, dispatcher.deliveryStatus(session.id))
  // The dispatcher's reason (a code) in words, gated by the pipe. The hook diagnostics go along on every path, the
  // pipe's failures included.
  const explained = (session: ManagedSession, { enabled, reason, hooks: diagnostics, awaitingChoice }: ReturnType<Dispatcher['deliveryStatus']>): QueueSnapshot['delivery'] => {
    const extra = { ...(diagnostics ? { hooks: diagnostics } : {}), ...(awaitingChoice ? { awaitingChoice } : {}) }
    if (pipe.error) return { enabled: false, reason: `Pipe do CLI indisponível: ${pipe.error}`, ...extra }
    if (!pipe.server) return { enabled: false, reason: 'Pipe do CLI ainda não está pronto.', ...extra }
    const why = reason === 'provider_session_changed' ? `A sessão do agente mudou (/clear, fork ou resume): ${session.shellId ? 'rode o agente de novo neste terminal' : 'abra um novo terminal'} para voltar a receber pedidos.` : reason && (DELIVERY_REASONS[reason] ?? `Entrega automática desligada: ${reason}`)
    // A choice the user already answered, with nothing left queued, is no longer news.
    const late = awaitingChoice ? AWAITING_CHOICE : awaitingUserChoice(session.deliveryReason) ? null
      : session.deliveryReason ? `Última tentativa adiada: ${DELIVERY_REASONS[session.deliveryReason] ?? session.deliveryReason}` : null
    const degraded = pipe.degraded ? `Pipe do CLI degradado: ACL do sandbox indisponível (${pipe.degraded}).` : null
    return { enabled, reason: enabled ? [late, degraded].filter(Boolean).join(' ') || null : why, ...extra }
  }
  // The card's Fila (6.2 §5-§6), by its stable node: the dispatcher's snapshot (shown with no agent too, for an
  // unconfirmed request to resolve) and its reasons in words.
  const queueSnapshot = (workspaceId: string, nodeId: string): DeliveryQueueSnapshot => {
    const base = dispatcher.queueState({ workspaceId, nodeId })
    const cardId = store.workspace(workspaceId).layout.nodes.find(node=>node.id===nodeId)?.data.sessionId
    const actors = registry.list(workspaceId).filter(session=>session.id===cardId || session.shellId===cardId).map(session=>session.id)
    const snapshot = {...base,inFlight:requests.inFlight(actors)}
    const agent = snapshot.agent ? registry.get(snapshot.agent.binding.agentId) : undefined
    if (!agent) return { ...snapshot, delivery: { ...snapshot.delivery, enabled: false, reason: NO_AGENT } }
    return { ...snapshot, delivery: { ...snapshot.delivery, ...explained(agent, snapshot.delivery) } }
  }
  // By card (L4.4 F3): the card's current agent, captured once; the actions name the agent the user saw.
  const queues = agentQueue({ registry, requests, delivery: deliveryStatus })
  handle('queue:state', (workspace, node): DeliveryQueueSnapshot => queueSnapshot(id.parse(workspace), id.parse(node)))
  // The three actions on an uncertain request (6.2 §6), as the workspace's local operator: the original binding of the
  // row seen, and for resend the card's current agent the user confirmed (expectedTarget).
  handle('delivery:resolve', input => { const parsed = ResolveDelivery.parse(input); store.workspace(parsed.binding.workspaceId); return dispatcher.resolveDelivery(parsed, { actor: 'desktop', workspaceId: parsed.binding.workspaceId, source: 'desktop' }) })
  handle('queue:pause', (card, expected, paused) => dispatcher.pauseCard(id.parse(card), id.parse(expected), z.boolean().parse(paused)))
  const queueRow = (card: unknown, expected: unknown, requestId: unknown) => queues.row(id.parse(card), id.parse(expected), z.string().max(80).parse(requestId))
  // Atomic in SQL: only queued+pending rows are withdrawn; the dispatcher revalidates the same state in onAttempt.
  handle('queue:cancel', (card, expected, requestId) => { requests.operatorCancel(queueRow(card, expected, requestId).id) })
}
