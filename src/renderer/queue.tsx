// Visible delivery queue of one card (6.2 §5-§6). Presentation only: the integration owns refresh and the actions.
// Rules: unknown is never success nor permission to resend; a confirmation says its source (hook or screen) and a
// manual decision never pretends to be one; the Stop candidate is diagnostics, never the answer; a late reply after
// cancellation is not success; pausing blocks new deliveries only; cancelling a queued request never takes back what
// was written. Only an unknown request has actions (mark delivered, resend, cancel), each behind its warning; none of
// them runs silently, and the panel shows with no agent too while such a request blocks the card.
import React, { useState } from 'react'
import type { ClaudeTrustOffer, CodexVersionInfo, DeliveryQueueSnapshot, HookDiagnostics, ResolutionRecord } from '../../packages/protocol'
import './queue.css'

export type QueueRequest = DeliveryQueueSnapshot['requests'][number]
export type QueueAgent = NonNullable<DeliveryQueueSnapshot['agent']>
export type Resolution = ResolutionRecord['action']
// notice: why automatic delivery is off for this card, when it is.
export type QueueState = { agent: QueueAgent | null; paused: boolean; requests: QueueRequest[]; loading: boolean; error?: string; notice?: string | null; trust?: ClaudeTrustOffer; codexVersion?: CodexVersionInfo; hooks?: HookDiagnostics }
export type QueuePanelProps = { name: string; state: QueueState; onPause?(paused: boolean): Promise<void>; onCancel(requestId: string): Promise<void>; onRefresh(): Promise<void>; onResolve?(request: QueueRequest, action: Resolution): Promise<void>; onTrust?(trusted: boolean): Promise<void> }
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
  paste_only: 'o texto foi colado sem Enter: confira a caixa do agente',
}
const SOURCES = { hook: 'pelo hook do agente', screen: 'pela tela do agente' }
export const shortId = (id: string) => id.slice(0, 8)
// The card's agent badge (L4.4), in place of the chips while an agent holds the card.
export function agentLabel(agent: QueueAgent): string {
  return `${agent.preset}${agent.version ? ` ${agent.version}` : ''}${agent.state === 'starting' ? ' · iniciando' : ''}`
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
  const confirmed = request.confirmation ? `Entrega confirmada ${SOURCES[request.confirmation.source]}` : null
  // An uncertain request someone resolved by hand: the decision, never a proof.
  if (request.deliveryState === 'unknown' && request.resolution) {
    const { action, replacementRequestId } = request.resolution
    const decided = { ...base, answer: request.outcome === 'replied' ? request.result : null, late: request.lateResult }
    if (action === 'mark_delivered') return { ...decided, status: 'Marcado entregue manualmente', tone: 'warn', notes: ['Decisão sua: não há prova de entrega. A fila foi liberada.'] }
    if (action === 'resend') return { ...decided, status: `Reenviado${replacementRequestId ? ` como ${shortId(replacementRequestId)}` : ''}`, tone: 'muted', notes: ['O original pode ter sido entregue também.'] }
    return { ...decided, status: 'Cancelado; pode ter sido entregue', tone: 'muted', notes: ['Cancelar encerrou a espera; não desfaz o que o agente já fez.'] }
  }
  switch (request.outcome) {
    case 'replied':
      return { ...base, status: 'Respondido', tone: 'ok', answer: request.result, notes: [...(confirmed ? [confirmed + '.'] : []), ...(request.reason === 'late_reply' || request.deliveryState === 'unknown' ? ['Resposta tardia: aceita sem reexecução.'] : [])] }
    case 'cancelled':
      return { ...base, status: 'Cancelado', tone: 'muted', late: request.lateResult, notes: ['Cancelar para o acompanhamento; não desfaz trabalho já iniciado.'] }
    case 'failed':
      return { ...base, status: 'Não enviado', tone: 'error', notes: ['Nada foi escrito no alvo.'] }
  }
  switch (request.deliveryState) {
    case 'queued': return { ...base, status: 'Aguardando caixa pronta', tone: 'neutral', canCancel: true }
    case 'attempting': return { ...base, status: 'Preparando envio', tone: 'progress' }
    case 'attempted': return { ...base, status: 'Tentativa iniciada; verificando o envio', tone: 'progress' }
    case 'confirmed': return { ...base, status: confirmed ?? 'Entrega confirmada', tone: 'progress', notes: ['Aguardando a resposta do agente.'] }
    case 'failed': return { ...base, status: 'Não enviado', tone: 'error', notes: ['Nada foi escrito no alvo.'] }
    case 'unknown': return { ...base, status: 'Não confirmado', tone: 'warn', canResolve: true, notes: ['Não é sucesso: o agente pode ter recebido. Confira o terminal antes de decidir.', 'É um aviso: as próximas entregas seguem.'] }
  }
}

// What each action says before it runs (6.2 §6); resend names its target when it is not the original execution.
function warning(action: Resolution, request: QueueRequest, agent: QueueAgent | null): { text: string; confirm: string; blocked?: string } {
  if (action === 'mark_delivered') return { text: 'Marcar como entregue libera a fila. Não prova a entrega: fica registrado como decisão sua, e uma resposta tardia ainda é aceita.', confirm: 'Confirmar marcação' }
  if (action === 'cancel') return { text: 'Cancelar encerra a espera e libera a fila. O agente pode ter recebido o pedido; o que ele já fez não é desfeito, e uma resposta tardia fica à parte.', confirm: 'Confirmar cancelamento' }
  const moved = agent && request.binding && (agent.binding.agentId !== request.binding.agentId || agent.binding.generation !== request.binding.generation)
  return {
    text: `O agente pode já ter recebido este pedido: reenviar pode duplicar o trabalho. O texto que estiver na caixa do agente não é apagado; o reenvio espera a caixa vazia.${moved ? ` Ele vai para a execução atual do card (${agentLabel(agent)}, ${shortId(agent.binding.agentId)}), não para a original.` : ''}`,
    confirm: 'Confirmar reenvio',
    ...(agent ? {} : { blocked: 'Sem agente no card: o reenvio precisa de um agente ativo.' })
  }
}
const ACTIONS: [Resolution, string][] = [['mark_delivered', 'Marcar entregue…'], ['resend', 'Reenviar…'], ['cancel', 'Cancelar espera…']]

function RequestItem({ request, agent, busy, onCancel, onResolve }: { request: QueueRequest; agent: QueueAgent | null; busy: boolean; onCancel(): void; onResolve?(action: Resolution): void }) {
  const view = describeRequest(request), id = shortId(request.id)
  const [confirming, setConfirming] = useState<Resolution | null>(null)
  const asked = confirming ? warning(confirming, request, agent) : null
  return <li className="queue-item" aria-label={`Pedido ${id}: ${view.status}`}>
    <div className="queue-row">
      <span className={`queue-badge tone-${view.tone}`}>{view.status}</span>
      <code title={request.id}>{id}</code>
      <small title={`${request.origin} → ${request.target}`}>{shortId(request.origin)} → {shortId(request.target)}</small>
      <small><time dateTime={new Date(request.createdAt).toISOString()}>{new Date(request.createdAt).toLocaleTimeString()}</time></small>
      {view.canCancel && <button className="nodrag" disabled={busy} aria-label={`Cancelar pedido ${id}`} onClick={onCancel}>Cancelar</button>}
    </div>
    {request.attemptedAt !== null && <p className="queue-note">Tentativa às {new Date(request.attemptedAt).toLocaleTimeString()}{request.binding ? ` no agente ${shortId(request.binding.agentId)} (geração ${request.binding.generation})` : ''}.</p>}
    {view.canResolve && onResolve && !request.binding && <p className="queue-note">Pedido sem execução registrada: não pode ser resolvido aqui.</p>}
    {view.canResolve && onResolve && request.binding && (asked && confirming
      ? <div role="group" aria-label={`Confirmar ação no pedido ${id}`} className="queue-confirm">
          <p>{asked.text}</p>
          {asked.blocked && <p>{asked.blocked}</p>}
          <button className="nodrag" disabled={busy || !!asked.blocked} onClick={() => { setConfirming(null); onResolve(confirming) }}>{asked.confirm}</button>
          <button className="nodrag" onClick={() => setConfirming(null)}>Voltar</button>
        </div>
      : <div className="queue-actions">{ACTIONS.map(([action, label]) => <button key={action} className="nodrag queue-resolve" disabled={busy} aria-label={`${label.replace('…', '')} o pedido ${id}`} onClick={() => setConfirming(action)}>{label}</button>)}</div>)}
    {view.reason && <p className="queue-reason">Motivo: {view.reason}</p>}
    {view.notes.map(note => <p key={note} className="queue-note">{note}</p>)}
    {request.replacementOf && <p className="queue-note">Reenvio de {shortId(request.replacementOf)}.</p>}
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

const HOOK_SOURCES: Record<HookDiagnostics['configuration']['source'], string> = { unknown: 'desconhecida', none: 'nenhuma', file: 'arquivo', argv: 'linha de comando' }
const SESSION_START: Record<HookDiagnostics['sessionStart'], string> = { never: 'nunca chegou', received: 'recebido, ainda não aceito', accepted: 'aceito', rejected: 'recusado' }
const HOOK_REJECTIONS: Record<NonNullable<HookDiagnostics['rejection']>, string> = { auth: 'autenticação', event_mismatch: 'evento inesperado', invalid_payload: 'conteúdo inválido', subagent: 'vindo de um subagente', provider_mismatch: 'sessão de outro agente', session_ended: 'sessão já encerrada', internal: 'erro interno' }
const when = (at: number | null) => at === null ? 'nunca' : new Date(at).toLocaleTimeString('pt-BR')
// 5.8: what main knows of the agent's hooks, as lines. A failed authentication is a count and a time only: its claim
// was not authenticated, so it never names who called.
export function hookLines(hooks: HookDiagnostics): string[] {
  const files = hooks.configuration.files.length ? `: ${hooks.configuration.files.join(', ')}` : ''
  return [
    `Configuração dos hooks: ${HOOK_SOURCES[hooks.configuration.source]}${files}`,
    `SessionStart: ${SESSION_START[hooks.sessionStart]}${hooks.rejection ? ` (${HOOK_REJECTIONS[hooks.rejection]})` : ''}`,
    `Último contato pelo pipe: ${when(hooks.lastPipeAt)}`,
    `Último hook: ${when(hooks.lastHookAt)}`,
    ...(hooks.authFailures ? [`Falhas de autenticação: ${hooks.authFailures} (a última às ${when(hooks.lastAuthFailureAt)}; origem não comprovada)`] : [])
  ]
}
function HookDetails({ hooks }: { hooks: HookDiagnostics }) {
  return <details className="queue-hooks"><summary>Hooks do agente</summary><ul>{hookLines(hooks).map(line => <li key={line}>{line}</li>)}</ul></details>
}

// L4.1: why automatic delivery is off, on the card itself; the Fila keeps the details. Gone once delivery is on. A
// version outside the tested ones offers the same confirmed opt-in as the Fila.
// The card's agent in three states (5.10 modo Maestri): pronto, ocupado (starting, busy screen, a delivery in flight)
// or aguardando você (a version to trust, a request left unconfirmed). The reason rides in the title; the hooks stay in
// the Fila's details.
export type CardStatus = { label: 'pronto' | 'ocupado' | 'aguardando você'; tone: Tone; why: string | null }
type BadgeDelivery = Pick<DeliveryQueueSnapshot['delivery'], 'enabled' | 'reason' | 'trust'>
const unconfirmed = (requests: readonly QueueRequest[]) => requests.filter(request => request.deliveryState === 'unknown' && !request.resolution && request.outcome !== 'replied' && request.outcome !== 'cancelled').length
export function cardStatus(agent: Pick<QueueAgent, 'state'>, delivery: BadgeDelivery, requests: readonly QueueRequest[] = []): CardStatus {
  const open = unconfirmed(requests)
  if (delivery.trust?.state === 'available') return { label: 'aguardando você', tone: 'warn', why: delivery.reason }
  if (open) return { label: 'aguardando você', tone: 'warn', why: `${open === 1 ? 'Um pedido não confirmado' : `${open} pedidos não confirmados`}: confira o terminal e resolva na Fila.` }
  const flying = requests.some(request => request.outcome === 'pending' && ['attempting', 'attempted', 'confirmed'].includes(request.deliveryState))
  if (agent.state === 'starting' || !delivery.enabled || flying) return { label: 'ocupado', tone: 'progress', why: delivery.reason ?? (agent.state === 'starting' ? 'O agente está iniciando.' : flying ? 'Entregando um pedido.' : null) }
  return { label: 'pronto', tone: 'ok', why: null }
}
export function AgentStatus({ status }: { status: CardStatus }) {
  return <small className={`queue-badge agent-status tone-${status.tone}`} role="status" title={status.why ?? undefined}>{status.label}</small>
}
// The yellow strip under the card's header: a version to trust (its button) or an unconfirmed request. A warning only:
// the Fila keeps delivering; the resolution buttons are in the Fila.
export function DeliveryBadge({ delivery, requests = [], onTrust }: { delivery: BadgeDelivery | null; requests?: readonly QueueRequest[]; onTrust(trusted: boolean): Promise<void> }) {
  const [busy, setBusy] = useState(false)
  if (!delivery) return null
  const offer = delivery.trust?.state === 'available' ? delivery.trust : null, open = unconfirmed(requests)
  if (!offer && !open) return null
  return <div className="delivery-off nodrag" role="status" aria-label="Aviso de entrega">
    {offer && delivery.reason && <p title={delivery.reason}>{delivery.reason}</p>}
    {open > 0 && <p>{open === 1 ? 'Um pedido não foi confirmado' : `${open} pedidos não foram confirmados`}: confira o terminal e resolva na Fila.</p>}
    {offer && <TrustVersion offer={offer} busy={busy} onTrust={trusted => { setBusy(true); void onTrust(trusted).finally(() => setBusy(false)) }}/>}
  </div>
}

export function QueuePanel({ name, state, onPause, onCancel, onRefresh, onResolve, onTrust }: QueuePanelProps) {
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const run = async (key: string, action: () => Promise<void>) => {
    if (busy) return
    setBusy(key); setActionError('')
    try { await action() } catch (error) { setActionError(String(error)) } finally { setBusy(null) }
  }
  const heading = `queue-${name}`
  return <section className="queue nodrag nowheel" aria-labelledby={heading} aria-busy={state.loading}>
    <header>
      <h3 id={heading}>Fila de {name}</h3>
      {onPause && <button aria-pressed={state.paused} disabled={busy !== null} onClick={() => void run('pause', () => onPause(!state.paused))}>{state.paused ? 'Retomar entregas' : 'Pausar entregas'}</button>}
      <button disabled={busy !== null || state.loading} onClick={() => void run('refresh', onRefresh)}>Atualizar</button>
    </header>
    {state.paused && <p role="status" className="queue-paused">Entregas pausadas. Pausar não cancela pedidos nem interrompe o alvo.</p>}
    {state.notice && <p role="status" className="queue-notice">{state.notice}</p>}
    {state.codexVersion && <p className={`queue-version${state.codexVersion.state === 'known' ? '' : ' tone-warn'}`}>{codexVersionLabel(state.codexVersion)}</p>}
    {state.hooks && <HookDetails hooks={state.hooks}/>}
    {state.trust && onTrust && <TrustVersion offer={state.trust} busy={busy !== null} onTrust={trusted => void run('trust', () => onTrust(trusted))}/>}
    {state.error && <p role="alert" className="queue-error">{state.error}</p>}
    {actionError && <p role="alert" className="queue-error">{actionError}</p>}
    {state.loading && !state.requests.length ? <p role="status">Carregando pedidos…</p>
      : !state.requests.length && !state.error ? <p className="queue-empty">Nenhum pedido para este card.</p>
      : <ul aria-label={`Pedidos de ${name}`}>{state.requests.map(request => <RequestItem key={request.id} request={request} agent={state.agent} busy={busy !== null} onCancel={() => void run(request.id, () => onCancel(request.id))} onResolve={onResolve && (action => void run(request.id, () => onResolve(request, action)))}/>)}</ul>}
  </section>
}
