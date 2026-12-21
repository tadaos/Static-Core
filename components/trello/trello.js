// Trello (factory component, plano-trello T2–T4): a read-only board viewer for people, and what agents connected to
// the card read (agents.js). Auth is the host's secret in parts "trello" (API key + token, joined by the host into the
// Authorization header for https://api.trello.com; the iframe never sees it). Before any fetch it asks secrets.status.
// One board GET per cycle: 60 s with jitter, only while the card is visible, one fetch in flight, a cooldown on
// Atualizar, backoff on 429/5xx (Retry-After); 401/403/404 or a lost permission stops and clears (lost()). A truncated
// or malformed answer never shows as an empty board: the last good sample stays, marked stale. The board lives only in
// memory; storage keeps only the chosen board's id. Every answer belongs to the epoch it was asked in (agents.epoch):
// choosing another board starts a new one and an older answer is dropped, then the current choice is loaded. Everything
// from Trello goes in by textContent; images, attachments and links never load by themselves.
const API = 'https://api.trello.com'
const M = globalThis.TrelloModel
const $ = id => document.getElementById(id)
const PERIOD = 60000, COOLDOWN = 10000, SECRET = 'trello', BOARD_KEY = 'board'

const S = {
  phase: 'bridge', // bridge | nosecret | denied | noboard | loading | ok | empty | auth | missing | rate | error
  boardId: null, board: null, sampledAt: 0, stale: '', nextAt: 0, failures: 0, stopped: false, rate: false,
  me: null, filters: { list: '', label: '', mine: false, overdue: false, text: '', queue: false }, open: new Set(),
  picker: null, // null | { boards: null | [{id, name}], problem: '' }
  inFlight: false, pending: false, again: false, visible: false, cooldownUntil: 0, note: '',
  // v2 V4: the write token's status (secrets.status), this card's receipts by requestId (on('actions')), which card each
  // of the user's own proposals is for, checklists read on demand and the comment drafts.
  write: undefined, receipts: new Map(), mine: new Map(), checklists: new Map(), drafts: new Map(),
  // v2 V5: the "Entregar a…" menu (one card at a time) and, in memory, which task went to whom (gone when it closes).
  targets: null, handoffs: new Map(),
  // v2 V6: the "Copiar para nota…" menu and which task was copied to which note (in memory).
  noteTargets: null, copies: new Map(),
  // v3 W4: the column whose inline create is open (and its draft), the edit drafts per card, a delete waiting for its
  // second click, the archived card the footer offers to undo and the card being dragged.
  adding: null, edits: new Map(), confirmDelete: null, undo: null, dragging: null, focus: null
}
const UNDO_MS = 8000, CONFIRM_MS = 4000, ME_KEY = 'me'
// v3 W5: actions that change what the detail shows (comments, checklists): a confirmed one re-reads that card's detail.
const DETAIL_KEYS = new Set(['comment', 'commentEdit', 'commentDelete', 'checkItem', 'checklistCreate', 'checklistRename', 'checklistDelete', 'itemCreate', 'itemRename', 'itemDelete'])
// v3 W3: one key reads (http.request, GET only) and writes (the host's executor, declared actions only).
const WRITE_SECRET = SECRET
let timer = null

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
const code = error => String(error && error.message || error).match(/component_[a-z_]+/)?.[0] || ''
const get = path => window.staticcore.http.request({ url: API + path, headers: { Accept: 'application/json' } })
const info = () => ({ state: S.phase, sampledAt: S.sampledAt, stale: S.stale, nextAt: S.nextAt })

const A = globalThis.TrelloAgents.create({
  expose: (key, value) => window.staticcore.expose(key, value),
  unexpose: key => window.staticcore.unexpose(key),
  get, now: () => Date.now(), changed: () => render(),
  lost: kind => lost(kind)
})

// The secret first: not filled → nosecret; filled but not allowed (Permissões) → denied.
async function ready() {
  let status
  try { status = await window.staticcore.secrets.status() } catch { S.stale = 'A ponte não respondeu.'; return 'error' }
  const entry = (status || []).find(each => each.key === SECRET)
  // v3 W3: the same key also writes, only through the host's executor.
  const write = (status || []).find(each => each.key === WRITE_SECRET) || null
  if (JSON.stringify(write) !== JSON.stringify(S.write)) { S.write = write; void A.actions(write) }
  if (!entry || !entry.set) return 'nosecret'
  if (!entry.allowed) return 'denied'
  return null
}
// The one place that drops the board: another board or account, the token refused (auth), the board gone (missing),
// the secret or a permission lost. What agents read is cleared with it (new epoch).
function lost(phase) {
  S.phase = phase; S.board = null; S.sampledAt = 0; S.open.clear(); S.picker = null; S.handoffs.clear(); S.targets = null; S.copies.clear(); S.noteTargets = null
  if (phase === 'auth' || phase === 'missing') S.stopped = true
  void A.reset(info())
  schedule(); render()
}

async function load(reason) {
  if (S.inFlight) { if (reason !== 'timer') S.again = true; return }
  if (reason === 'timer' && !S.visible) { S.pending = true; return }
  S.inFlight = true; S.pending = false
  const epoch = A.epoch
  try {
    const blocked = await ready()
    if (epoch !== A.epoch) return
    if (blocked) { if (blocked !== S.phase || S.board) lost(blocked); else S.phase = blocked; return }
    if (!S.boardId) { S.phase = 'noboard'; return }
    if (!S.board) S.phase = 'loading'
    render()
    if (S.me === null) {
      S.me = ''
      void get(M.ME_PATH).then(result => {
        const answer = M.classify(result)
        S.me = answer.kind === 'ok' && answer.json && typeof answer.json.id === 'string' && /^[a-zA-Z0-9]{1,64}$/.test(answer.json.id) ? answer.json.id : ''
        // v3 W5: the token's member id also goes to storage ('me'): the host checks a comment's author against it before
        // editing or deleting one (the scope of commentEdit/commentDelete).
        if (S.me) void Promise.resolve().then(() => window.staticcore.storage.set(ME_KEY, { id: S.me })).catch(() => {})
        if (S.me && epoch === A.epoch) { void A.setMe(S.me); render() }
      }, () => { S.me = null })
    }
    let result
    try { result = await get(M.boardPath(S.boardId)) } catch (error) {
      if (epoch !== A.epoch) return
      if (code(error) === 'component_permission_denied') return lost('denied')
      return fail('error', 'Sem conexão com o Trello.', null)
    }
    // Asked for another board (or account) meanwhile: this answer is not the current one.
    if (epoch !== A.epoch) return
    const answer = M.classify(result)
    if (answer.kind === 'ok') {
      const board = M.parseBoard(answer.json)
      if (!board) return fail('error', 'O Trello respondeu algo que não é um quadro.', null)
      S.board = board; S.sampledAt = Date.now(); S.stale = ''; S.failures = 0; S.nextAt = 0; S.rate = false
      // v2 V5: a task no longer open (closed, archived, gone) drops its "enviada a" badge.
      for (const id of [...S.handoffs.keys()]) if (!board.cards.some(card => card.id === id)) S.handoffs.delete(id)
      S.phase = board.cards.length ? 'ok' : 'empty'
      // Sets what agents should read now; the reconciler publishes it on its own (the fetch does not wait for it).
      void A.sampled(board, epoch, info(), S.me || null)
    } else if (answer.kind === 'auth') lost('auth')
    else if (answer.kind === 'missing') lost('missing')
    else if (answer.kind === 'truncated') fail('error', 'A resposta do Trello passou do limite (1 MiB) e veio cortada.', null)
    else if (answer.kind === 'rate') fail('rate', 'Limite da API do Trello.', result.headers && result.headers['retry-after'])
    else if (answer.kind === 'server') fail('error', 'O Trello está com erro (' + result.status + ').', result.headers && result.headers['retry-after'])
    else fail('error', 'Resposta inesperada do Trello (' + result.status + ').', null)
  } finally {
    S.inFlight = false
    if (S.again) { S.again = false; void load('again') }
    else { schedule(); render(); void A.status(info()) }
  }
}
// Keeps the last good sample (marked stale) and waits by backoff; without a sample the state itself is shown.
function fail(phase, text, retryAfter) {
  S.failures++
  S.nextAt = Date.now() + M.backoff(S.failures, retryAfter, Date.now())
  S.stale = text; S.rate = phase === 'rate'
  S.phase = S.board ? (S.board.cards.length ? 'ok' : 'empty') : phase
}
function schedule() {
  clearTimeout(timer)
  if (S.stopped || !S.boardId || ['nosecret', 'denied', 'noboard'].includes(S.phase)) {
    // Waiting for the user: look at the secret again now and then (no Trello call), so filling it starts the board.
    if (['nosecret', 'denied', 'bridge'].includes(S.phase)) timer = setTimeout(() => void load('check'), 3000)
    return
  }
  const wait = S.nextAt ? Math.max(1000, S.nextAt - Date.now()) : M.jitter(PERIOD, Math.random())
  timer = setTimeout(() => void load('timer'), wait)
}
const cooling = () => S.inFlight || Date.now() < S.cooldownUntil
const refreshDisabled = () => cooling() || ['bridge', 'nosecret'].includes(S.phase)
// Starts the cooldown and enables Atualizar again when it ends (nothing else would redraw the button then).
function cool() {
  S.cooldownUntil = Date.now() + COOLDOWN
  setTimeout(() => { $('refresh').disabled = refreshDisabled() }, COOLDOWN + 50)
}
async function refresh() {
  if (cooling()) return false
  cool(); S.stopped = false; S.nextAt = 0; S.failures = 0
  await load('user')
  return !!S.board && !S.stale
}

// Quadro: the user's open boards, listed on demand; the choice is saved (id only) in storage.
async function openPicker() {
  S.picker = { boards: null, problem: '' }; render()
  const blocked = await ready()
  if (blocked) return lost(blocked)
  try {
    const answer = M.classify(await get(M.BOARDS_PATH))
    if (!S.picker) return
    if (answer.kind === 'auth') return lost('auth')
    const boards = answer.kind === 'ok' ? M.parseBoards(answer.json) : null
    S.picker = boards ? { boards, problem: '' } : { boards: [], problem: answer.kind === 'rate' ? 'Limite da API; tente daqui a pouco.' : 'Não deu para listar os quadros.' }
  } catch (error) {
    if (code(error) === 'component_permission_denied') return lost('denied')
    if (S.picker) S.picker = { boards: [], problem: 'Sem conexão com o Trello.' }
  }
  render()
}
async function pick(board) {
  S.boardId = board.id; S.stopped = false; S.failures = 0; S.nextAt = 0; S.stale = ''
  // Another board: its lists and labels differ (cleared); the view (Minha fila) and the text stay as the user left them.
  S.filters = { ...S.filters, list: '', label: '' }
  lost('loading')
  try { await window.staticcore.storage.set(BOARD_KEY, { id: board.id }); S.note = '' } catch { S.note = 'Sem a permissão de armazenamento, o quadro escolhido não fica salvo.' }
  // A fetch still in flight belongs to the old epoch: it is dropped and this choice loads when it ends.
  void load('pick')
}
async function pin(id) {
  const failed = await A.pin(id)
  S.note = failed === 'trello_pin_limit' ? 'Até ' + M.BUDGET.pins + ' tarefas fixadas.' : failed && failed !== 'trello_stale' ? 'Não deu para expor o detalhe (' + failed + ').' : ''
  render()
}

const MESSAGES = {
  bridge: 'Aguardando a ponte…',
  nosecret: 'Falta a chave do Trello. Abra Configurações e chaves no card (aba Chaves) e preencha a API key e o token.',
  denied: 'O componente ainda não pode usar a chave do Trello. Permita "Chave: Trello" e o acesso a api.trello.com em Permissões.',
  noboard: 'Nenhum quadro escolhido.',
  auth: 'O Trello recusou o token (401/403): ele pode ter expirado ou não ter acesso. Defina outro em Chaves e atualize.',
  missing: 'Quadro não encontrado ou sem acesso para este token. Escolha outro quadro.',
  empty: 'Quadro sem cartões abertos.'
}

function render() {
  const now = Date.now(), board = S.board
  $('title').textContent = board ? board.name : 'Trello'
  $('status').textContent = statusText(now)
  $('pick').hidden = ['bridge', 'nosecret', 'denied'].includes(S.phase)
  $('refresh').disabled = refreshDisabled()
  renderFilters()
  const body = $('body')
  // v3 W5: a render (a receipt, a re-read) rebuilds the body; the field being edited keeps its focus and caret. It is
  // found again by its card and its label (drafts keep its text).
  const held = heldFocus(body)
  body.replaceChildren()
  body.dataset.phase = S.phase
  if (S.picker) body.append(pickerView())
  else if (S.phase === 'loading' || S.phase === 'bridge') body.append(skeleton())
  else if (board && (S.phase === 'ok' || S.phase === 'empty')) body.append(board.cards.length ? columns(board, now) : message(MESSAGES.empty))
  else if (S.phase === 'noboard') { const box = message(MESSAGES.noboard); const go = el('button', 'btn', 'Escolher quadro'); go.type = 'button'; go.addEventListener('click', () => void openPicker()); box.append(go); body.append(box) }
  else if (MESSAGES[S.phase]) body.append(message(MESSAGES[S.phase], S.phase === 'auth' || S.phase === 'missing' ? 'bad' : ''))
  else body.append(message(S.stale || 'Algo deu errado.', 'bad'))
  $('foot-left').textContent = S.sampledAt ? 'atualizado ' + M.ago(S.sampledAt, now) : ''
  const stale = $('stale')
  stale.hidden = !(S.stale && board)
  stale.textContent = S.stale && board ? 'desatualizado: ' + S.stale + (S.nextAt ? ' Nova tentativa às ' + M.clock(S.nextAt) + '.' : '') : ''
  $('note').textContent = S.note
  if (held) restoreFocus(body, held)
  if (S.focus && board && board.cards.some(card => card.id === S.focus)) { const head = body.querySelector('.tc[data-card="' + S.focus + '"] .tc-h'); S.focus = null; if (head) { head.focus(); head.scrollIntoView({ block: 'nearest' }) } }
  $('mode').textContent = canWrite() ? 'escrita' : 'somente leitura'
  undoView()
  $('exposed').textContent = exposedText()
}
function heldFocus(body) {
  const active = document.activeElement
  if (!active || !body.contains(active) || !/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || !active.getAttribute('aria-label')) return null
  const card = active.closest('[data-card]')
  const text = active.tagName !== 'SELECT' && typeof active.selectionStart === 'number'
  return { tag: active.tagName, label: active.getAttribute('aria-label'), card: card ? card.dataset.card : null, start: text ? active.selectionStart : null, end: text ? active.selectionEnd : null }
}
function restoreFocus(body, held) {
  const found = [...body.querySelectorAll(held.tag.toLowerCase())].find(node => node.getAttribute('aria-label') === held.label && ((node.closest('[data-card]') || {}).dataset || {}).card === (held.card ?? undefined))
  if (!found || found.disabled) return
  found.focus({ preventScroll: true })
  if (held.start !== null) try { const end = found.value.length; found.setSelectionRange(Math.min(held.start, end), Math.min(held.end, end)) } catch { /* a type without a caret */ }
}
// Only what the bridge confirmed; the host gives the count of terminal and agent cards linked to this card, never who.
function exposedText() {
  return S.board ? M.exposedFooter(A.exposedCount(), S.readers) : ''
}
function setReaders(value) {
  const count = value && Number.isInteger(value.count) && value.count >= 0 ? value.count : null
  if (count === S.readers) return
  S.readers = count
  $('exposed').textContent = exposedText()
}
function statusText(now) {
  if (S.inFlight) return 'Atualizando…'
  if (S.stale && S.nextAt) return (S.rate ? 'Limite da API' : 'Falhou') + '; tenta às ' + M.clock(S.nextAt)
  if (S.phase === 'ok' || S.phase === 'empty') return S.board.cards.length + ' cartões'
  return { nosecret: 'Sem chave', denied: 'Sem permissão', noboard: 'Sem quadro', auth: 'Token inválido', missing: 'Sem acesso', loading: 'Carregando…', bridge: 'Aguardando…' }[S.phase] || (S.stale ? 'Falhou' : '')
}
function message(text, tone) { const box = el('div', 'msg' + (tone ? ' ' + tone : '')); box.append(el('p', '', text)); return box }
function skeleton() {
  const wrap = el('div', 'cols skeleton'); wrap.setAttribute('aria-label', 'Carregando o quadro'); wrap.setAttribute('aria-busy', 'true')
  for (let c = 0; c < 3; c++) { const col = el('section', 'col'); col.append(el('div', 'sk sk-h')); for (let i = 0; i < 3 - (c % 2); i++) col.append(el('div', 'sk sk-card')); wrap.append(col) }
  return wrap
}
function pickerView() {
  const box = el('div', 'picker'); box.append(el('h2', '', 'Escolher quadro'))
  if (!S.picker.boards) box.append(el('p', 'mu', 'Lendo os seus quadros…'))
  else if (S.picker.problem) box.append(el('p', 'bad', S.picker.problem))
  else if (!S.picker.boards.length) box.append(el('p', 'mu', 'Nenhum quadro aberto nesta conta.'))
  const list = el('ul', 'boards')
  for (const board of S.picker.boards || []) {
    const item = el('li'), button = el('button', 'board' + (board.id === S.boardId ? ' on' : ''), board.name); button.type = 'button'
    button.addEventListener('click', () => void pick(board)); item.append(button); list.append(item)
  }
  const cancel = el('button', 'btn', 'Cancelar'); cancel.type = 'button'; cancel.addEventListener('click', () => { S.picker = null; render() })
  box.append(list, cancel)
  return box
}
function renderFilters() {
  const board = S.board, bar = $('filters')
  bar.hidden = !board
  if (!board) return
  const fill = (select, items, all) => {
    const value = select.value
    select.replaceChildren(new Option(all, ''), ...items.map(item => new Option(item.name || item.color, item.id)))
    select.value = items.some(item => item.id === value) ? value : ''
  }
  fill($('f-list'), board.lists, 'Todas as listas')
  fill($('f-label'), board.labels.filter(label => label.name || label.color !== 'none'), 'Todas as etiquetas')
  $('f-list').value = S.filters.list; $('f-label').value = S.filters.label
  $('f-mine').disabled = !S.me
  $('f-queue').disabled = !S.me
  for (const id of ['f-list', 'f-label', 'f-mine', 'f-overdue']) $(id).disabled = id === 'f-mine' ? !S.me || S.filters.queue : S.filters.queue
}
// T5 Minha fila: one column with the user's open tasks by due date (the same order agents read in queue).
function queueView(board, now) {
  const cards = A.queueOf().filter(card => M.matchText(card, S.filters.text))
  if (!S.me) return message('Lendo quem é você no Trello…')
  const wrap = el('div', 'cols queue'), col = el('section', 'col wide'); col.setAttribute('aria-label', 'Minha fila')
  const head = el('h2', 'col-h'); head.append(el('span', 'col-n', 'Minha fila'), el('span', 'mu', String(cards.length)))
  col.append(head)
  const lists = new Map(board.lists.map(list => [list.id, list.name]))
  for (const card of cards) { const view = cardView(card, now); view.prepend(el('div', 'from mu', lists.get(card.listId) || '')); col.append(view) }
  if (!cards.length) col.append(el('p', 'mu', 'Nenhuma tarefa sua aberta neste quadro.'))
  wrap.append(col)
  return wrap
}
function columns(board, now) {
  if (S.filters.queue) return queueView(board, now)
  const shown = M.filterCards(board.cards, S.filters, S.me, now)
  const wrap = el('div', 'cols')
  for (const list of board.lists) {
    if (S.filters.list && list.id !== S.filters.list) continue
    const cards = shown.filter(card => card.listId === list.id)
    const col = el('section', 'col'); col.setAttribute('aria-label', list.name)
    const head = el('h2', 'col-h'); head.append(el('span', 'col-n', list.name), el('span', 'mu', String(cards.length)))
    col.append(head)
    for (const card of cards) col.append(cardView(card, now))
    dropZone(col, list, cards)
    col.append(addView(list))
    wrap.append(col)
  }
  if (!shown.length) return message('Nenhum cartão com estes filtros.')
  return wrap
}
function cardView(card, now) {
  const open = S.open.has(card.id)
  const item = el('article', 'tc' + (open ? ' open' : '')); item.dataset.card = card.id
  const head = el('button', 'tc-h'); head.type = 'button'; head.setAttribute('aria-expanded', String(open))
  head.addEventListener('click', () => { if (S.open.has(card.id)) S.open.delete(card.id); else S.open.add(card.id); render() })
  if (card.labels.length) { const labels = el('div', 'lbs'); for (const label of card.labels) { const chip = el('span', 'lb c-' + label.color, label.name); chip.title = label.name || label.color; labels.append(chip) } head.append(labels) }
  head.append(el('span', 'tc-t', card.name))
  const meta = el('div', 'meta')
  const due = M.dueState(card, now)
  if (card.due) meta.append(el('span', 'due' + (due ? ' ' + due : '') + (card.dueComplete ? ' done' : ''), (card.dueComplete ? '✓ ' : '◷ ') + M.dueLabel(card)))
  if (card.check.total) meta.append(el('span', 'ck' + (card.check.done === card.check.total ? ' done' : ''), '☑ ' + card.check.done + '/' + card.check.total))
  if (card.comments) meta.append(el('span', 'mu', '✎ ' + card.comments))
  if (card.attachments) meta.append(el('span', 'mu', '⎘ ' + card.attachments))
  if (card.desc) meta.append(el('span', 'mu', '≡'))
  const people = el('span', 'who'); for (const member of card.members) { const avatar = el('span', 'av', member.initials); avatar.title = member.name; people.append(avatar) }
  meta.append(people)
  head.append(meta)
  if (canWrite()) {
    item.draggable = true
    item.addEventListener('dragstart', event => { S.dragging = card.id; event.dataTransfer.setData('text/plain', card.id); event.dataTransfer.effectAllowed = 'move'; item.classList.add('drag') })
    item.addEventListener('dragend', () => { S.dragging = null; item.classList.remove('drag') })
  }
  item.append(head)
  if (open) {
    const more = el('div', 'tc-x')
    more.append(card.desc ? el('pre', 'desc', card.desc) : el('p', 'mu', 'Sem descrição.'))
    const actions = el('div', 'acts')
    const pinned = A.pins.has(card.id), detailed = A.isExposed('task.' + card.id)
    const button = el('button', 'btn' + (pinned ? ' on' : ''), pinned ? '📌 Exposto (tirar)' : 'Expor detalhe'); button.type = 'button'
    button.setAttribute('aria-pressed', String(pinned)); button.title = 'Fixa o detalhe desta tarefa para os agentes ligados ao card (task.' + card.id + ')'
    button.addEventListener('click', () => void pin(card.id))
    actions.append(button)
    if (detailed && !pinned) actions.append(el('span', 'mu', 'detalhe exposto a pedido de um agente'))
    if (card.url) {
      const link = el('button', 'btn', 'Abrir no Trello'); link.type = 'button'
      const where = el('code', 'url', card.url); where.hidden = true
      // staticcore.open (requests.open, grant "Abrir links: https://trello.com"), inside this click; without the grant
      // the link is shown to copy.
      link.addEventListener('click', () => {
        link.dataset.state = 'opening'
        window.staticcore.open(card.url).then(() => { link.dataset.state = 'opened' }, error => { link.dataset.state = code(error) || 'failed'; where.hidden = false })
      })
      actions.append(link)
      more.append(actions, where)
    } else more.append(actions)
    more.append(handoffView(card), copyView(card), writeView(card))
    item.append(more)
  }
  return item
}

// v2 V4: writing goes only through staticcore.actions.propose (the host shows its band, the user approves once, the
// host sends with the write token); never http.request. Without the write token the controls are off and say why.
const canWrite = () => !!(S.write && S.write.set && S.write.allowed)
function writeOff() {
  if (!S.write || !S.write.set) return 'Para escrever, defina a chave Trello (API key e token de leitura e escrita) em Configurações e chaves.'
  if (!S.write.allowed) return 'A chave Trello está definida, mas falta permitir “Chave: Trello” em Permissões.'
  return ''
}
async function propose(card, key, params, what, extra) {
  let receipt
  try { receipt = await window.staticcore.actions.propose(key, params) } catch (error) {
    S.mine.set('local:' + card.id, { cardId: card.id, what, failed: code(error) === 'component_permission_denied' ? 'sem permissão: permita “Ação” em Permissões' : code(error) || 'falhou' })
    render(); return
  }
  S.mine.delete('local:' + card.id)
  S.mine.set(receipt.requestId, { cardId: card.id, what, key, name: card.name, ...extra })
  if (settle(receipt)) void load('action')
  render()
}
// A receipt seen for the first time as confirmed (approved in the band, or sent directly under a grant, by this card
// or by an agent) re-reads the board; the user's own archive offers its undo; a create that answered the new card's id
// opens and focuses it once the board shows it.
function settle(receipt) {
  const before = S.receipts.get(receipt.requestId)
  S.receipts.set(receipt.requestId, receipt)
  if (receipt.state !== 'confirmed' || before && before.state === 'confirmed') return false
  const mine = S.mine.get(receipt.requestId)
  if (mine && mine.key === 'archive') { S.undo = { cardId: mine.cardId, name: mine.name, until: Date.now() + UNDO_MS }; setTimeout(() => { if (S.undo && Date.now() >= S.undo.until) { S.undo = null; render() } }, UNDO_MS + 50) }
  const created = mine && mine.key === 'create' && receipt.body && typeof receipt.body.id === 'string' && /^[a-zA-Z0-9]{1,64}$/.test(receipt.body.id) ? receipt.body.id : null
  if (created) { S.open.add(created); S.focus = created }
  if (mine && DETAIL_KEYS.has(mine.key) && S.checklists.has(mine.cardId)) { const card = S.board && S.board.cards.find(c => c.id === mine.cardId); if (card) void loadChecklist(card, true) }
  return true
}
function receipts(list) {
  if (!Array.isArray(list)) return
  let confirmed = false
  for (const receipt of list) if (receipt && typeof receipt.requestId === 'string' && settle(receipt)) confirmed = true
  if (confirmed) void load('action')
  render()
}
// The card's detail read on demand: checklists (with their ids) and the last comments (id, author). quiet: a re-read
// after a confirmed action keeps showing the old detail until the new one arrives.
async function loadChecklist(card, quiet) {
  if (!quiet || !S.checklists.get(card.id) || !S.checklists.get(card.id).lists) { S.checklists.set(card.id, { loading: true }); render() }
  let result
  try { result = await get(M.cardPath(card.id)) } catch (error) { S.checklists.set(card.id, { error: code(error) || 'falhou' }); render(); return }
  const answer = M.classify(result)
  if (answer.kind !== 'ok') { S.checklists.set(card.id, { error: 'não foi possível ler (' + answer.kind + ')' }); render(); return }
  const valid = value => typeof value === 'string' && /^[a-zA-Z0-9]{1,64}$/.test(value)
  const lists = (Array.isArray(answer.json && answer.json.checklists) ? answer.json.checklists : []).slice(0, 10).filter(list => list && valid(list.id)).map(list => ({
    id: list.id, name: String(list.name || '').slice(0, 120),
    items: (Array.isArray(list.checkItems) ? list.checkItems : []).slice(0, 50).filter(item => item && valid(item.id)).map(item => ({ id: item.id, name: String(item.name || '').slice(0, 200), done: item.state === 'complete' }))
  }))
  const comments = (Array.isArray(answer.json && answer.json.actions) ? answer.json.actions : []).slice(0, 5).filter(action => action && valid(action.id)).map(action => ({
    id: action.id, byId: valid(action.idMemberCreator) ? action.idMemberCreator : '',
    by: String(action.memberCreator && action.memberCreator.fullName || '').slice(0, 80), at: String(action.date || '').slice(0, 40),
    text: String(action.data && action.data.text || '').slice(0, 4000)
  }))
  S.checklists.set(card.id, { lists, comments }); render()
}
// v2 V5: Entregar a… lists the agents linked to this card (the host's targets: label and idle/busy, opaque ids),
// pins the task (its detail is exposed) and asks the host to send the fixed text; the host's band approves it.
async function openTargets(card) {
  S.targets = { cardId: card.id, list: null, problem: '' }; render()
  try { S.targets.list = await window.staticcore.agents.targets() } catch (error) {
    S.targets.problem = code(error) === 'component_permission_denied' ? 'Permita “Entregar a agentes” em Permissões.' : 'Não deu para listar os agentes (' + (code(error) || 'falhou') + ').'
  }
  if (S.targets && S.targets.list && !S.targets.list.length) S.targets.problem = 'Nenhum agente ligado a este card. Ligue um terminal com agente ou um card de agente a este card no canvas.'
  render()
}
async function handOff(card, target) {
  S.targets = null
  const epoch = A.epoch
  const pinned = A.pins.has(card.id) ? null : await A.pin(card.id)
  const blocked = M.handoffBlock(pinned, epoch, A.epoch, S.board, card.id, A.isExposed('task.' + card.id))
  if (blocked) { S.note = 'Entregar a ' + target.label + ': ' + blocked; render(); return }
  let receipt
  try { receipt = await window.staticcore.agents.dispatch(target.id, M.handoffText(card)) } catch (error) {
    S.note = 'Entregar a ' + target.label + ': ' + (code(error) || 'falhou'); render(); return
  }
  S.handoffs.set(card.id, { label: target.label, requestId: receipt.requestId })
  S.receipts.set(receipt.requestId, receipt)
  render()
}
function handoffView(card) {
  const box = el('div', 'ho')
  const sent = S.handoffs.get(card.id)
  if (sent) {
    const receipt = S.receipts.get(sent.requestId)
    const text = M.handoffBadge(receipt, sent.label)
    const badge = el('span', 'ho-badge' + (receipt && receipt.state === 'confirmed' ? ' on' : ''), text); badge.dataset.state = receipt ? receipt.state : 'pending'; badge.dataset.request = sent.requestId
    box.append(badge)
  }
  const open = S.targets && S.targets.cardId === card.id
  const button = el('button', 'btn', 'Entregar a…'); button.type = 'button'; button.setAttribute('aria-expanded', String(!!open))
  button.addEventListener('click', () => { if (open) { S.targets = null; render() } else void openTargets(card) })
  box.append(button)
  if (open) {
    const menu = el('div', 'ho-menu'); menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'Entregar a')
    if (S.targets.problem) menu.append(el('p', 'mu', S.targets.problem))
    else if (!S.targets.list) menu.append(el('p', 'mu', 'Lendo agentes ligados…'))
    else for (const target of S.targets.list) {
      const item = el('button', 'btn', target.label + (target.state === 'busy' ? ' (ocupado)' : target.state === 'idle' ? ' (ocioso)' : '')); item.type = 'button'; item.setAttribute('role', 'menuitem')
      item.addEventListener('click', () => void handOff(card, target))
      menu.append(item)
    }
    box.append(menu)
  }
  return box
}
// v2 V6: Copiar para nota… lists the notes linked to this card and proposes appending the task as Markdown text to
// the end of one; the host's band shows the note and the exact text, and appends only on approval.
async function openNotes(card) {
  S.noteTargets = { cardId: card.id, list: null, problem: '' }; render()
  try { S.noteTargets.list = await window.staticcore.notes.targets() } catch (error) {
    S.noteTargets.problem = code(error) === 'component_permission_denied' ? 'Permita “Anexar a notas” em Permissões.' : 'Não deu para listar as notas (' + (code(error) || 'falhou') + ').'
  }
  if (S.noteTargets && S.noteTargets.list && !S.noteTargets.list.length) S.noteTargets.problem = 'Nenhuma nota ligada a este card. Ligue uma nota ao card no canvas.'
  render()
}
async function copyTo(card, target) {
  S.noteTargets = null
  let receipt
  try { receipt = await window.staticcore.notes.append(target.id, M.noteMarkdown(card, S.board)) } catch (error) {
    S.note = 'Copiar para ' + target.label + ': ' + (code(error) || 'falhou'); render(); return
  }
  S.copies.set(card.id, { label: target.label, requestId: receipt.requestId })
  S.receipts.set(receipt.requestId, receipt)
  render()
}
function copyView(card) {
  const box = el('div', 'ho')
  const copied = S.copies.get(card.id)
  if (copied) {
    const receipt = S.receipts.get(copied.requestId)
    const text = !receipt || receipt.state === 'pending' ? 'aguardando sua aprovação para copiar para ' + copied.label
      : receipt.state === 'confirmed' ? 'copiada para ' + copied.label : 'não copiada para ' + copied.label + ' (' + M.receiptText(receipt) + ')'
    const badge = el('span', 'ho-badge cp-badge' + (receipt && receipt.state === 'confirmed' ? ' on' : ''), text); badge.dataset.state = receipt ? receipt.state : 'pending'
    box.append(badge)
  }
  const open = S.noteTargets && S.noteTargets.cardId === card.id
  const button = el('button', 'btn', 'Copiar para nota…'); button.type = 'button'; button.setAttribute('aria-expanded', String(!!open))
  button.addEventListener('click', () => { if (open) { S.noteTargets = null; render() } else void openNotes(card) })
  box.append(button)
  if (open) {
    const menu = el('div', 'ho-menu'); menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'Copiar para nota')
    if (S.noteTargets.problem) menu.append(el('p', 'mu', S.noteTargets.problem))
    else if (!S.noteTargets.list) menu.append(el('p', 'mu', 'Lendo notas ligadas…'))
    else for (const target of S.noteTargets.list) {
      const item = el('button', 'btn', target.label); item.type = 'button'; item.setAttribute('role', 'menuitem')
      item.addEventListener('click', () => void copyTo(card, target))
      menu.append(item)
    }
    box.append(menu)
  }
  return box
}
function writeView(card) {
  const box = el('div', 'wr'); box.setAttribute('aria-label', 'Escrever no Trello')
  const off = writeOff(), disabled = !canWrite()
  if (off) box.append(el('p', 'mu write-off', off))
  // Mover: lista e posição (o caminho por teclado do arrastar).
  const move = el('div', 'wr-row')
  const select = el('select'); select.setAttribute('aria-label', 'Lista de destino'); select.disabled = disabled
  for (const list of S.board.lists) { const option = el('option', '', list.name + (list.id === card.listId ? ' (atual)' : '')); option.value = list.id; option.selected = list.id === card.listId; select.append(option) }
  const where = el('select'); where.setAttribute('aria-label', 'Posição'); where.disabled = disabled
  for (const [value, label] of [['top', 'no topo'], ['bottom', 'no fim']]) { const option = el('option', '', label); option.value = value; where.append(option) }
  const moveButton = el('button', 'btn', 'Mover'); moveButton.type = 'button'; moveButton.disabled = disabled
  moveButton.addEventListener('click', () => { const target = S.board.lists.find(list => list.id === select.value); if (target) void propose(card, 'move', { id: card.id, idList: target.id, pos: where.value }, 'mover para ' + target.name + ' (' + where.selectedOptions[0].textContent + ')') })
  move.append(select, where, moveButton)
  // Comentar
  const comment = el('div', 'wr-row')
  const text = el('textarea'); text.setAttribute('aria-label', 'Comentário'); text.maxLength = 4000; text.rows = 2; text.disabled = disabled
  text.value = S.drafts.get(card.id) || ''
  text.addEventListener('input', () => S.drafts.set(card.id, text.value))
  const send = el('button', 'btn', 'Comentar'); send.type = 'button'; send.disabled = disabled
  send.addEventListener('click', () => { const value = text.value.trim(); if (!value) return; S.drafts.delete(card.id); void propose(card, 'comment', { id: card.id, text: value }, 'comentar') })
  comment.append(text, send)
  box.append(editView(card, disabled), move, comment, detailView(card, disabled), dangerView(card, disabled))
  // This card's receipts (the user's own proposals; newest first).
  const mine = [...S.mine].filter(([, value]) => value.cardId === card.id).reverse().slice(0, 4)
  if (mine.length) {
    const list = el('ul', 'wr-rc'); list.setAttribute('aria-label', 'Recibos')
    for (const [requestId, value] of mine) {
      const receipt = S.receipts.get(requestId)
      const line = el('li', 'rc-' + (receipt ? receipt.state : 'failed'), value.what + ': ' + (value.failed || M.receiptText(receipt)))
      if (receipt) line.dataset.state = receipt.state
      list.append(line)
    }
    box.append(list)
  }
  return box
}

// v3 W4: editing a card. Each field is a draft until its button sends one declared action; the board shows the
// Trello value again after the confirmed write re-reads it. Until W2 every write still waits for the host's band.
const draft = (card, field, fallback) => { const edits = S.edits.get(card.id); return edits && field in edits ? edits[field] : fallback }
const setDraft = (card, field, value) => { const edits = S.edits.get(card.id) || {}; edits[field] = value; S.edits.set(card.id, edits) }
const dropDraft = (card, field) => { const edits = S.edits.get(card.id); if (edits) delete edits[field] }
function editView(card, disabled) {
  const box = el('div', 'ed')
  // Título (Enter salva, Esc desfaz o rascunho).
  const title = el('div', 'wr-row')
  const name = el('input'); name.type = 'text'; name.maxLength = 500; name.setAttribute('aria-label', 'Título'); name.disabled = disabled
  name.value = draft(card, 'name', card.name)
  name.addEventListener('input', () => setDraft(card, 'name', name.value))
  const saveName = () => { const value = name.value.trim(); if (!value || value === card.name) return; dropDraft(card, 'name'); void propose(card, 'rename', { id: card.id, name: value }, 'renomear') }
  name.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); saveName() } else if (event.key === 'Escape') { event.stopPropagation(); dropDraft(card, 'name'); render() } })
  const rename = el('button', 'btn', 'Renomear'); rename.type = 'button'; rename.disabled = disabled; rename.addEventListener('click', saveName)
  title.append(name, rename)
  // Descrição (pode esvaziar).
  const desc = el('div', 'wr-row')
  const text = el('textarea'); text.rows = 3; text.maxLength = 4000; text.setAttribute('aria-label', 'Descrição'); text.disabled = disabled
  text.value = draft(card, 'desc', card.desc)
  text.addEventListener('input', () => setDraft(card, 'desc', text.value))
  const saveDesc = el('button', 'btn', 'Salvar descrição'); saveDesc.type = 'button'; saveDesc.disabled = disabled
  saveDesc.addEventListener('click', () => { if (text.value === card.desc) return; dropDraft(card, 'desc'); void propose(card, 'desc', { id: card.id, desc: text.value }, text.value ? 'editar descrição' : 'apagar descrição') })
  desc.append(text, saveDesc)
  // Prazo e concluído.
  const due = el('div', 'wr-row')
  const when = el('input'); when.type = 'datetime-local'; when.setAttribute('aria-label', 'Prazo'); when.disabled = disabled
  when.value = draft(card, 'due', M.localInput(card.due))
  when.addEventListener('input', () => setDraft(card, 'due', when.value))
  const saveDue = el('button', 'btn', 'Definir prazo'); saveDue.type = 'button'; saveDue.disabled = disabled
  saveDue.addEventListener('click', () => { const at = new Date(when.value); if (!when.value || Number.isNaN(at.getTime())) return; dropDraft(card, 'due'); void propose(card, 'due', { id: card.id, due: at.toISOString() }, 'prazo ' + M.clock(at.getTime())) })
  due.append(when, saveDue)
  if (card.due) {
    const clear = el('button', 'btn', 'Sem prazo'); clear.type = 'button'; clear.disabled = disabled
    clear.addEventListener('click', () => { dropDraft(card, 'due'); void propose(card, 'due', { id: card.id, due: '' }, 'remover prazo') })
    const done = el('label', 'wr-ck'); const check = el('input'); check.type = 'checkbox'; check.checked = card.dueComplete; check.disabled = disabled
    check.addEventListener('change', () => void propose(card, 'dueComplete', { id: card.id, dueComplete: check.checked }, check.checked ? 'prazo concluído' : 'prazo em aberto'))
    done.append(check, document.createTextNode(' concluído'))
    due.append(clear, done)
  }
  box.append(title, desc, due,
    toggles(card, disabled, 'Etiquetas', S.board.labels.filter(label => label.name || label.color !== 'none'), card.labels, 'label', label => label.name || label.color),
    toggles(card, disabled, 'Membros', S.board.members, card.members, 'member', member => member.name))
  return box
}
// Etiquetas e membros: one pressed button per item of the board; pressing sends add or remove for that one id.
function toggles(card, disabled, title, items, current, kind, labelOf) {
  const row = el('div', 'tg'); row.setAttribute('role', 'group'); row.setAttribute('aria-label', title)
  row.append(el('span', 'mu', title + ':'))
  if (!items.length) row.append(el('span', 'mu', 'nenhum no quadro'))
  const on = new Set(current.map(item => item.id))
  for (const item of items) {
    const pressed = on.has(item.id)
    const button = el('button', 'btn tg-b' + (pressed ? ' on' : ''), labelOf(item)); button.type = 'button'
    if (kind === 'label') button.prepend(el('span', 'lb-dot c-' + item.color))
    button.setAttribute('aria-pressed', String(pressed))
    button.disabled = disabled
    button.addEventListener('click', () => {
      if (pressed) void propose(card, kind + 'Remove', { id: card.id, [kind === 'label' ? 'idLabel' : 'idMember']: item.id }, 'tirar ' + labelOf(item))
      else void propose(card, kind + 'Add', { id: card.id, [kind === 'label' ? 'labelId' : 'memberId']: item.id }, 'pôr ' + labelOf(item))
    })
    row.append(button)
  }
  return row
}
// Arquivar (desfaz pelo rodapé) e excluir (segundo clique em até 4 s; ação destrutiva).
// v3 W5: a permanent deletion asks one more click ("Confirmar exclusão", 4 s), keyed by what it deletes.
function confirmButton(key, label, title, disabled, run) {
  const asking = !!S.confirmDelete && S.confirmDelete.key === key && Date.now() < S.confirmDelete.until
  const button = el('button', 'btn bad-b' + (asking ? ' on' : ''), asking ? 'Confirmar exclusão' : label); button.type = 'button'; button.disabled = disabled
  button.title = title
  button.addEventListener('click', () => {
    if (!asking) {
      S.confirmDelete = { key, until: Date.now() + CONFIRM_MS }
      setTimeout(() => { if (S.confirmDelete && S.confirmDelete.key === key && Date.now() >= S.confirmDelete.until) { S.confirmDelete = null; render() } }, CONFIRM_MS + 50)
      render(); return
    }
    S.confirmDelete = null
    run()
  })
  return button
}
// A text field with a draft that survives re-renders; Enter (or the button) saves, Esc drops the draft.
function textEdit(card, field, value, label, button, disabled, save) {
  const row = el('div', 'wr-row')
  const input = el('input'); input.type = 'text'; input.maxLength = 500; input.setAttribute('aria-label', label); input.disabled = disabled
  input.value = draft(card, field, value)
  input.addEventListener('input', () => setDraft(card, field, input.value))
  const run = () => { const next = input.value.trim(); if (!next || next === value) return; dropDraft(card, field); save(next) }
  input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); run() } else if (event.key === 'Escape') { event.stopPropagation(); dropDraft(card, field); render() } })
  const go = el('button', 'btn', button); go.type = 'button'; go.disabled = disabled; go.addEventListener('click', run)
  row.append(input, go)
  return row
}
// Comments and checklists, read on demand: the user's own comments can be edited and deleted; checklists and their items
// created, renamed, marked and deleted. Each change is one proposal; a confirmed one re-reads the detail.
function detailView(card, disabled) {
  const box = el('div', 'wr-check')
  const state = S.checklists.get(card.id)
  if (!state) { const read = el('button', 'btn', 'Ver checklists e comentários'); read.type = 'button'; read.addEventListener('click', () => void loadChecklist(card)); box.append(read); return box }
  if (state.loading) { box.append(el('p', 'mu', 'Lendo checklists e comentários…')); return box }
  if (state.error) { box.append(el('p', 'mu', 'Detalhe: ' + state.error)); return box }
  // Comments (last 5).
  box.append(el('p', 'wr-cl', 'Comentários'))
  if (!state.comments.length) box.append(el('p', 'mu', 'Sem comentários.'))
  for (const entry of state.comments) {
    const item = el('div', 'wr-cm')
    item.append(el('p', 'mu', (entry.by || 'alguém') + (entry.at ? ' · ' + M.clock(new Date(entry.at).getTime()) : '')))
    const own = !!S.me && entry.byId === S.me
    if (own && draft(card, 'cm:' + entry.id, null) !== null) {
      const text = el('textarea'); text.setAttribute('aria-label', 'Editar comentário'); text.maxLength = 4000; text.rows = 2; text.disabled = disabled
      text.value = draft(card, 'cm:' + entry.id, entry.text)
      text.addEventListener('input', () => setDraft(card, 'cm:' + entry.id, text.value))
      const save = el('button', 'btn', 'Salvar comentário'); save.type = 'button'; save.disabled = disabled
      save.addEventListener('click', () => { const value = text.value.trim(); if (!value) return; dropDraft(card, 'cm:' + entry.id); if (value !== entry.text) void propose(card, 'commentEdit', { id: card.id, idAction: entry.id, text: value }, 'editar comentário'); else render() })
      const cancel = el('button', 'btn', 'Cancelar'); cancel.type = 'button'; cancel.addEventListener('click', () => { dropDraft(card, 'cm:' + entry.id); render() })
      const row = el('div', 'wr-row'); row.append(text, save, cancel); item.append(row)
    } else item.append(el('p', 'wr-cm-t', entry.text))
    if (own && draft(card, 'cm:' + entry.id, null) === null) {
      const row = el('div', 'wr-row')
      const edit = el('button', 'btn', 'Editar'); edit.type = 'button'; edit.disabled = disabled; edit.setAttribute('aria-label', 'Editar comentário de ' + (entry.by || 'você'))
      edit.addEventListener('click', () => { setDraft(card, 'cm:' + entry.id, entry.text); render() })
      row.append(edit, confirmButton('cm:' + entry.id, 'Excluir…', 'Exclui o comentário no Trello sem volta', disabled, () => void propose(card, 'commentDelete', { id: card.id, idAction: entry.id }, 'excluir comentário')))
      item.append(row)
    }
    box.append(item)
  }
  // Checklists.
  box.append(el('p', 'wr-cl', 'Checklists'))
  if (!state.lists.length) box.append(el('p', 'mu', 'Sem checklists.'))
  for (const list of state.lists) {
    const group = el('div', 'wr-clist'); group.dataset.checklist = list.id
    const head = textEdit(card, 'cl:' + list.id, list.name, 'Nome da checklist', 'Renomear', disabled, name => void propose(card, 'checklistRename', { idChecklist: list.id, name }, 'renomear checklist ' + name))
    head.append(confirmButton('cl:' + list.id, 'Excluir…', 'Exclui a checklist e os itens dela sem volta', disabled, () => void propose(card, 'checklistDelete', { idChecklist: list.id }, 'excluir checklist ' + list.name)))
    group.append(head)
    for (const entry of list.items) {
      const row = el('div', 'wr-item' + (entry.done ? ' done' : ''))
      const toggle = el('button', 'btn', entry.done ? 'Desmarcar' : 'Marcar'); toggle.type = 'button'; toggle.disabled = disabled
      toggle.addEventListener('click', () => void propose(card, 'checkItem', { id: card.id, idCheckItem: entry.id, state: entry.done ? 'incomplete' : 'complete' }, (entry.done ? 'desmarcar ' : 'marcar ') + entry.name))
      const name = textEdit(card, 'it:' + entry.id, entry.name, 'Item ' + entry.name, 'Renomear', disabled, value => void propose(card, 'itemRename', { id: card.id, idCheckItem: entry.id, name: value }, 'renomear item ' + value))
      name.prepend(el('span', '', entry.done ? '☑' : '☐'))
      name.append(toggle, confirmButton('it:' + entry.id, 'Excluir…', 'Exclui o item sem volta', disabled, () => void propose(card, 'itemDelete', { idChecklist: list.id, idCheckItem: entry.id }, 'excluir item ' + entry.name)))
      row.append(name); group.append(row)
    }
    group.append(textEdit(card, 'new-it:' + list.id, '', 'Novo item em ' + (list.name || 'checklist'), 'Adicionar item', disabled, value => { dropDraft(card, 'new-it:' + list.id); void propose(card, 'itemCreate', { idChecklist: list.id, name: value, pos: 'bottom' }, 'novo item ' + value) }))
    box.append(group)
  }
  if (state.lists.length < 10) box.append(textEdit(card, 'new-cl', '', 'Nova checklist', 'Criar checklist', disabled, name => void propose(card, 'checklistCreate', { idCard: card.id, name }, 'criar checklist ' + name)))
  return box
}
function dangerView(card, disabled) {
  const row = el('div', 'wr-row dz')
  const archive = el('button', 'btn', 'Arquivar'); archive.type = 'button'; archive.disabled = disabled
  archive.addEventListener('click', () => void propose(card, 'archive', { id: card.id, closed: 'true' }, 'arquivar'))
  const asking = !!S.confirmDelete && S.confirmDelete.key === 'card:' + card.id && Date.now() < S.confirmDelete.until
  const remove = confirmButton('card:' + card.id, 'Excluir…', 'Exclui o cartão no Trello sem volta (arquivar pode ser desfeito)', disabled, () => void propose(card, 'delete', { id: card.id }, 'excluir definitivamente'))
  row.append(archive, remove)
  if (asking) row.append(el('span', 'bad', 'sem volta'))
  return row
}
function undoView() {
  const box = $('undo')
  const undo = S.undo && Date.now() < S.undo.until ? S.undo : null
  box.hidden = !undo
  box.replaceChildren()
  if (!undo) return
  box.append(el('span', '', 'arquivado: ' + undo.name.slice(0, 40) + ' '))
  const back = el('button', 'btn', 'Desfazer'); back.type = 'button'
  back.addEventListener('click', () => { S.undo = null; void propose({ id: undo.cardId, name: undo.name }, 'unarchive', { id: undo.cardId, closed: 'false' }, 'restaurar') })
  box.append(back)
}
// Criar no rodapé da lista: Enter cria no fim; Esc fecha. Os recibos da criação ficam abaixo, como os de um cartão.
function addView(list) {
  const box = el('div', 'add')
  const key = 'list:' + list.id
  if (S.adding && S.adding.listId === list.id) {
    const input = el('input'); input.type = 'text'; input.maxLength = 500; input.placeholder = 'Título do cartão'; input.setAttribute('aria-label', 'Título do novo cartão em ' + list.name)
    input.value = S.adding.text
    input.addEventListener('input', () => { if (S.adding) S.adding.text = input.value })
    const create = () => { const value = input.value.trim(); if (!value) return; S.adding = null; void propose({ id: key, name: value }, 'create', { idList: list.id, name: value, pos: 'bottom' }, 'criar “' + value.slice(0, 40) + '”') }
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); create() } else if (event.key === 'Escape') { event.stopPropagation(); S.adding = null; render() } })
    const ok = el('button', 'btn', 'Criar'); ok.type = 'button'; ok.addEventListener('click', create)
    const cancel = el('button', 'btn', 'Cancelar'); cancel.type = 'button'; cancel.addEventListener('click', () => { S.adding = null; render() })
    const row = el('div', 'wr-row'); row.append(input, ok, cancel); box.append(row)
    setTimeout(() => { if (input.isConnected && document.activeElement !== input) input.focus() }, 0)
  } else if (canWrite()) {
    const open = el('button', 'btn add-b', '+ Cartão'); open.type = 'button'
    open.addEventListener('click', () => { S.adding = { listId: list.id, text: '' }; render() })
    box.append(open)
  }
  const mine = [...S.mine].filter(([, value]) => value.cardId === key).reverse().slice(0, 3)
  if (mine.length) {
    const lines = el('ul', 'wr-rc')
    for (const [requestId, value] of mine) {
      const receipt = S.receipts.get(requestId)
      const line = el('li', 'rc-' + (receipt ? receipt.state : 'failed'), value.what + ': ' + (value.failed || M.receiptText(receipt)))
      if (receipt) line.dataset.state = receipt.state
      lines.append(line)
    }
    box.append(lines)
  }
  return box
}
// Arrastar: soltar sobre um cartão põe antes dele (posição no meio dos vizinhos); no vazio da lista, no fim.
function dropZone(col, list, cards) {
  if (!canWrite()) return
  col.addEventListener('dragover', event => { if (!S.dragging) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; col.classList.add('over') })
  col.addEventListener('dragleave', event => { if (!col.contains(event.relatedTarget)) col.classList.remove('over') })
  col.addEventListener('drop', event => {
    event.preventDefault(); col.classList.remove('over')
    const id = S.dragging; S.dragging = null
    const card = id && S.board.cards.find(each => each.id === id)
    if (!card) return
    const over = event.target.closest && event.target.closest('.tc')
    if (over && over.dataset.card === id) return
    const others = cards.filter(each => each.id !== id)
    const before = over ? others.findIndex(each => each.id === over.dataset.card) : -1
    const pos = M.dropPosition(others.map(each => each.pos), before)
    if (card.listId === list.id && pos === 'bottom' && others.length && others[others.length - 1].pos < card.pos) return
    void propose(card, 'move', { id: card.id, idList: list.id, pos }, 'mover para ' + list.name)
  })
}

function bind() {
  $('refresh').addEventListener('click', () => void refresh())
  $('pick').addEventListener('click', () => void openPicker())
  $('f-list').addEventListener('change', event => { S.filters.list = event.target.value; render() })
  $('f-label').addEventListener('change', event => { S.filters.label = event.target.value; render() })
  $('f-mine').addEventListener('change', event => { S.filters.mine = event.target.checked; render() })
  $('f-overdue').addEventListener('change', event => { S.filters.overdue = event.target.checked; render() })
  $('f-queue').addEventListener('change', event => { S.filters.queue = event.target.checked; render() })
  $('f-text').addEventListener('input', event => { S.filters.text = event.target.value; render(); $('f-text').focus() })
  // Visible = on screen inside the host (the observer sees the canvas clipping) and the window not hidden.
  let intersecting = true
  const update = () => {
    const visible = intersecting && document.visibilityState === 'visible'
    if (visible === S.visible) return
    S.visible = visible
    if (visible && (S.pending || (S.sampledAt && Date.now() - S.sampledAt > PERIOD))) void load('visible')
  }
  if ('IntersectionObserver' in window) new IntersectionObserver(entries => { intersecting = entries.some(entry => entry.isIntersecting); update() }).observe($('card'))
  document.addEventListener('visibilitychange', update)
  update()
}
addEventListener('keydown', event => { if (event.key === 'Escape' && window.staticcore) window.staticcore.escape() })
addEventListener('DOMContentLoaded', () => {
  bind(); render()
  const waiting = setInterval(async () => {
    if (!window.staticcore) return
    clearInterval(waiting)
    try { const saved = await window.staticcore.storage.get(BOARD_KEY); if (saved && typeof saved.id === 'string' && /^[a-zA-Z0-9]{1,64}$/.test(saved.id)) S.boardId = saved.id } catch { S.note = 'Sem a permissão de armazenamento, o quadro escolhido não fica salvo.' }
    S.phase = 'loading'
    window.staticcore.on('message', envelope => { void A.message(envelope, { ready: () => ['ok', 'empty'].includes(S.phase) && !S.stopped, busy: cooling, refresh }) })
    // v2 V1: an older host has no readers (the footer then omits the terminals part).
    try { window.staticcore.on('readers', setReaders); window.staticcore.readers.get().then(setReaders, () => {}) } catch { /* older host */ }
    // v2 V4: this card's receipts (state, status, code; never params). A confirmed one re-reads the board.
    try { window.staticcore.on('actions', receipts); window.staticcore.actions.receipts().then(list => { for (const each of list || []) S.receipts.set(each.requestId, each) }, () => {}) } catch { /* older host */ }
    void load('start')
    // Only the clock texts move between samples; the board is not rebuilt under the user's pointer.
    setInterval(() => { if (!S.inFlight) { $('status').textContent = statusText(Date.now()); $('foot-left').textContent = S.sampledAt ? 'atualizado ' + M.ago(S.sampledAt, Date.now()) : '' } }, 5000)
  }, 50)
})
