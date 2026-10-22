// Visible delivery queue of one session. Presentation only: the integration owns refresh and events.
// Rules (Plano §5): unknown is never success nor permission to resend; the Stop candidate is diagnostics, never the
// answer; a late reply after cancellation is not success; pausing blocks new deliveries only; cancelling applies to
// queued+pending only and never takes back what was already written. No retry action exists. Releasing an uncertain
// request only unblocks the queue; it keeps the outcome and needs an explicit confirmation.
import React, { useState } from 'react'
import type { ClaudeTrustOffer, CodexVersionInfo, QueueAgent, QueueRequest, QueueSnapshot } from '../../packages/protocol'
import './queue.css'

export type { QueueRequest }
export type DeliveryState = QueueRequest['deliveryState']
export type Outcome = QueueRequest['outcome']
// notice: why automatic delivery is off for this session, when it is.
export type QueueState = { paused: boolean; requests: QueueRequest[]; loading: boolean; error?: string; notice?: string | null; trust?: ClaudeTrustOffer; codexVersion?: CodexVersionInfo }
export type QueuePanelProps = { sessionId: string; state: QueueState; onPause(paused: boolean): Promise<void>; onCancel(requestId: string): Promise<void>; onRefresh(): Promise<void>; onResolve?(requestId: string): Promise<void>; onTrust?(trusted: boolean): Promise<void> }
export type Tone = 'neutral' | 'progress' | 'ok' | 'warn' | 'error' | 'muted'
export type RequestView = { status: string; tone: Tone; reason: string | null; notes: string[]; canCancel: boolean; canResolve: boolean; answer: string | null; late: string | null; diagnostic: string | null }

const REASONS: Record<string, string> = {
  target_exited: 'o alvo encerrou',
  client_deadline: 'o prazo de espera do cliente acabou',
  app_restarted: 'o app foi reiniciado',
  origin_cancelled: 'cancelado pela origem',
  operator_cancelled: 'cancelado pelo operador',
  provider_session_changed: 'a sessão do agente mudou',
  queue_unconfirmed: 'o codex queue não confirmou a entrega',
  delivery_error: 'erro durante a entrega',
  late_reply: 'resposta chegou depois de um estado incerto',
}
const PENDING: Record<DeliveryState, [string, Tone]> = {
  queued: ['Na fila', 'neutral'],
  injected_unconfirmed: ['Enviado, sem confirmação', 'progress'],
  submitted: ['Submissão observada, aguardando reply', 'progress'],
}
export const shortId = (id: string) => id.slice(0, 8)
// The card's agent badge (L4.4), in place of the chips while an agent holds the card.
export function agentLabel(agent: QueueAgent): string {
  return `${agent.provider}${agent.version ? ` ${agent.version}` : ''}${agent.state === 'starting' ? ' · iniciando' : ''}`
}
// An action refused because the card's agent changed since the snapshot the user acted on (agent_changed).
export const agentChanged = (error: unknown) => /\bagent_changed\b/.test(String(error))
export const AGENT_CHANGED = 'O agente deste terminal mudou; a fila foi atualizada.'
// Informative only (L3.2): an untested or undetected Codex version never blocks delivery, so the label offers no action.
export function codexVersionLabel(info: CodexVersionInfo): string {
  if (info.state === 'unavailable' || info.version === null) return 'Versão do Codex não detectada'
  return info.state === 'known' ? `Codex ${info.version}` : `Codex ${info.version}, versão não testada`
}

export function describeRequest(request: QueueRequest): RequestView {
  const reason = request.reason ? REASONS[request.reason] ?? request.reason : null
  const base = { reason, notes: [] as string[], canCancel: false, canResolve: false, answer: null as string | null, late: null as string | null, diagnostic: request.candidate }
  switch (request.outcome) {
    case 'pending': {
      const [status, tone] = PENDING[request.deliveryState]
      const notes = request.deliveryState === 'submitted' ? ['A TUI registrou a submissão; isso não prova que o modelo executou.'] : []
      return { ...base, status, tone, notes, canCancel: request.deliveryState === 'queued' }
    }
    case 'replied':
      return { ...base, status: 'Respondido', tone: 'ok', answer: request.result, notes: request.reason === 'late_reply' ? ['Resposta tardia: aceita sem reexecução.'] : [] }
    case 'unknown':
      return request.operatorResolvedAt
        ? { ...base, status: 'Incerto', tone: 'warn', notes: ['Não é sucesso. Fila liberada pelo operador; o resultado continua incerto.'] }
        : { ...base, status: 'Incerto', tone: 'warn', canResolve: true, notes: ['Não é sucesso. Não reenvie automaticamente: o alvo pode ter executado.', 'Bloqueia novas entregas a este alvo até ser liberado.'] }
    case 'failed':
      return { ...base, status: 'Falhou antes da entrega', tone: 'error', notes: ['Nada foi escrito no alvo.'] }
    case 'cancelled':
      return { ...base, status: 'Cancelado', tone: 'muted', late: request.lateResult, notes: ['Cancelar para o acompanhamento; não desfaz trabalho já iniciado.'] }
  }
}

function RequestItem({ request, busy, onCancel, onResolve }: { request: QueueRequest; busy: boolean; onCancel(): void; onResolve?(): void }) {
  const view = describeRequest(request), id = shortId(request.id)
  const [confirming, setConfirming] = useState(false)
  return <li className="queue-item" aria-label={`Pedido ${id}: ${view.status}`}>
    <div className="queue-row">
      <span className={`queue-badge tone-${view.tone}`}>{view.status}</span>
      <code title={request.id}>{id}</code>
      <small title={`${request.origin} → ${request.target}`}>{shortId(request.origin)} → {shortId(request.target)}</small>
      <small><time dateTime={new Date(request.createdAt).toISOString()}>{new Date(request.createdAt).toLocaleTimeString()}</time></small>
      {view.canCancel && <button className="nodrag" disabled={busy} aria-label={`Cancelar pedido ${id}`} onClick={onCancel}>Cancelar</button>}
    </div>
    {view.canResolve && onResolve && (confirming
      ? <div role="group" aria-label={`Confirmar liberação do pedido ${id}`} className="queue-confirm">
          <p>Liberar a fila não interrompe o alvo nem muda o resultado deste pedido. O próximo pedido pode ser entregue enquanto este ainda está em execução.</p>
          <button className="nodrag" disabled={busy} onClick={() => { setConfirming(false); onResolve() }}>Confirmar liberação</button>
          <button className="nodrag" onClick={() => setConfirming(false)}>Voltar</button>
        </div>
      : <button className="nodrag queue-resolve" disabled={busy} aria-label={`Liberar fila do pedido ${id}`} onClick={() => setConfirming(true)}>Liberar fila…</button>)}
    {view.reason && <p className="queue-reason">Motivo: {view.reason}</p>}
    {view.notes.map(note => <p key={note} className="queue-note">{note}</p>)}
    {view.answer !== null && <section aria-label={`Resposta do pedido ${id}`}><h4>Resposta</h4><pre>{view.answer}</pre></section>}
    {view.late !== null && <details><summary>Resposta tardia após cancelamento (não conta como sucesso)</summary><pre>{view.late}</pre></details>}
    {view.diagnostic !== null && <details><summary>Diagnóstico: última mensagem do turno (não é resposta)</summary><pre>{view.diagnostic}</pre></details>}
  </li>
}

// Opt-in for an untested Claude version: bound to this binary + version + adapter, revocable, behind a confirmation.
function TrustVersion({ offer, busy, onTrust }: { offer: ClaudeTrustOffer; busy: boolean; onTrust(trusted: boolean): void }) {
  const [confirming, setConfirming] = useState(false)
  const binary = `Claude ${offer.version} · SHA256 ${offer.sha256.slice(0, 12)}…`
  if (offer.state === 'trusted') return <div className="queue-trust" role="group" aria-label="Confiança nesta versão do Claude">
    <p title={offer.sha256}>{binary}: confiada pelo usuário. As verificações de prontidão continuam valendo.</p>
    <button className="nodrag" disabled={busy} onClick={() => onTrust(false)}>Revogar confiança</button>
  </div>
  return confirming
    ? <div role="group" aria-label="Confirmar confiança nesta versão do Claude" className="queue-confirm">
        <p title={offer.sha256}>Confiar em {binary} aplica a ela as regras de prontidão testadas. Faça isso só depois de rodar a suíte T3 contra esta versão. Vale apenas para este binário e esta revisão do adapter, e pode ser revogado.</p>
        <button className="nodrag" disabled={busy} onClick={() => { setConfirming(false); onTrust(true) }}>Confiar nesta versão</button>
        <button className="nodrag" onClick={() => setConfirming(false)}>Voltar</button>
      </div>
    : <button className="nodrag queue-resolve" disabled={busy} onClick={() => setConfirming(true)}>Confiar nesta versão…</button>
}

// L4.1: why automatic delivery is off, on the card itself; the Fila keeps the details. Gone once delivery is on. A
// version outside the tested ones offers the same confirmed opt-in as the Fila.
export function DeliveryBadge({ delivery, onTrust }: { delivery: QueueSnapshot['delivery'] | null; onTrust(trusted: boolean): Promise<void> }) {
  const [busy, setBusy] = useState(false)
  if (!delivery || delivery.enabled || !delivery.reason) return null
  return <div className="delivery-off nodrag" role="status" aria-label="Entrega desligada">
    <p title={delivery.reason}><strong>Entrega desligada:</strong> {delivery.reason}</p>
    {delivery.trust?.state === 'available' && <TrustVersion offer={delivery.trust} busy={busy} onTrust={trusted => { setBusy(true); void onTrust(trusted).finally(() => setBusy(false)) }}/>}
  </div>
}

export function QueuePanel({ sessionId, state, onPause, onCancel, onRefresh, onResolve, onTrust }: QueuePanelProps) {
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const run = async (key: string, action: () => Promise<void>) => {
    if (busy) return
    setBusy(key); setActionError('')
    try { await action() } catch (error) { setActionError(String(error)) } finally { setBusy(null) }
  }
  const heading = `queue-${sessionId}`
  return <section className="queue nodrag nowheel" aria-labelledby={heading} aria-busy={state.loading}>
    <header>
      <h3 id={heading}>Fila de {shortId(sessionId)}</h3>
      <button aria-pressed={state.paused} disabled={busy !== null} onClick={() => void run('pause', () => onPause(!state.paused))}>{state.paused ? 'Retomar entregas' : 'Pausar entregas'}</button>
      <button disabled={busy !== null || state.loading} onClick={() => void run('refresh', onRefresh)}>Atualizar</button>
    </header>
    {state.paused && <p role="status" className="queue-paused">Entregas pausadas. Pausar não cancela pedidos nem interrompe o alvo.</p>}
    {state.notice && <p role="status" className="queue-notice">{state.notice}</p>}
    {state.codexVersion && <p className={`queue-version${state.codexVersion.state === 'known' ? '' : ' tone-warn'}`}>{codexVersionLabel(state.codexVersion)}</p>}
    {state.trust && onTrust && <TrustVersion offer={state.trust} busy={busy !== null} onTrust={trusted => void run('trust', () => onTrust(trusted))}/>}
    {state.error && <p role="alert" className="queue-error">{state.error}</p>}
    {actionError && <p role="alert" className="queue-error">{actionError}</p>}
    {state.loading && !state.requests.length ? <p role="status">Carregando pedidos…</p>
      : !state.requests.length && !state.error ? <p className="queue-empty">Nenhum pedido para esta sessão.</p>
      : <ul aria-label={`Pedidos de ${shortId(sessionId)}`}>{state.requests.map(request => <RequestItem key={request.id} request={request} busy={busy !== null} onCancel={() => void run(request.id, () => onCancel(request.id))} onResolve={onResolve && (() => void run(request.id, () => onResolve(request.id)))}/>)}</ul>}
  </section>
}
