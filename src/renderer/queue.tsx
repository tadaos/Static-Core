// Visible delivery queue of one session. Presentation only: the integration owns refresh and events.
// Rules (Plano §5): unknown is never success nor permission to resend; the Stop candidate is diagnostics, never the
// answer; a late reply after cancellation is not success; pausing blocks new deliveries only; cancelling applies to
// queued+pending only and never takes back what was already written. No retry action exists.
import React, { useState } from 'react'
import './queue.css'

export type DeliveryState = 'queued' | 'injected_unconfirmed' | 'submitted'
export type Outcome = 'pending' | 'replied' | 'unknown' | 'failed' | 'cancelled'
export type QueueRequest = { id: string; origin: string; target: string; deliveryState: DeliveryState; outcome: Outcome; reason: string | null; createdAt: number; result: string | null; lateResult: string | null; candidate: string | null }
export type QueueState = { paused: boolean; requests: QueueRequest[]; loading: boolean; error?: string }
export type QueuePanelProps = { sessionId: string; state: QueueState; onPause(paused: boolean): Promise<void>; onCancel(requestId: string): Promise<void>; onRefresh(): Promise<void> }
export type Tone = 'neutral' | 'progress' | 'ok' | 'warn' | 'error' | 'muted'
export type RequestView = { status: string; tone: Tone; reason: string | null; notes: string[]; canCancel: boolean; answer: string | null; late: string | null; diagnostic: string | null }

const REASONS: Record<string, string> = {
  target_exited: 'o alvo encerrou',
  client_deadline: 'o prazo de espera do cliente acabou',
  app_restarted: 'o app foi reiniciado',
  origin_cancelled: 'cancelado pela origem',
  late_reply: 'resposta chegou depois de um estado incerto',
}
const PENDING: Record<DeliveryState, [string, Tone]> = {
  queued: ['Na fila', 'neutral'],
  injected_unconfirmed: ['Enviado, sem confirmação', 'progress'],
  submitted: ['Submissão observada, aguardando reply', 'progress'],
}
export const shortId = (id: string) => id.slice(0, 8)

export function describeRequest(request: QueueRequest): RequestView {
  const reason = request.reason ? REASONS[request.reason] ?? request.reason : null
  const base = { reason, notes: [] as string[], canCancel: false, answer: null as string | null, late: null as string | null, diagnostic: request.candidate }
  switch (request.outcome) {
    case 'pending': {
      const [status, tone] = PENDING[request.deliveryState]
      const notes = request.deliveryState === 'submitted' ? ['A TUI registrou a submissão; isso não prova que o modelo executou.'] : []
      return { ...base, status, tone, notes, canCancel: request.deliveryState === 'queued' }
    }
    case 'replied':
      return { ...base, status: 'Respondido', tone: 'ok', answer: request.result, notes: request.reason === 'late_reply' ? ['Resposta tardia: aceita sem reexecução.'] : [] }
    case 'unknown':
      return { ...base, status: 'Incerto', tone: 'warn', notes: ['Não é sucesso. Não reenvie automaticamente: o alvo pode ter executado.'] }
    case 'failed':
      return { ...base, status: 'Falhou antes da entrega', tone: 'error', notes: ['Nada foi escrito no alvo.'] }
    case 'cancelled':
      return { ...base, status: 'Cancelado', tone: 'muted', late: request.lateResult, notes: ['Cancelar para o acompanhamento; não desfaz trabalho já iniciado.'] }
  }
}

function RequestItem({ request, busy, onCancel }: { request: QueueRequest; busy: boolean; onCancel(): void }) {
  const view = describeRequest(request), id = shortId(request.id)
  return <li className="queue-item" aria-label={`Pedido ${id}: ${view.status}`}>
    <div className="queue-row">
      <span className={`queue-badge tone-${view.tone}`}>{view.status}</span>
      <code title={request.id}>{id}</code>
      <small title={`${request.origin} → ${request.target}`}>{shortId(request.origin)} → {shortId(request.target)}</small>
      <small><time dateTime={new Date(request.createdAt).toISOString()}>{new Date(request.createdAt).toLocaleTimeString()}</time></small>
      {view.canCancel && <button className="nodrag" disabled={busy} aria-label={`Cancelar pedido ${id}`} onClick={onCancel}>Cancelar</button>}
    </div>
    {view.reason && <p className="queue-reason">Motivo: {view.reason}</p>}
    {view.notes.map(note => <p key={note} className="queue-note">{note}</p>)}
    {view.answer !== null && <section aria-label={`Resposta do pedido ${id}`}><h4>Resposta</h4><pre>{view.answer}</pre></section>}
    {view.late !== null && <details><summary>Resposta tardia após cancelamento (não conta como sucesso)</summary><pre>{view.late}</pre></details>}
    {view.diagnostic !== null && <details><summary>Diagnóstico: última mensagem do turno (não é resposta)</summary><pre>{view.diagnostic}</pre></details>}
  </li>
}

export function QueuePanel({ sessionId, state, onPause, onCancel, onRefresh }: QueuePanelProps) {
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
    {state.error && <p role="alert" className="queue-error">{state.error}</p>}
    {actionError && <p role="alert" className="queue-error">{actionError}</p>}
    {state.loading && !state.requests.length ? <p role="status">Carregando pedidos…</p>
      : !state.requests.length && !state.error ? <p className="queue-empty">Nenhum pedido para esta sessão.</p>
      : <ul aria-label={`Pedidos de ${shortId(sessionId)}`}>{state.requests.map(request => <RequestItem key={request.id} request={request} busy={busy !== null} onCancel={() => void run(request.id, () => onCancel(request.id))}/>)}</ul>}
  </section>
}
