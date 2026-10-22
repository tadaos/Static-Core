import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { agentChanged, agentLabel, codexVersionLabel, DeliveryBadge, describeRequest, QueuePanel, type QueueRequest, type QueueState } from './queue'

const SESSION = '7d1c5a52-3f0e-4a8e-9a0c-2b3c4d5e6f70'
const request = (over: Partial<QueueRequest> = {}): QueueRequest => ({ id: 'a1b2c3d4-0000-4000-8000-000000000001', origin: 'origin-0000-4000', target: SESSION, deliveryState: 'queued', outcome: 'pending', reason: null, createdAt: Date.UTC(2026, 9, 21, 14), result: null, lateResult: null, candidate: null, ...over })
const noop = async () => {}
const render = (state: Partial<QueueState>) => renderToStaticMarkup(createElement(QueuePanel, { sessionId: SESSION, state: { paused: false, requests: [], loading: false, ...state }, onPause: noop, onCancel: noop, onRefresh: noop }))

describe('request presentation', () => {
  it('allows cancel only for queued and pending', () => {
    expect(describeRequest(request()).canCancel).toBe(true)
    for (const over of [{ deliveryState: 'injected_unconfirmed' }, { deliveryState: 'submitted' }, { outcome: 'unknown' }, { outcome: 'cancelled' }, { outcome: 'failed' }, { outcome: 'replied' }] as Partial<QueueRequest>[])
      expect(describeRequest(request(over)).canCancel).toBe(false)
  })
  it('never presents unknown as success, even with a candidate', () => {
    const view = describeRequest(request({ deliveryState: 'injected_unconfirmed', outcome: 'unknown', reason: 'client_deadline', candidate: 'Feito!' }))
    expect(view).toMatchObject({ status: 'Incerto', tone: 'warn', answer: null, diagnostic: 'Feito!', reason: 'o prazo de espera do cliente acabou' })
    expect(view.notes.join(' ')).toMatch(/Não é sucesso.*Não reenvie/)
  })
  it('offers releasing an uncertain request once, keeping it uncertain', () => {
    expect(describeRequest(request({ outcome: 'unknown', deliveryState: 'injected_unconfirmed' })).canResolve).toBe(true)
    const released = describeRequest(request({ outcome: 'unknown', deliveryState: 'injected_unconfirmed', operatorResolvedAt: 1 }))
    expect(released).toMatchObject({ status: 'Incerto', canResolve: false, answer: null })
    expect(released.notes.join(' ')).toMatch(/liberada pelo operador; o resultado continua incerto/)
    for (const over of [{}, { deliveryState: 'submitted' }, { outcome: 'replied' }, { outcome: 'cancelled' }] as Partial<QueueRequest>[]) expect(describeRequest(request(over)).canResolve).toBe(false)
    const html = renderToStaticMarkup(createElement(QueuePanel, { sessionId: SESSION, state: { paused: false, loading: false, requests: [request({ outcome: 'unknown', deliveryState: 'injected_unconfirmed' })] }, onPause: noop, onCancel: noop, onRefresh: noop, onResolve: noop }))
    expect(html).toContain('aria-label="Liberar fila do pedido a1b2c3d4"')
    expect(html).not.toContain('Confirmar liberação')
  })
  it('shows the answer only for replied, and flags late replies', () => {
    expect(describeRequest(request({ outcome: 'replied', deliveryState: 'submitted', result: '391' }))).toMatchObject({ status: 'Respondido', tone: 'ok', answer: '391' })
    expect(describeRequest(request({ outcome: 'replied', reason: 'late_reply', result: 'x' })).notes[0]).toMatch(/tardia/)
  })
  it('keeps a late result after cancellation apart from success', () => {
    expect(describeRequest(request({ outcome: 'cancelled', reason: 'origin_cancelled', lateResult: 'tarde', result: null }))).toMatchObject({ status: 'Cancelado', answer: null, late: 'tarde', reason: 'cancelado pela origem' })
  })
  it('distinguishes the delivery states of a pending request', () => {
    expect(describeRequest(request()).status).toBe('Na fila')
    expect(describeRequest(request({ deliveryState: 'injected_unconfirmed' })).status).toBe('Enviado, sem confirmação')
    expect(describeRequest(request({ deliveryState: 'submitted' })).notes[0]).toMatch(/não prova que o modelo executou/)
    expect(describeRequest(request({ outcome: 'failed', reason: 'target_exited' }))).toMatchObject({ status: 'Falhou antes da entrega', reason: 'o alvo encerrou' })
    expect(describeRequest(request({ outcome: 'unknown', reason: 'something_new' })).reason).toBe('something_new')
  })
})

describe('QueuePanel markup', () => {
  it('renders loading, error and empty states accessibly', () => {
    expect(render({ loading: true })).toContain('role="status">Carregando pedidos…')
    expect(render({ error: 'Pipe indisponível' })).toContain('role="alert" class="queue-error">Pipe indisponível')
    expect(render({})).toContain('Nenhum pedido para esta sessão.')
    expect(render({ error: 'x' })).not.toContain('Nenhum pedido')
  })
  it('explains why automatic delivery is off', () => {
    expect(render({ notice: 'Versão do Claude desconhecida: entrega automática desligada.' })).toContain('role="status" class="queue-notice">Versão do Claude desconhecida')
    expect(render({ notice: null })).not.toContain('queue-notice')
  })
  it('exposes pause as a toggle that does not claim to cancel', () => {
    const paused = render({ paused: true })
    expect(paused).toContain('aria-pressed="true"')
    expect(paused).toContain('Retomar entregas')
    expect(paused).toContain('Pausar não cancela pedidos nem interrompe o alvo.')
    expect(render({})).toContain('aria-pressed="false"')
  })
  it('lists requests with cancel only where allowed, no retry, and the candidate labeled as diagnostics', () => {
    const html = render({ requests: [
      request(),
      request({ id: 'b2c3d4e5-0000-4000-8000-000000000002', deliveryState: 'injected_unconfirmed', outcome: 'unknown', reason: 'target_exited', candidate: '<b>talvez</b>' }),
      request({ id: 'c3d4e5f6-0000-4000-8000-000000000003', outcome: 'replied', deliveryState: 'submitted', result: 'ação 🙂' }),
    ] })
    expect(html.match(/aria-label="Cancelar pedido /g)).toHaveLength(1)
    expect(html).toContain('aria-label="Cancelar pedido a1b2c3d4"')
    expect(html).not.toMatch(/reenviar<\/button>|Retry|Tentar de novo/i)
    expect(html).toContain('Diagnóstico: última mensagem do turno (não é resposta)')
    expect(html).toContain('&lt;b&gt;talvez&lt;/b&gt;')
    expect(html).toContain('aria-label="Resposta do pedido c3d4e5f6"')
    expect(html).toContain('ação 🙂')
  })
})

describe('Claude version opt-in', () => {
  const offer = { version: '2.1.306', sha256: 'f6bc9de38f507c36'.padEnd(64, '0') }
  const panel = (state: 'available' | 'trusted', onTrust: typeof noop | undefined) => renderToStaticMarkup(createElement(QueuePanel, { sessionId: SESSION, state: { paused: false, requests: [], loading: false, trust: { state, ...offer } }, onPause: noop, onCancel: noop, onRefresh: noop, onTrust }))
  it('offers trust only behind a confirmation step and shows the bound binary once trusted', () => {
    expect(panel('available', noop)).toContain('Confiar nesta versão…')
    expect(panel('available', noop)).not.toContain('Revogar')
    expect(panel('trusted', noop)).toContain('Revogar confiança')
    expect(panel('trusted', noop)).toContain('Claude 2.1.306 · SHA256 f6bc9de38f50')
  })
  it('shows nothing without an opt-in handler', () => {
    expect(panel('available', undefined)).not.toContain('Confiar')
  })
})

describe('Codex version label', () => {
  const panel = (codexVersion?: QueueState['codexVersion']) => render({ codexVersion, notice: 'Entrega automática desligada' })
  it('labels known, untested and undetected versions', () => {
    expect(codexVersionLabel({ state: 'known', version: '0.163.0' })).toBe('Codex 0.163.0')
    expect(codexVersionLabel({ state: 'untested', version: '0.170.0' })).toBe('Codex 0.170.0, versão não testada')
    expect(codexVersionLabel({ state: 'unavailable', version: null })).toBe('Versão do Codex não detectada')
    expect(panel({ state: 'known', version: '0.163.0' })).toContain('<p class="queue-version">Codex 0.163.0</p>')
    expect(panel({ state: 'untested', version: '0.170.0' })).toContain('<p class="queue-version tone-warn">Codex 0.170.0, versão não testada</p>')
    expect(panel({ state: 'unavailable', version: null })).toContain('Versão do Codex não detectada')
  })
  it('is informative only: no action, and absent for Claude and pwsh', () => {
    const buttons = (html: string) => html.match(/<button/g)?.length
    expect(buttons(panel({ state: 'untested', version: '0.170.0' }))).toBe(buttons(panel()))
    expect(panel()).not.toContain('queue-version')
    expect(panel()).not.toContain('Codex')
  })
})

describe('delivery badge on the card (L4.1)', () => {
  const badge = (delivery: Parameters<typeof DeliveryBadge>[0]['delivery']) => renderToStaticMarkup(createElement(DeliveryBadge, { delivery, onTrust: noop }))
  it('shows why delivery is off, with the confirmed opt-in only for an untested version', () => {
    const html = badge({ enabled: false, reason: 'Claude 2.1.308 não está entre as versões testadas (2.1.305): entrega automática desligada.', trust: { state: 'available', version: '2.1.308', sha256: 'ab'.repeat(32) } })
    expect(html).toContain('Entrega desligada:')
    expect(html).toContain('2.1.308 não está entre as versões testadas')
    expect(html).toContain('Confiar nesta versão…')
    const waiting = badge({ enabled: false, reason: 'Aguardando o hook SessionStart da sessão.' })
    expect(waiting).toContain('Aguardando o hook SessionStart')
    expect(waiting).not.toContain('Confiar')
  })
  it('disappears once delivery is on, also for a trusted version or a deferred attempt', () => {
    expect(badge(null)).toBe('')
    expect(badge({ enabled: true, reason: null, trust: { state: 'trusted', version: '2.1.308', sha256: 'ab'.repeat(32) } })).toBe('')
    expect(badge({ enabled: true, reason: 'Última tentativa adiada: claude_not_ready:busy-spinner' })).toBe('')
  })
})

describe('the card\'s agent (L4.4 F3)', () => {
  it('badge names provider, version and a pending start; agent_changed is recognized through the IPC error', () => {
    const agent = { invocationId: SESSION, generation: 1, provider: 'claude' as const, state: 'active' as const, version: '2.1.308' }
    expect(agentLabel(agent)).toBe('claude 2.1.308')
    expect(agentLabel({ ...agent, provider: 'codex', state: 'starting', version: null })).toBe('codex · iniciando')
    expect(agentChanged(new Error("Error invoking remote method 'queue:pause': Error: agent_changed"))).toBe(true)
    expect(agentChanged(new Error('Pedido não pertence a esta fila'))).toBe(false)
  })
})
