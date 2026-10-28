import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { agentChanged, agentLabel, cardStatus, deliveryNotice, describeRequest, hookLines, QueuePanel, unconfirmed, type QueueAgent, type QueueRequest, type QueueState } from './queue'

const SESSION = '7d1c5a52-3f0e-4a8e-9a0c-2b3c4d5e6f70', NODE = '00000000-0000-4000-8000-000000000001', W = '00000000-0000-4000-8000-00000000000a'
const binding = (agentId = SESSION, generation = 1) => ({ workspaceId: W, nodeId: NODE, cardId: '00000000-0000-4000-8000-0000000000c1', agentId, generation })
const agent: QueueAgent = { binding: binding(), preset: 'claude', state: 'active', version: '2.1.308' }
const request = (over: Partial<QueueRequest> = {}): QueueRequest => ({ id: 'a1b2c3d4-0000-4000-8000-000000000001', origin: 'origin-0000-4000', target: SESSION, binding: binding(), deliveryState: 'queued', outcome: 'pending', attemptId: null, attemptedAt: null, reason: null, createdAt: Date.UTC(2026, 9, 21, 14), result: null, lateResult: null, candidate: null, confirmation: null, resolution: null, replacementOf: null, ...over })
const unknown = (over: Partial<QueueRequest> = {}) => request({ deliveryState: 'unknown', attemptId: '00000000-0000-4000-8000-0000000000a1', attemptedAt: Date.UTC(2026, 9, 21, 14, 1), ...over })
const resolution = (action: 'mark_delivered' | 'resend' | 'cancel', replacementRequestId: string | null = null) => ({ id: '00000000-0000-4000-8000-0000000000e1', action, at: 1, source: 'desktop' as const, replacementRequestId })
const noop = async () => {}
const render = (state: Partial<QueueState>, over: Partial<Parameters<typeof QueuePanel>[0]> = {}) => renderToStaticMarkup(createElement(QueuePanel, { name: 'a1b2c3d4', state: { agent, paused: false, requests: [], loading: false, ...state }, onPause: noop, onCancel: noop, onRefresh: noop, ...over }))

describe('request presentation (6.2 §5)', () => {
  it('allows cancel only for queued and pending', () => {
    expect(describeRequest(request()).canCancel).toBe(true)
    for (const over of [{ deliveryState: 'attempting' }, { deliveryState: 'attempted' }, { deliveryState: 'confirmed' }, { deliveryState: 'unknown' }, { outcome: 'cancelled' }, { outcome: 'failed' }, { outcome: 'replied' }] as Partial<QueueRequest>[])
      expect(describeRequest(request(over)).canCancel).toBe(false)
  })
  it('names each transport state; a confirmation says its source', () => {
    expect(describeRequest(request()).status).toBe('Aguardando caixa pronta')
    expect(describeRequest(request({ deliveryState: 'attempting' })).status).toBe('Preparando envio')
    expect(describeRequest(request({ deliveryState: 'attempted' })).status).toBe('Tentativa iniciada; verificando o envio')
    expect(describeRequest(request({ deliveryState: 'confirmed', confirmation: { source: 'hook', at: 1 } })).status).toBe('Entrega confirmada pelo hook do agente')
    expect(describeRequest(request({ deliveryState: 'confirmed', confirmation: { source: 'screen', at: 1 } })).status).toBe('Entrega confirmada pela tela do agente')
    expect(describeRequest(request({ deliveryState: 'failed', outcome: 'failed', reason: 'target_exited' }))).toMatchObject({ status: 'Não enviado', reason: 'o alvo encerrou' })
    expect(describeRequest(unknown({ reason: 'something_new' })).reason).toBe('something_new')
  })
  it('never presents unknown as success, even with a candidate; only an unresolved one has actions', () => {
    const view = describeRequest(unknown({ reason: 'client_deadline', candidate: 'Feito!' }))
    expect(view).toMatchObject({ status: 'Não confirmado', tone: 'warn', answer: null, diagnostic: 'Feito!', canResolve: true, reason: 'o prazo de espera do cliente acabou' })
    expect(view.notes.join(' ')).toMatch(/Não é sucesso/)
    for (const over of [{}, { deliveryState: 'confirmed' }, { outcome: 'replied' }, { outcome: 'cancelled' }] as Partial<QueueRequest>[]) expect(describeRequest(request(over)).canResolve).toBe(false)
  })
  it('a resolved unknown shows the decision, never a confirmation', () => {
    expect(describeRequest(unknown({ resolution: resolution('mark_delivered') }))).toMatchObject({ status: 'Marcado entregue manualmente', canResolve: false })
    expect(describeRequest(unknown({ resolution: resolution('mark_delivered') })).notes[0]).toMatch(/não há prova de entrega/)
    expect(describeRequest(unknown({ resolution: resolution('resend', 'b2c3d4e5-0000-4000-8000-000000000002') })).status).toBe('Reenviado como b2c3d4e5')
    expect(describeRequest(unknown({ outcome: 'cancelled', resolution: resolution('cancel'), lateResult: 'tarde' }))).toMatchObject({ status: 'Cancelado; pode ter sido entregue', late: 'tarde' })
  })
  it('shows the answer only for replied, and flags late replies', () => {
    expect(describeRequest(request({ outcome: 'replied', deliveryState: 'confirmed', result: '391' }))).toMatchObject({ status: 'Respondido', tone: 'ok', answer: '391' })
    expect(describeRequest(request({ outcome: 'replied', reason: 'late_reply', result: 'x' })).notes.join(' ')).toMatch(/tardia/)
    expect(describeRequest(request({ outcome: 'cancelled', reason: 'origin_cancelled', lateResult: 'tarde' }))).toMatchObject({ status: 'Cancelado', answer: null, late: 'tarde', reason: 'cancelado pela origem' })
  })
})

describe('QueuePanel markup', () => {
  it('renders loading, error and empty states accessibly', () => {
    expect(render({ loading: true })).toContain('role="status">Carregando pedidos…')
    expect(render({ error: 'Pipe indisponível' })).toContain('role="alert" class="queue-error">Pipe indisponível')
    expect(render({})).toContain('Nenhum pedido para este card.')
    expect(render({ error: 'x' })).not.toContain('Nenhum pedido')
  })
  it('explains why automatic delivery is off', () => {
    expect(render({ notice: 'Versão do Claude desconhecida: entrega automática desligada.' })).toContain('role="status" class="queue-notice">Versão do Claude desconhecida')
    expect(render({ notice: null })).not.toContain('queue-notice')
  })
  it('exposes pause as a toggle that does not claim to cancel; no pause without an agent', () => {
    const paused = render({ paused: true })
    expect(paused).toContain('aria-pressed="true"')
    expect(paused).toContain('Pausar não cancela pedidos nem interrompe o alvo.')
    expect(render({ agent: null }, { onPause: undefined })).not.toContain('Pausar entregas')
  })
  it('lists requests with cancel only where allowed, the three actions only on unknown, the candidate as diagnostics', () => {
    const html = render({ requests: [
      request(),
      unknown({ id: 'b2c3d4e5-0000-4000-8000-000000000002', reason: 'target_exited', candidate: '<b>talvez</b>' }),
      request({ id: 'c3d4e5f6-0000-4000-8000-000000000003', outcome: 'replied', deliveryState: 'confirmed', result: 'ação 🙂' }),
    ] }, { onResolve: noop })
    expect(html.match(/aria-label="Cancelar pedido /g)).toHaveLength(1)
    expect(html).toContain('aria-label="Marcar entregue o pedido b2c3d4e5"')
    expect(html).toContain('aria-label="Reenviar o pedido b2c3d4e5"')
    expect(html).toContain('aria-label="Cancelar espera o pedido b2c3d4e5"')
    expect(html.match(/Marcar entregue…/g)).toHaveLength(1)
    // Each action needs its own confirmation first.
    expect(html).not.toMatch(/Confirmar (marcação|reenvio|cancelamento)/)
    expect(html).toContain('Diagnóstico: última mensagem do turno (não é resposta)')
    expect(html).toContain('&lt;b&gt;talvez&lt;/b&gt;')
    expect(html).toContain('aria-label="Resposta do pedido c3d4e5f6"')
    expect(html).toContain('Tentativa às')
  })
  it('an unknown with no recorded execution cannot be resolved here', () => {
    expect(render({ requests: [unknown({ binding: null })] }, { onResolve: noop })).toContain('Pedido sem execução registrada')
  })
})

describe('no version trust (5.12)', () => {
  it('the Fila offers no trust nor version label', () => {
    const html = render({ notice: 'Entrega automática desligada' })
    expect(html).not.toMatch(/Confiar|Revogar|queue-version|versão não testada/)
  })
})

describe('delivery notice on the card (L4.1, 5.10, 5.12, D33)', () => {
  const badge = (requests: QueueRequest[] = []) => deliveryNotice(requests) ?? ''
  it('only an unconfirmed request gives a notice, as a warning, not a block', () => {
    expect(badge()).toBe('')
    expect(badge([request({ deliveryState: 'attempted', outcome: 'pending' })])).toBe('')
    expect(badge([unknown({ resolution: resolution('mark_delivered') })])).toBe('')
    const html = badge([request({ deliveryState: 'unknown', outcome: 'unknown' })])
    expect(html).toContain('Um pedido não foi confirmado')
    expect(html).not.toMatch(/Entrega desligada|Confiar/)
    expect(unconfirmed([unknown(), unknown({ outcome: 'replied' })])).toBe(1)
  })
  it('card states: pronto, ocupado, aguardando você', () => {
    const active = { state: 'active' as const }
    expect(cardStatus(active, { enabled: true, reason: null })).toMatchObject({ label: 'pronto', tone: 'ok' })
    expect(cardStatus({ state: 'starting' }, { enabled: false, reason: null })).toMatchObject({ label: 'ocupado', why: 'O agente está iniciando.' })
    expect(cardStatus(active, { enabled: false, reason: 'Tela ocupada' })).toMatchObject({ label: 'ocupado', why: 'Tela ocupada' })
    expect(cardStatus(active, { enabled: true, reason: null }, [request({ deliveryState: 'attempted', outcome: 'pending' })]).label).toBe('ocupado')
    expect(cardStatus(active, { enabled: true, reason: null }, [request({ deliveryState: 'unknown', outcome: 'unknown' })])).toMatchObject({ label: 'aguardando você', tone: 'warn' })
    // D52: a menu in the agent's terminal holds the queue; the card asks the user, in its status and its Avisos.
    const choice = { enabled: true, reason: null, awaitingChoice: true }
    expect(cardStatus(active, choice, [request({ deliveryState: 'queued', outcome: 'pending' })])).toMatchObject({ label: 'aguardando você', tone: 'warn', why: expect.stringContaining('Esperando uma escolha no terminal') })
    expect(deliveryNotice([request({ deliveryState: 'queued', outcome: 'pending' })], choice)).toContain('Esperando uma escolha no terminal')
    expect(deliveryNotice([request({ deliveryState: 'queued', outcome: 'pending' })], { awaitingChoice: false })).toBeNull()
  })
})

describe('the card\'s agent (L4.4 F3)', () => {
  it('badge names preset, version and a pending start; agent_changed is recognized through the IPC error', () => {
    expect(agentLabel(agent)).toBe('claude 2.1.308')
    expect(agentLabel({ ...agent, preset: 'codex', state: 'starting', version: null })).toBe('codex · iniciando')
    expect(agentChanged(new Error("Error invoking remote method 'queue:pause': Error: agent_changed"))).toBe(true)
    expect(agentChanged(new Error('Pedido não pertence a esta fila'))).toBe(false)
  })
})

describe('hook diagnostics in the Fila (5.8)', () => {
  const hooks = { configuration: { source: 'file' as const, files: ['C:\\u\\.codex\\hooks.json'] }, sessionStart: 'rejected' as const, rejection: 'auth' as const, lastPipeAt: null, lastHookAt: null, lastAuthFailureAt: null, lastAuthFailureCode: 'auth' as const, authFailures: 2 }
  it('words every field; an auth failure is a count, never an identity', () => {
    expect(hookLines(hooks)).toEqual([
      'Configuração dos hooks: arquivo: C:\\u\\.codex\\hooks.json', 'SessionStart: recusado (autenticação)', 'Último contato pelo pipe: nunca', 'Último hook: nunca',
      'Falhas de autenticação: 2 (a última às nunca; origem não comprovada)'
    ])
    expect(hookLines({ ...hooks, sessionStart: 'never', rejection: null, authFailures: 0, configuration: { source: 'unknown', files: [] } }).slice(0, 2)).toEqual(['Configuração dos hooks: desconhecida', 'SessionStart: nunca chegou'])
  })
  it('the panel shows them under its own summary', () => {
    const html = renderToStaticMarkup(createElement(QueuePanel, { name: 'Codex', state: { agent: null, paused: false, requests: [], loading: false, hooks }, onCancel: async () => {}, onRefresh: async () => {} }))
    expect(html).toContain('Hooks do agente')
    expect(html).toContain('SessionStart: recusado (autenticação)')
  })
})

describe('reply read from the screen (5.27)', () => {
  const screen = Array.from({ length: 50 }, (_, line) => `linha ${line + 1}`).join('\n')
  it('labels it apart from a stcore reply, folds the screen to its last 40 lines and keeps a late explicit reply apart', () => {
    const view = describeRequest(request({ deliveryState: 'confirmed', outcome: 'replied', reason: 'screen_reply', result: screen, lateResult: 'feito' }))
    expect(view.status).toBe('Respondido pela tela')
    expect(describeRequest(request({ deliveryState: 'confirmed', outcome: 'replied', result: 'ok' })).status).toBe('Respondido')
    const html = render({ requests: [request({ deliveryState: 'confirmed', outcome: 'replied', reason: 'screen_reply', result: screen, lateResult: 'feito' })] })
    expect(html).toContain('Respondido pela tela')
    expect(html).toContain('Tela capturada do alvo')
    expect(html).toContain('linha 50')
    expect(html).not.toContain('linha 10\n')
    expect(html).toContain('Mostrar tudo (50 linhas)')
    expect(html).toContain('Resposta explícita tardia')
  })
  it('5.33b: an ask back resolves the request as answered by the agent itself, with no resolve actions', () => {
    const view = describeRequest(request({ deliveryState: 'confirmed', outcome: 'replied', reason: 'ask_back', result: 'pergunta de volta' }))
    expect(view).toMatchObject({ status: 'Respondido pelo próprio agente', tone: 'ok', answer: 'pergunta de volta' })
    expect(view.canResolve).toBeFalsy(); expect(view.canCancel).toBeFalsy()
  })
  it('names why main let a delivered request go (5.27c), as a warning that blocks nothing', () => {
    const cases: [string, string][] = [['screen_reply_timeout', 'Sem resposta pela tela em 15 min'], ['edge_revoked', 'Conexão removida'], ['target_exited', 'o alvo encerrou'], ['human_input', 'Você digitou no alvo; pedido liberado']]
    for (const [reason, text] of cases) {
      const released = request({ deliveryState: 'confirmed', outcome: 'unknown', reason })
      const view = describeRequest(released)
      expect(view).toMatchObject({ status: 'Sem resposta', tone: 'warn', reason: text, canResolve: false })
      expect(unconfirmed([released])).toBe(0)
    }
  })
  it('shows an unknown reason as its raw text', () => {
    expect(describeRequest(request({ outcome: 'replied', reason: 'novo_motivo', result: 'x' })).reason).toBe('novo_motivo')
  })
})
