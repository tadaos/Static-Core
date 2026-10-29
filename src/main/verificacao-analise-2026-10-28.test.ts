// Verificação dos achados de progress/v5/analise-conversa-2026-10-28.md contra o código real (banco em memória, telas
// sintéticas, sem sessão paga). Cada teste DOCUMENTA o comportamento atual: um `expect` que passa aqui prova o achado.
// Conforme os lotes 5.53–5.57 fecham, as asserções do grupo correspondente são invertidas e passam a provar a correção
// (grupo A: 5.54, 2026-10-29).
import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Requests, renderEnvelope } from './requests'
import { Dispatcher } from './dispatcher'
import { SessionRegistry } from './session-registry'
import { commandExitCode, commandOutput, runCommand } from '../cli/commands'
import { ScreenReplyObserver } from './delivery/screen-reply'
import { deliveryScreen } from './delivery/host'
import { createCodexAdapter } from './delivery/codex'
import { createClaudeAdapter } from './delivery/claude'
import { claudeLayoutReadiness } from './claude-readiness'
import { inspection } from './delivery/test-screens'
import { codexInspection, codex164Inspection } from './delivery/codex.test-screens'
import type { Inspection } from './terminals'

const open = () => new Requests(new DatabaseSync(':memory:'))
// A→B confirmado (colado e Enter visto): o estado em que um ask espera a resposta por tela.
function confirmed(requests: Requests, origin: string, target: string, body: string, askBack = true) {
  const row = requests.send(origin, target, body, randomUUID(), askBack)
  requests.attempted(row.id)
  expect(requests.submit(target, 'codex', renderEnvelope(row), `turn-${row.id}`)).toBe(true)
  return requests.get(row.id)
}

describe('A. ask back por pedido (5.54 / D54+D55)', () => {
  it('A1: o segundo ask B→A depois de reportar entra como prompt comum (como no Maestri) e o late_result anterior fica', () => {
    const requests = open()
    const ask = confirmed(requests, 'A', 'B', 'Tarefa 1: faça X e reporte com stcore ask A')
    // A tela de B foi devolvida primeiro (screen_reply), como no uso normal.
    requests.screenReply(ask.id, 'tela de B')
    // B reporta: ask back tardio. Vira late_result e prompt novo em A.
    const report = requests.send('B', 'A', 'Aqui é B. Tarefa 1 entregue.', randomUUID(), true)
    expect(requests.get(ask.id)).toMatchObject({ outcome: 'replied', reason: 'screen_reply', late_result: 'Aqui é B. Tarefa 1 entregue.' })
    expect(report.outcome).toBe('pending')
    // B quer perguntar outra coisa a A: o send cria a linha, pendente, e não mexe no late_result já guardado.
    const questionId = randomUUID()
    expect(() => requests.send('B', 'A', 'Aqui é B. Qual porta uso?', questionId, true)).not.toThrow()
    expect(requests.get(questionId)).toMatchObject({ outcome: 'pending', delivery_state: 'queued' })
    expect(requests.get(ask.id).late_result).toBe('Aqui é B. Tarefa 1 entregue.')
  })
  it('A2: com dois asks em voo, o ask back resolve o mais ANTIGO (FIFO); o segundo espera o próximo', () => {
    const requests = open()
    const first = confirmed(requests, 'A', 'B', 'Tarefa 1')
    const second = confirmed(requests, 'A', 'B', 'Tarefa 2')
    requests.send('B', 'A', 'Aqui é B. Resultado da tarefa 1: ...', randomUUID(), true)
    expect(requests.get(first.id)).toMatchObject({ outcome: 'replied', reason: 'ask_back', result: 'Aqui é B. Resultado da tarefa 1: ...' })
    expect(requests.get(second.id)).toMatchObject({ outcome: 'pending', result: null })
    requests.send('B', 'A', 'Aqui é B. Resultado da tarefa 2: ...', randomUUID(), true)
    expect(requests.get(second.id)).toMatchObject({ outcome: 'replied', reason: 'ask_back', result: 'Aqui é B. Resultado da tarefa 2: ...' })
    // Limite inerente (igual no Maestri): se o pedido 1 já foi respondido por tela e o 2 está em voo, o relato da
    // tarefa 1 resolve o 2, porque nada no texto identifica o pedido.
  })
  it('A3: o ask back resolve o ask de A na hora, mas o pedido B→A fica na fila e o ask seguinte de A não o resolve', () => {
    const requests = open()
    const ask = confirmed(requests, 'A', 'B', 'Tarefa 1')
    const report = requests.send('B', 'A', 'Aqui é B. Tarefa 1 entregue.', randomUUID(), true)
    expect(requests.get(ask.id)).toMatchObject({ outcome: 'replied', reason: 'ask_back' })
    // A continua o turno (ocupado): o relatório de B nunca é colado; B segue esperando a tela de A.
    expect(requests.get(report.id)).toMatchObject({ outcome: 'pending', delivery_state: 'queued' })
    // A despacha a tarefa 2 por ask: não resolve o pedido de B (não confirmado), e fica queued porque B está na CLI.
    const next = requests.send('A', 'B', 'Tarefa 2', randomUUID(), true)
    expect(requests.get(report.id)).toMatchObject({ outcome: 'pending', delivery_state: 'queued' })
    expect(requests.get(next.id)).toMatchObject({ outcome: 'pending', delivery_state: 'queued' })
  })
  it('A3 (CLI): quando o send resolveu um ask do destinatário, o ask de B volta na hora, exit 0, com a nota (como no Maestri)', async () => {
    let clock = 0
    const calls: string[] = []
    const id = randomUUID(), resolved = randomUUID()
    const call = async <T,>(_c: unknown, method: string, _p: unknown) => {
      calls.push(method)
      if (method === 'send') return { id, outcome: 'pending', delivery_state: 'queued', result: null, askBack: resolved } as T
      throw new Error(method)
    }
    const result = await runCommand(['ask', 'A', 'Aqui é B. Tarefa 1 entregue.'], { pipe: 'p', sessionId: 's', generation: 1, token: 't' }, call as never, { readStdin: async () => '', now: () => clock, sleep: async ms => { clock += ms } })
    expect(result).toMatchObject({ outcome: 'pending', askBack: resolved })
    expect(clock).toBe(0)
    expect(calls).toEqual(['send'])
    expect(commandExitCode('ask', result)).toBe(0)
    expect(commandOutput('ask', result)).toMatch(/^OK: A had an ask waiting for you/)
  })
})

describe('D. prazos e CLI (5.56 / D58)', () => {
  it('D1: o main espera o máximo da CLI (1 h) depois da confirmação; aos 40 min a tela e o ask back ainda entram no pedido', () => {
    const requests = open()
    const ask = confirmed(requests, 'A', 'B', 'Tarefa longa (40 min)')
    const at = JSON.parse(requests.get(ask.id).confirmation!).at as number
    requests.expireScreenReplies(at + 900000)
    expect(requests.get(ask.id)).toMatchObject({ outcome: 'pending' })
    requests.expireScreenReplies(at + 2400000)
    expect(requests.get(ask.id)).toMatchObject({ outcome: 'pending' })
    // B termina aos 40 min: o ask back fecha o pedido com o resultado inteiro.
    requests.send('B', 'A', 'Aqui é B. Tarefa longa entregue.', randomUUID(), true)
    expect(requests.get(ask.id)).toMatchObject({ outcome: 'replied', reason: 'ask_back', result: 'Aqui é B. Tarefa longa entregue.' })
    expect(requests.pendingTarget('A')).toHaveLength(1)
    // Só depois de 1 h sem resposta o pedido vira unknown.
    const other = confirmed(requests, 'A', 'B', 'Tarefa de 2 h')
    const at2 = JSON.parse(requests.get(other.id).confirmation!).at as number
    requests.expireScreenReplies(at2 + 3600000)
    expect(requests.get(other.id)).toMatchObject({ outcome: 'unknown', reason: 'screen_reply_timeout' })
  })
  it('D2: stcore cancel <id> sem --expected-agent-id cancela o pedido do remetente, também para agente em card pwsh', async () => {
    const db = new DatabaseSync(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(db)
    const workspace = randomUUID(), origin = registry.create(workspace, 'claude'), shell = registry.create(workspace, 'pwsh')
    const target = registry.reserveInvocation(shell.id, 'codex', process.cwd())
    registry.invocationStarted(target.id); target.invocationState = 'running'
    const nodeId = randomUUID()
    const dispatcher = new Dispatcher(registry, requests, {}, undefined, () => [{ nodeId, title: 'GPT-Sol', type: 'terminal', sessionId: shell.id }], {
      deliveryLaunchBaseline: () => ({ promptRevision: 1, promptSeq: 1 }), preset: () => ({ delivery: 'tui', detector: 'codex', hooks: false }), adapters: { codex: createCodexAdapter() },
      // Alvo ocupado: nada é colado, o pedido fica queued (cancelável em tese).
      terminal: { async inspect() { return codexInspection(undefined, { lines: ['esc to interrupt', ...codexInspection().lines.slice(1)] }) }, write() {} }
    })
    try {
      const row = await dispatcher.rpc(origin, 'send', { target: 'GPT-Sol', body: 'Tarefa 1', requestId: randomUUID() }) as { id: string; target: string }
      expect(row.target).toBe(target.id)
      expect(target.shellId).toBe(shell.id)
      await dispatcher.pump(target.id)
      expect(requests.get(row.id)).toMatchObject({ outcome: 'pending', delivery_state: 'queued' })
      // A flag continua valendo quando vem: id errado é agent_changed.
      await expect(dispatcher.rpc(origin, 'cancel', { requestId: row.id, expectedAgentId: 'outro' })).rejects.toThrow('agent_changed')
      // O que a CLI manda por padrão (`stcore cancel <id>`): cancela.
      expect(await dispatcher.rpc(origin, 'cancel', { requestId: row.id })).toMatchObject({ outcome: 'cancelled' })
    } finally { await dispatcher.close(); db.close() }
  })
  it('D3: limite único de 32 KB (UTF-8) em Requests e no dispatcher, com a mesma mensagem', () => {
    const requests = open()
    expect(() => requests.send('A', 'B', 'x'.repeat(32768))).not.toThrow()
    expect(() => requests.send('A', 'B', 'x'.repeat(32769))).toThrow('Request body exceeds 32 KB')
    expect(() => requests.send('A', 'B', 'é'.repeat(16385))).toThrow('Request body exceeds 32 KB')
  })
})

describe('C. ocupado/ocioso pelo ciclo do turno (5.55 / D57)', () => {
  it('C1 (Codex): uma linha de resposta "* Carregando dados..." não segura o observer; a resposta sai no pump seguinte ao fim do turno', () => {
    const observer = new ScreenReplyObserver(), working = codex164Inspection()
    working.lines[0] = 'Worked for 12s'; working.lines[1] = '• Working (1s • esc to interrupt)'
    expect(observer.observe('codex', deliveryScreen(working, 0, null))).toBeNull()
    const text = codex164Inspection()
    text.lines[0] = 'Worked for 5s'; text.lines[1] = '  * Carregando dados...'
    expect(observer.observe('codex', deliveryScreen(text, 500, null))).toBeNull()
    // D61 (5.59): a resposta sai quando a tela assenta (hash estável 2 s), não mais por reconhecer o "Worked for".
    expect(observer.observe('codex', deliveryScreen(text, 2499, null))).toBeNull()
    expect(observer.observe('codex', deliveryScreen(text, 2500, null))).toBe(text.lines.join('\n'))
  })
  it('C1 (Claude): a mesma linha, ou "esc to interrupt" citado no transcript, não bloqueia mais a COLAGEM', () => {
    const spinnerLike = inspection(); spinnerLike.lines[1] = '  * Carregando dados…'
    expect(claudeLayoutReadiness(spinnerLike).reasons).not.toContain('busy-spinner')
    const quoted = inspection(); quoted.lines[1] = '  A tela do Codex mostra "esc to interrupt" enquanto trabalha.'
    expect(claudeLayoutReadiness(quoted).reasons).not.toContain('busy')
    expect(createClaudeAdapter().ready(deliveryScreen(quoted, 0, null)).reason).not.toBe('busy')
    const codexQuoted = codexInspection(); codexQuoted.lines[1] = 'O rodapé diz esc to interrupt durante o turno'
    expect(createCodexAdapter().ready(deliveryScreen(codexQuoted, 0, null)).reason).not.toBe('modal_or_busy')
    // O status de verdade continua contando, pela forma e pelo lugar.
    const real = inspection(); real.lines[1] = '✶ Pollinating… (3s · esc to interrupt)'
    expect(claudeLayoutReadiness(real).ready).toBe(false)
  })
  it('C2 (Codex): sem prova de que o turno começou, a tela de ANTES do turno nunca vira a resposta; com o ciclo visto, sai', () => {
    // Tela logo depois do Enter: caixa limpa, "Worked for" do turno ANTERIOR ainda visível, spinner ainda não desenhado.
    const after = codex164Inspection()
    after.lines[0] = 'Worked for 12s'; after.lines[1] = '  (resposta da tarefa anterior)'; after.lines[2] = '› Tarefa 2: faça Y'
    // D61 (5.59): "nunca" virou "não antes de 10 s": uma tela que não muda nada depois do Enter volta pelo fallback de
    // tempo, como o Maestri faz com o shell; qualquer mudança antes disso é a prova do turno.
    const observer = new ScreenReplyObserver()
    for (const at of [0, 500, 3000, 9000]) expect(observer.observe('codex', deliveryScreen(after, at, null))).toBeNull()
    const working = codex164Inspection(); working.lines[1] = '• Working (1s • esc to interrupt)'
    expect(observer.observe('codex', deliveryScreen(working, 9500, null))).toBeNull()
    const done = codex164Inspection(); done.lines[0] = 'Worked for 48s'; done.lines[1] = '  Resultado da tarefa 2'
    expect(observer.observe('codex', deliveryScreen(done, 10000, null))).toBeNull()
    expect(observer.observe('codex', deliveryScreen(done, 12000, null))).toBe(done.lines.join('\n'))
    const still = new ScreenReplyObserver()
    expect(still.observe('codex', deliveryScreen(after, 0, null))).toBeNull()
    expect(still.observe('codex', deliveryScreen(after, 10000, null))).toBe(after.lines.join('\n'))
  })
  it('C3 (Claude): um prompt de permissão parado não é resposta: o pedido fica esperando a decisão do usuário', () => {
    const raw = inspection()
    raw.lines = ['● Bash(rm -rf build)', '', 'Do you want to proceed?', '❯ 1. Yes', '  2. No', '']
    raw.rows = raw.lines.length; raw.cursor = { x: 0, y: 3 }
    raw.styled = raw.lines.map((text, row) => ({ row, runs: [{ text, fg: -1, bg: -1, dim: false, italic: false, inverse: false }] }))
    const observer = new ScreenReplyObserver()
    expect(observer.observe('claude', deliveryScreen(raw, 0, null))).toBeNull()
    expect(observer.observe('claude', deliveryScreen(raw, 2000, null))).toBeNull()
    expect(observer.observe('claude', deliveryScreen(raw, 60000, null))).toBeNull()
    expect(observer.waiting).toBe('user_permission')
  })
})

describe('B. Enter atrasado do D53 (host + dispatcher), 5.53 / D56', () => {
  it('B1/B2: com um único pedido, o texto desenhado depois recebe o Enter no pump seguinte e o pedido volta a pending, confirma e recebe a resposta', async () => {
    const db = new DatabaseSync(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(db)
    const workspace = randomUUID(), origin = registry.create(workspace, 'claude'), shell = registry.create(workspace, 'pwsh')
    const target = registry.reserveInvocation(shell.id, 'codex', process.cwd())
    registry.invocationStarted(target.id); target.invocationState = 'running'
    const nodeId = randomUUID()
    const A = 'Aqui é o Opus. Tarefa 9: confira o prazo das metas.'
    const B = 'Aqui é o Opus. Tarefa 10: ajustes em relatorios.js.'
    let clock = 100000, screen: Inspection = codexInspection()
    const writes: string[] = []
    const dispatcher = new Dispatcher(registry, requests, {}, undefined, () => [{ nodeId, title: 'GPT-Sol', type: 'terminal', sessionId: shell.id }], {
      deliveryLaunchBaseline: () => ({ promptRevision: 1, promptSeq: 1 }), preset: () => ({ delivery: 'tui', detector: 'codex', hooks: false }), adapters: { codex: createCodexAdapter() },
      terminal: {
        now: () => clock, async sleep(ms) { clock += ms }, pasteTimeoutMs: 450, confirmationTimeoutMs: 450, settleMs: 5000,
        async inspect() { return screen },
        // A colagem NÃO é desenhada durante a tentativa (D53); o Enter também não muda a tela sozinho.
        write(_id, text) { writes.push(text === '\r' ? 'enter' : text.includes('Tarefa 10') ? 'paste B' : 'paste A') }
      }
    })
    const drain = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 5)) }
    try {
      const a = await dispatcher.rpc(origin, 'send', { target: 'GPT-Sol', body: A, requestId: randomUUID() }) as { id: string }
      await drain(() => requests.get(a.id).outcome === 'unknown')
      expect({ row: requests.get(a.id), reason: target.deliveryReason, writes }).toMatchObject({ row: { outcome: 'unknown', delivery_phase: 'unknown', reason: 'paste_not_verified' } })
      expect(writes).toEqual(['paste A'])
      // Agora o Codex desenha o texto de A inteiro na caixa. O pump seguinte (timer de 500 ms do app), sem outro pedido,
      // reavalia a colagem retida e dá o Enter de A.
      screen = codexInspection(A)
      for (let i = 0; i < 10 && !writes.includes('enter'); i++) { clock += 500; await dispatcher.pump(target.id) }
      expect(writes).toEqual(['paste A', 'enter'])
      // O Codex aceitou o Enter (caixa limpa): A é confirmado e volta a pending, com observador de resposta.
      screen = codexInspection(undefined, { seq: 3 })
      for (let i = 0; i < 10 && requests.get(a.id).delivery_phase !== 'confirmed'; i++) { clock += 500; await dispatcher.pump(target.id) }
      expect(requests.get(a.id)).toMatchObject({ outcome: 'pending', delivery_phase: 'confirmed' })
      expect(requests.get(a.id).confirmation).not.toBeNull()
      // O turno roda (status visto) e termina: a tela ociosa estável vira a resposta de A; o Opus recebe a tarefa 9.
      const busyLines = codexInspection(undefined, { seq: 4 }).lines.slice(); busyLines[1] = '• Working (1s • esc to interrupt)'
      screen = codexInspection(undefined, { seq: 4, lines: busyLines })
      clock += 500; await dispatcher.pump(target.id)
      expect(requests.get(a.id).outcome).toBe('pending')
      screen = codexInspection(undefined, { seq: 5 })
      for (let i = 0; i < 10 && requests.get(a.id).outcome === 'pending'; i++) { clock += 2500; await dispatcher.pump(target.id) }
      expect(requests.get(a.id)).toMatchObject({ outcome: 'replied', reason: 'screen_reply' })
      // Um pedido B posterior é colado normalmente.
      const b = await dispatcher.rpc(origin, 'send', { target: 'GPT-Sol', body: B, requestId: randomUUID() }) as { id: string }
      await drain(() => writes.includes('paste B'))
      expect(writes.slice(0, 3)).toEqual(['paste A', 'enter', 'paste B'])
      expect(requests.get(b.id).attempted_at).not.toBeNull()
    } finally { await dispatcher.close(); db.close() }
  }, 30000)
})
