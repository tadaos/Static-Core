import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ComponentManifest } from '../../../packages/protocol/components'

// The Trello factory component's pure rules (components/trello/model.js, a classic script setting globalThis.TrelloModel).
type Card = { id: string, name: string, desc: string, listId: string, labels: { id: string }[], members: { id: string }[], due: string | null, dueComplete: boolean, url: string | null, check: { done: number, total: number }, comments: number, attachments: number }
type Model = {
  parseBoard(json: unknown): null | { id: string, name: string, url: string | null, lists: { id: string, name: string }[], labels: { id: string, color: string }[], members: { id: string, initials: string }[], cards: Card[] }
  parseBoards(json: unknown): null | { id: string, name: string }[]
  initials(name: string): string
  dueState(card: Partial<Card>, now: number): string
  filterCards(cards: Card[], filters: Record<string, unknown>, me: string | null, now: number): Card[]
  classify(result: unknown): { kind: string, json?: unknown }
  backoff(attempt: number, retryAfter: string | undefined, now: number): number
  jitter(base: number, random: number): number
  ago(at: number, now: number): string
  boardPath(id: string): string
}
const root = join(__dirname, '..', '..', '..', 'components', 'trello')
let M: Model
beforeAll(() => {
  new Function(readFileSync(join(root, 'model.js'), 'utf8'))()
  M = (globalThis as unknown as { TrelloModel: Model }).TrelloModel
})
const NOW = Date.parse('2026-11-15T12:00:00Z')
const raw = () => ({
  id: 'b1', name: 'Quadro', url: 'https://trello.com/b/abc',
  lists: [{ id: 'l2', name: 'Feito', pos: 2 }, { id: 'l1', name: 'A fazer', pos: 1 }],
  labels: [{ id: 'g', name: 'bug', color: 'red_dark' }, { id: 'x', name: '', color: '<script>' }],
  members: [{ id: 'me', fullName: 'Ana Souza', initials: 'AS', username: 'ana' }, { id: 'm2', fullName: 'Bruno', username: 'b' }],
  cards: [
    { id: 'c1', name: 'Corrigir login', desc: 'texto <b>puro</b>', idList: 'l1', idLabels: ['g', 'nope'], idMembers: ['me'], due: '2026-11-15T10:00:00Z', dueComplete: false, shortUrl: 'https://trello.com/c/1', badges: { checkItems: 4, checkItemsChecked: 1, comments: 2, attachments: 1 }, pos: 2 },
    { id: 'c2', name: 'Revisar', desc: '', idList: 'l1', idLabels: [], idMembers: ['m2'], due: '2026-11-15T20:00:00Z', dueComplete: false, shortUrl: 'javascript:alert(1)', badges: {}, pos: 1 },
    { id: 'c3', name: 'Órfão', idList: 'gone', badges: {} },
    { id: 'c4', name: 'Pronto', idList: 'l2', due: '2026-11-01T10:00:00Z', dueComplete: true, badges: {}, pos: 3 }
  ]
})

describe('trello component', () => {
  it('ships a valid manifest with the required secret in parts for api.trello.com', () => {
    const manifest = ComponentManifest.parse(JSON.parse(readFileSync(join(root, 'component.json'), 'utf8')))
    expect(manifest.requests).toEqual({ http: ['https://api.trello.com'], storage: true, open: ['https://trello.com'], dispatch: true, notes: true })
    expect(manifest.messages?.description).toContain('"op":"detail"')
    expect(manifest.exposes!.map(expose => expose.key)).toEqual(['status', 'board', 'index', 'queue', 'changes', 'requests', 'actions'])
    const secret = manifest.secrets![0]
    expect(secret).toMatchObject({ key: 'trello', required: true, origins: ['https://api.trello.com'], inject: { header: 'Authorization' } })
    expect(secret.fields!.map(field => field.key)).toEqual(['apiKey', 'token'])
    const script = readFileSync(join(root, 'trello.js'), 'utf8')
    expect(script).toContain("const API = 'https://api.trello.com'")
    expect(script).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/)
    expect(script).not.toMatch(/[?&](key|token)=/)
  })
  it('parses a board: lists by pos, known labels and members only, orphan cards out, safe urls only', () => {
    const board = M.parseBoard(raw())!
    expect(board.lists.map(list => list.id)).toEqual(['l1', 'l2'])
    expect(board.cards.map(card => card.id)).toEqual(['c2', 'c1', 'c4'])
    const c1 = board.cards.find(card => card.id === 'c1')!
    expect(c1.labels.map(label => label.id)).toEqual(['g'])
    expect(board.labels.map(label => label.color)).toEqual(['red', 'none'])
    expect(c1).toMatchObject({ desc: 'texto <b>puro</b>', check: { done: 1, total: 4 }, comments: 2, attachments: 1, url: 'https://trello.com/c/1' })
    expect(board.cards.find(card => card.id === 'c2')!.url).toBeNull()
    expect(board.members.map(member => member.initials)).toEqual(['AS', 'BR'])
    expect(M.parseBoard({ id: 'b1', lists: [] })).toBeNull()
    expect(M.parseBoard(null)).toBeNull()
    expect(M.parseBoard({ ...raw(), id: '../x' })).toBeNull()
    expect(M.parseBoards([{ id: 'b1', name: 'A' }, { id: 'bad id' }])).toEqual([{ id: 'b1', name: 'A' }])
    expect(M.parseBoards({})).toBeNull()
  })
  it('due states and filters', () => {
    const board = M.parseBoard(raw())!
    expect(board.cards.map(card => M.dueState(card, NOW))).toEqual(['soon', 'over', ''])
    expect(M.filterCards(board.cards, { mine: true }, 'me', NOW).map(card => card.id)).toEqual(['c1'])
    expect(M.filterCards(board.cards, { mine: true }, null, NOW)).toEqual([])
    expect(M.filterCards(board.cards, { overdue: true }, null, NOW).map(card => card.id)).toEqual(['c1'])
    expect(M.filterCards(board.cards, { label: 'g' }, null, NOW).map(card => card.id)).toEqual(['c1'])
    expect(M.filterCards(board.cards, { list: 'l2' }, null, NOW).map(card => card.id)).toEqual(['c4'])
    expect(M.filterCards(board.cards, { text: 'PURO' }, null, NOW).map(card => card.id)).toEqual(['c1'])
  })
  it('v3 W3/W4: one key (GET only for http, replaces trelloWrite, help links) and every card action; actions and receipts read well', async () => {
    const { ComponentManifest } = await import('../../../packages/protocol/components')
    const manifest = ComponentManifest.parse(JSON.parse(readFileSync(join(root, 'component.json'), 'utf8')))
    expect(manifest.secrets!.map(secret => [secret.key, secret.use ?? 'http', secret.required === true])).toEqual([['trello', 'http', true]])
    expect(manifest.secrets![0]).toMatchObject({ methods: ['GET'], replaces: ['trelloWrite'] })
    expect(manifest.secrets![0].fields!.map(field => field.help?.url)).toEqual(['https://trello.com/power-ups/admin', 'https://trello.com/1/authorize?expiration=never&scope=read,write&response_type=token&key={apiKey}&name=staticCore'])
    expect(JSON.stringify(manifest)).not.toContain('somente leitura')
    expect(manifest.actions!.map(action => `${action.key} ${action.method} ${action.path}`)).toEqual(["create POST /1/cards", "rename PUT /1/cards/{id}", "desc PUT /1/cards/{id}", "due PUT /1/cards/{id}", "dueComplete PUT /1/cards/{id}", "labelAdd POST /1/cards/{id}/idLabels", "labelRemove DELETE /1/cards/{id}/idLabels/{idLabel}", "memberAdd POST /1/cards/{id}/idMembers", "memberRemove DELETE /1/cards/{id}/idMembers/{idMember}", "move PUT /1/cards/{id}", "archive PUT /1/cards/{id}", "unarchive PUT /1/cards/{id}", "delete DELETE /1/cards/{id}", "comment POST /1/cards/{id}/actions/comments", "checkItem PUT /1/cards/{id}/checkItem/{idCheckItem}",
      "commentEdit PUT /1/cards/{id}/actions/{idAction}/comments", "commentDelete DELETE /1/cards/{id}/actions/{idAction}/comments", "checklistCreate POST /1/checklists", "checklistRename PUT /1/checklists/{idChecklist}", "checklistDelete DELETE /1/checklists/{idChecklist}",
      "itemCreate POST /1/checklists/{idChecklist}/checkItems", "itemRename PUT /1/cards/{id}/checkItem/{idCheckItem}", "itemDelete DELETE /1/checklists/{idChecklist}/checkItems/{idCheckItem}"])
    // W4: every write is checked against the saved board (create by its list); only delete is destructive.
    const cardScope = { path: "/1/cards/{id}", field: "idBoard", storageKey: "board", storageField: "id" }, listScope = { path: "/1/lists/{idList}", field: "idBoard", storageKey: "board", storageField: "id" }
    for (const action of manifest.actions!.slice(0, 15)) expect(action.scope).toEqual(action.key === "create" ? listScope : action.key === "move" ? [cardScope, listScope] : cardScope)
    // W5: every action is scoped; a comment is also checked against its author (the saved member).
    const mineScope = { path: "/1/actions/{idAction}", field: "idMemberCreator", storageKey: "me", storageField: "id" }
    for (const action of manifest.actions!) expect([action.scope].flat().every(scope => scope && scope.field === "idBoard" || JSON.stringify(scope) === JSON.stringify(mineScope))).toBe(true)
    for (const key of ["commentEdit", "commentDelete"]) expect(manifest.actions!.find(action => action.key === key)!.scope).toEqual([cardScope, mineScope])
    // The wire name: the caller passes labelId/memberId, Trello gets value in the body.
    expect(["labelAdd", "memberAdd"].map(key => Object.values(manifest.actions!.find(action => action.key === key)!.params).find(param => param.name === "value")?.in)).toEqual(["body", "body"])
    expect(manifest.actions!.filter(action => action.returns === "json").map(action => action.key)).toEqual(["create", "checklistCreate", "itemCreate"])
    // A DELETE that only unlinks (label, member) is declared write; without it the host would read DELETE as destructive.
    expect(manifest.actions!.filter(action => action.method === "DELETE" && action.risk !== "destructive").map(action => [action.key, action.risk])).toEqual([["labelRemove", "write"], ["memberRemove", "write"]])
    expect(manifest.actions!.filter(action => action.risk === "destructive").map(action => action.key)).toEqual(["delete", "commentDelete", "checklistDelete", "itemDelete"])
    expect(manifest.actions!.find(action => action.key === 'checkItem')!.params.state).toMatchObject({ type: 'enum', options: ['complete', 'incomplete'] })
    const model = M as unknown as { actionsValue(write: unknown): Record<string, unknown>, receiptText(receipt: unknown): string, bytes(value: unknown): number, BUDGET: Record<string, number> }
    expect(model.actionsValue({ set: true, allowed: true })).toMatchObject({ available: true })
    expect(model.actionsValue(null)).toMatchObject({ available: false, reason: expect.stringContaining('sem a chave') })
    expect(model.actionsValue({ set: true, allowed: false })).toMatchObject({ available: false, reason: expect.stringContaining('Permissões') })
    expect(model.bytes(model.actionsValue(null))).toBeLessThanOrEqual(model.BUDGET.actions)
    expect(model.receiptText({ state: 'rejected', status: 404 })).toBe('erro 404 do Trello')
    // v2 V5: the hand-off text: short id, sanitized and cut title, how to read; never the description.
    const handoff = (M as unknown as { handoffText(card: unknown): string }).handoffText({ id: 'abcdef123456', name: 'Revisar‮ o\nplano ' + 'x'.repeat(100), desc: 'SEGREDO da descrição' })
    expect(handoff).toMatch(/^Tarefa Trello 123456 Revisar o plano x+…: leia a chave task\.abcdef123456 do card do Trello \(ferramenta component_read, ou stcore component read <card do Trello> --key task\.abcdef123456/)
    expect(handoff).not.toMatch(/SEGREDO|‮|\n/)
    expect(Buffer.byteLength(handoff)).toBeLessThanOrEqual(1024)
    // Codex P2: no dispatch when the pin failed, the board changed, the task left or its detail is not exposed yet.
    const ho = M as unknown as { handoffBlock(...args: unknown[]): string, handoffBadge(receipt: unknown, label: string): string }
    const board = { cards: [{ id: 'c1' }] }
    expect(ho.handoffBlock(null, 1, 1, board, 'c1', true)).toBe('')
    expect(ho.handoffBlock('trello_pin_limit', 1, 1, board, 'c1', false)).toContain('Até 5 tarefas')
    for (const failed of ['trello_failed', 'trello_stale']) expect(ho.handoffBlock(failed, 1, 1, board, 'c1', false)).toContain(failed)
    expect(ho.handoffBlock(null, 1, 2, board, 'c1', true)).toContain('quadro mudou')
    expect(ho.handoffBlock(null, 1, 1, board, 'c9', true)).toContain('quadro mudou')
    expect(ho.handoffBlock(null, 1, 1, null, 'c1', true)).toContain('quadro mudou')
    expect(ho.handoffBlock(null, 1, 1, board, 'c1', false)).toContain('ainda não foi exposto')
    // v2 V6: the note text: header (external content), title, list, due, labels, cut description, link; only LF.
    const md = (M as unknown as { noteMarkdown(card: unknown, board: unknown): string }).noteMarkdown(
      { id: 'c1', name: 'Revisar‮ plano', listId: 'l1', due: '2026-12-01T12:00:00.000Z', dueComplete: false, labels: [{ name: 'Urgente', color: 'red' }], url: 'https://trello.com/c/c1', desc: 'linha\r\nduas\tcom tab\u001b[2J ' + 'd'.repeat(5000) },
      { lists: [{ id: 'l1', name: 'A fazer' }] })
    expect(md.startsWith('> Copiado do Trello em ')).toBe(true)
    expect(md).toContain('conteúdo externo')
    expect(md).toContain('## Revisar plano')
    expect(md).toContain('- Lista: A fazer')
    expect(md).toContain('- Prazo: ')
    expect(md).toContain('- Etiquetas: Urgente')
    expect(md).toContain('- Link: https://trello.com/c/c1')
    expect(md).toContain('linha\nduas com tab[2J')
    expect(md).not.toMatch(/[\x00-\x09\x0b-\x1f‮]/)
    expect(Buffer.byteLength(md)).toBeLessThanOrEqual(8192)
    // Codex P2: uncertain is not "não enviada".
    expect(ho.handoffBadge({ state: 'uncertain' }, 'Codex')).toBe('entrega incerta a Codex: confira no agente')
    expect(ho.handoffBadge({ state: 'sending' }, 'Codex')).toBe('na fila de Codex')
    expect(ho.handoffBadge({ state: 'confirmed' }, 'Codex')).toBe('enviada a Codex')
    expect(ho.handoffBadge(undefined, 'Codex')).toContain('aguardando')
    expect(ho.handoffBadge({ state: 'failed_unsent' }, 'Codex')).toContain('não enviada a Codex')
    expect(model.receiptText({ state: 'uncertain' })).toContain('incerto')
    expect(model.receiptText({ state: 'failed_unsent', code: 'component_credential_unavailable' })).toContain('sem a chave')
  })
  it('v2 V1: search folds case and accents, needs every word, and reads etiquetas and membros', () => {
    const model = M as unknown as { matchText(card: unknown, query: string): boolean, exposedFooter(count: unknown, readers: unknown): string }
    const card = { name: 'Revisão do plano', desc: 'texto', labels: [{ name: 'Urgente' }], members: [{ name: 'Ana Souza', username: 'ana' }] }
    expect(model.matchText(card, '')).toBe(true)
    expect(model.matchText(card, '  REVISAO  ')).toBe(true)
    expect(model.matchText(card, 'plano urgente')).toBe(true)
    expect(model.matchText(card, 'souza')).toBe(true)
    expect(model.matchText(card, 'plano ausente')).toBe(false)
    expect(model.matchText({ name: 'x', desc: '' }, 'x')).toBe(true)
    expect(model.matchText(card, `${'plano '.repeat(16)}ausente`)).toBe(false)
    expect(model.exposedFooter(null, 2)).toBe('')
    expect(model.exposedFooter({ listed: 0, detailed: 0 }, 2)).toBe('')
    expect(model.exposedFooter({ listed: 12, detailed: 0 }, 2)).toBe('12 tarefas expostas a 2 cards ligados')
    expect(model.exposedFooter({ listed: 1, detailed: 1 }, 1)).toBe('1 tarefa exposta a 1 card ligado · 1 com detalhe')
    expect(model.exposedFooter({ listed: 3, detailed: 0 }, 0)).toBe('3 tarefas expostas a 0 cards ligados')
    expect(model.exposedFooter({ listed: 3, detailed: 0 }, null)).toBe('3 tarefas expostas')
  })
  it('classifies answers: truncated is never a board, auth stops, rate and 5xx back off', () => {
    expect(M.classify({ status: 200, body: '{"id":"b1"}', truncated: true }).kind).toBe('truncated')
    expect(M.classify({ status: 200, body: '{"id":"b1"}' })).toEqual({ kind: 'ok', json: { id: 'b1' } })
    expect(M.classify({ status: 200, body: '{nope' }).kind).toBe('other')
    expect(['401', '403', '404', '429', '503', '302'].map(status => M.classify({ status: Number(status), body: '' }).kind)).toEqual(['auth', 'auth', 'missing', 'rate', 'server', 'other'])
    expect(M.backoff(1, '120', NOW)).toBe(120000)
    expect(M.backoff(1, new Date(NOW + 90000).toUTCString(), NOW)).toBe(90000)
    expect(M.backoff(1, undefined, NOW)).toBe(30000)
    expect(M.backoff(3, undefined, NOW)).toBe(120000)
    expect(M.backoff(20, undefined, NOW)).toBe(900000)
    expect(M.backoff(1, '0', NOW)).toBe(5000)
    expect([M.jitter(60000, 0), M.jitter(60000, 0.999)]).toEqual([54000, 65988])
    expect(M.ago(NOW - 42000, NOW)).toBe('há 42s')
    expect(M.boardPath('b1')).toMatch(/^\/1\/boards\/b1\?fields=name,url&lists=open/)
  })
})

describe('trello component: what agents read (T3/T4)', () => {
  type Page = { source: string, revision: number, total: number, page: number, pages: number, truncated: boolean, next: number | null, tasks: { id: string, title: string, list: string, check: string | null }[] }
  const X = () => M as unknown as Model & {
    BUDGET: Record<string, number>, bytes(value: unknown): number, boardValue(board: unknown): { source: string, lists: { id: string, tasks: number }[] }
    indexPages(board: unknown, revision: number): Page[], taskValue(card: unknown, board: unknown, detail: unknown, at: string): Record<string, unknown> & { description: string, comments: unknown[], checklists: { items: unknown[] }[] }
    parseRequest(payload: unknown): unknown, evict(entries: { id: string, bytes: number, used: number }[], pinned: Set<string>): string[]
  }
  const big = (count: number) => M.parseBoard({ ...raw(), cards: Array.from({ length: count }, (_, at) => ({ id: `c${at}`, name: 'Tarefa '.repeat(30) + at, idList: at % 2 ? 'l1' : 'l2', badges: { checkItems: 2, checkItemsChecked: 1 }, pos: at })) })!
  it('index: every open card on some page, each page within its budget, total/truncated/next/revision', () => {
    const one = X().indexPages(M.parseBoard(raw()), 3)
    expect(one).toHaveLength(1)
    expect(one[0]).toMatchObject({ source: 'trello', revision: 3, total: 3, page: 0, pages: 1, truncated: false, next: null })
    expect(one[0].tasks.map(task => task.id)).toEqual(['c2', 'c1', 'c4'])
    expect(one[0].tasks[1]).toMatchObject({ list: 'A fazer', check: '1/4' })
    const pages = X().indexPages(big(1500), 1)
    expect(pages.length).toBeGreaterThan(1)
    expect(pages.flatMap(page => page.tasks).length).toBe(1500)
    for (const page of pages) expect(X().bytes(page)).toBeLessThanOrEqual(X().BUDGET.index)
    expect(pages[0]).toMatchObject({ truncated: true, next: 1, total: 1500 })
    expect(pages.at(-1)!.next).toBeNull()
    expect(pages[0].tasks[0].title.length).toBeLessThanOrEqual(120)
  })
  it('budgets add up inside the host limits (256 KiB per instance, 64 KiB per value, 32 keys)', () => {
    const b = X().BUDGET
    expect(b.status + b.board + b.index * (1 + b.pages) + b.tasks + b.requests + b.queue + b.changes).toBeLessThanOrEqual(250 * 1024)
    expect(Math.max(b.status, b.board, b.index, b.task, b.requests)).toBeLessThanOrEqual(65536)
    expect(6 + b.pages + b.taskCount).toBeLessThanOrEqual(30)
    expect(b.task * b.pins).toBeLessThanOrEqual(b.tasks)
  })
  it('task detail: description, checklists and 5 comments, shrunk to its budget; board value counts lists', () => {
    const board = M.parseBoard(raw())!, card = board.cards[1]
    const detail = { desc: 'x'.repeat(20000), checklists: [{ name: 'Passos', checkItems: [{ name: 'a', state: 'complete' }, { name: 'b', state: 'incomplete' }] }],
      actions: Array.from({ length: 9 }, (_, at) => ({ date: '2026-11-15T10:00:00Z', memberCreator: { fullName: 'Ana' }, data: { text: 'c'.repeat(3000) + at } })) }
    const value = X().taskValue(card, board, detail, '2026-11-15T12:00:00.000Z')
    expect(value).toMatchObject({ source: 'trello', id: 'c1', list: 'A fazer', url: 'https://trello.com/c/1' })
    expect(value.description.length).toBeLessThanOrEqual(8192)
    expect(value.comments.length).toBeLessThanOrEqual(5)
    expect(X().bytes(value)).toBeLessThanOrEqual(X().BUDGET.task)
    expect(X().taskValue(card, board, { checklists: detail.checklists }, 'now').checklists[0].items).toEqual([{ name: 'a', done: true }, { name: 'b', done: false }])
    expect(X().boardValue(board)).toMatchObject({ source: 'trello', lists: [{ id: 'l1', tasks: 2 }, { id: 'l2', tasks: 1 }] })
  })
  it('T5 queue: my open tasks by due date (none last); changes since the previous sample, bounded', () => {
    const Q = M as unknown as { myQueue(board: unknown, me: string | null): { id: string }[], queueValue(board: unknown, me: string | null, revision: number): { known: boolean, total: number, truncated: boolean, tasks: { id: string }[] },
      changesValue(previous: unknown, next: unknown, revision: number): { since: string | null, total: number, truncated: boolean, changes: { kind: string, id: string, from?: string, to?: string, how?: string }[] }, snapshot(board: unknown, at: string): unknown }
    const json = raw()
    json.cards.push({ id: 'c5', name: 'Sem prazo meu', idList: 'l2', idMembers: ['me'], badges: {}, pos: 9 } as never, { id: 'c6', name: 'Cedo', idList: 'l2', idMembers: ['me'], due: '2026-11-01T00:00:00Z', badges: {}, pos: 8 } as never)
    const board = M.parseBoard(json)!
    expect(Q.myQueue(board, 'me').map(card => card.id)).toEqual(['c6', 'c1', 'c5'])
    expect(Q.myQueue(board, null)).toEqual([])
    expect(Q.queueValue(board, null, 1)).toMatchObject({ known: false, total: 0 })
    expect(Q.queueValue(board, 'me', 1)).toMatchObject({ known: true, total: 3, truncated: false })
    const first = Q.changesValue(null, board, 1)
    expect(first).toMatchObject({ since: null, total: 0, changes: [] })
    const later = raw()
    later.cards = later.cards.filter(card => card.id !== 'c2')
    later.cards[0] = { ...later.cards[0], idList: 'l2' }
    later.cards.push({ id: 'c9', name: 'Nova', idList: 'l1', badges: {}, pos: 1 } as never)
    const after = M.parseBoard(later)!
    const delta = Q.changesValue(Q.snapshot(M.parseBoard(raw()), '2026-11-15T11:59:00.000Z'), after, 2)
    expect(delta.since).toBe('2026-11-15T11:59:00.000Z')
    expect(delta.changes.map(change => change.kind + ':' + change.id).sort()).toEqual(['completed:c2', 'created:c9', 'moved:c1'])
    expect(delta.changes.find(change => change.kind === 'moved')).toMatchObject({ from: 'A fazer', to: 'Feito' })
    const many = M.parseBoard({ ...raw(), cards: Array.from({ length: 400 }, (_, at) => ({ id: 'n' + at, name: 'x'.repeat(120), idList: 'l1', badges: {}, pos: at })) })!
    const bounded = Q.changesValue(Q.snapshot(M.parseBoard({ ...raw(), cards: [] }), 'then'), many, 3)
    expect(bounded).toMatchObject({ total: 400, truncated: true })
    expect(X().bytes(bounded)).toBeLessThanOrEqual(X().BUDGET.changes)
  })
  it('requests are strict JSON shapes; LRU keeps pins', () => {
    const P = X().parseRequest
    expect(P({ op: 'detail', id: 'c1' })).toEqual({ op: 'detail', id: 'c1' })
    expect(P({ op: 'page', n: 2 })).toEqual({ op: 'page', n: 2 })
    expect(P({ op: 'refresh' })).toEqual({ op: 'refresh' })
    for (const bad of ['detail c1', null, [], { op: 'detail' }, { op: 'detail', id: '../x' }, { op: 'detail', id: 'c1', extra: 1 }, { op: 'page', n: -1 }, { op: 'page', n: 1.5 }, { op: 'refresh', now: true }, { op: 'move', id: 'c1' }]) expect(P(bad)).toBeNull()
    const entries = Array.from({ length: 20 }, (_, at) => ({ id: `t${at}`, bytes: 1000, used: at }))
    const dropped = X().evict(entries, new Set(['t0', 't1']))
    expect(dropped).toEqual(['t2', 't3', 't4', 't5'])
    expect(X().evict([{ id: 'a', bytes: 50000, used: 1 }, { id: 'b', bytes: 50000, used: 2 }], new Set(['a']))).toEqual(['b'])
  })
  it("v3 W4: drop position between neighbours and the due input in local time", () => {
    const W = M as unknown as { dropPosition(positions: number[], before: number): number | string, localInput(iso: string | null): string }
    expect(W.dropPosition([], -1)).toBe("bottom")
    expect(W.dropPosition([10, 20, 40], -1)).toBe("bottom")
    expect(W.dropPosition([10, 20, 40], 0)).toBe("top")
    expect(W.dropPosition([10, 20, 40], 2)).toBe(30)
    expect(W.dropPosition([10, 20], 5)).toBe("bottom")
    expect(W.dropPosition([1, 1], 1)).toBe("bottom")
    expect(W.localInput(null)).toBe("")
    expect(W.localInput("nada")).toBe("")
    const local = W.localInput("2026-11-15T10:05:00Z")
    expect(local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    expect(new Date(local).toISOString()).toBe("2026-11-15T10:05:00.000Z")
  })
})
