// Trello (factory component, plano-trello T2): a read-only board viewer for people. Auth is the host's secret in parts
// "trello" (API key + token, joined by the host into the Authorization header for https://api.trello.com; the iframe
// never sees it). Before any fetch it asks secrets.status. One board GET per cycle: 60 s with jitter, only while the
// card is visible, one fetch in flight, a cooldown on Atualizar, backoff on 429/5xx (Retry-After), 401/403 stops until
// the user acts. A truncated or malformed answer never shows as an empty board: the last good sample stays, marked
// stale. The board lives only in memory; storage keeps only the chosen board's id. Everything from Trello goes in by
// textContent; images, attachments and links never load by themselves.
const API = 'https://api.trello.com'
const M = globalThis.TrelloModel
const $ = id => document.getElementById(id)
const PERIOD = 60000, COOLDOWN = 10000, SECRET = 'trello', BOARD_KEY = 'board'

const S = {
  phase: 'bridge', // bridge | nosecret | denied | noboard | loading | ok | empty | auth | missing | rate | error
  boardId: null, board: null, sampledAt: 0, stale: '', nextAt: 0, failures: 0, stopped: false,
  me: null, filters: { list: '', label: '', mine: false, overdue: false, text: '' }, open: new Set(),
  picker: null, // null | { boards: null | [{id, name}], problem: '' }
  inFlight: false, pending: false, visible: false, cooldownUntil: 0, storageNote: ''
}
let timer = null

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
const code = error => String(error && error.message || error).match(/component_[a-z_]+/)?.[0] || ''

async function get(path) {
  return window.staticcore.http.request({ url: API + path, headers: { Accept: 'application/json' } })
}
// The secret first: not filled → nosecret; filled but not allowed (Permissões) → denied.
async function ready() {
  let status
  try { status = await window.staticcore.secrets.status() } catch { S.phase = 'error'; S.stale = 'A ponte não respondeu.'; return false }
  const entry = (status || []).find(each => each.key === SECRET)
  if (!entry || !entry.set) { S.phase = 'nosecret'; return false }
  if (!entry.allowed) { S.phase = 'denied'; return false }
  return true
}
function forget() { S.board = null; S.sampledAt = 0; S.open.clear() }

async function load(reason) {
  if (S.inFlight) return
  if (reason === 'timer' && !S.visible) { S.pending = true; return }
  S.inFlight = true; S.pending = false
  try {
    if (!(await ready())) { forget(); return }
    if (!S.boardId) { S.phase = 'noboard'; return }
    if (!S.board) S.phase = 'loading'
    render()
    if (S.me === null) void get(M.ME_PATH).then(result => { const answer = M.classify(result); S.me = answer.kind === 'ok' && answer.json && typeof answer.json.id === 'string' ? answer.json.id : '' }, () => { S.me = '' })
    let result
    try { result = await get(M.boardPath(S.boardId)) } catch (error) {
      if (code(error) === 'component_permission_denied') { S.phase = 'denied'; forget(); return }
      return fail('error', 'Sem conexão com o Trello.', null)
    }
    const answer = M.classify(result)
    if (answer.kind === 'ok') {
      const board = M.parseBoard(answer.json)
      if (!board) return fail('error', 'O Trello respondeu algo que não é um quadro.', null)
      S.board = board; S.sampledAt = Date.now(); S.stale = ''; S.failures = 0; S.nextAt = 0; S.rate = false
      S.phase = board.cards.length ? 'ok' : 'empty'
    } else if (answer.kind === 'auth') { S.phase = 'auth'; S.stopped = true; forget() }
    else if (answer.kind === 'missing') { S.phase = 'missing'; S.stopped = true; forget() }
    else if (answer.kind === 'truncated') fail('error', 'A resposta do Trello passou do limite (1 MiB) e veio cortada.', null)
    else if (answer.kind === 'rate') fail('rate', 'Limite da API do Trello.', result.headers && result.headers['retry-after'])
    else if (answer.kind === 'server') fail('error', 'O Trello está com erro (' + result.status + ').', result.headers && result.headers['retry-after'])
    else fail('error', 'Resposta inesperada do Trello (' + result.status + ').', null)
  } finally {
    S.inFlight = false
    schedule(); render()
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
function refresh() {
  if (Date.now() < S.cooldownUntil || S.inFlight) return
  S.cooldownUntil = Date.now() + COOLDOWN; S.stopped = false; S.nextAt = 0; S.failures = 0
  void load('user')
}

// Quadro: the user's open boards, listed on demand; the choice is saved (id only) in storage.
async function openPicker() {
  S.picker = { boards: null, problem: '' }; render()
  if (!(await ready())) { S.picker = null; render(); return }
  try {
    const answer = M.classify(await get(M.BOARDS_PATH))
    const boards = answer.kind === 'ok' ? M.parseBoards(answer.json) : null
    if (!S.picker) return
    S.picker = boards ? { boards, problem: '' } : { boards: [], problem: answer.kind === 'auth' ? 'Token inválido ou sem acesso.' : answer.kind === 'rate' ? 'Limite da API; tente daqui a pouco.' : 'Não deu para listar os quadros.' }
  } catch (error) {
    if (S.picker) S.picker = { boards: [], problem: code(error) === 'component_permission_denied' ? 'Permita o acesso ao Trello em Permissões.' : 'Sem conexão com o Trello.' }
  }
  render()
}
async function pick(board) {
  S.picker = null; S.boardId = board.id; forget(); S.stopped = false; S.failures = 0; S.nextAt = 0; S.stale = ''
  S.filters = { list: '', label: '', mine: false, overdue: false, text: '' }
  try { await window.staticcore.storage.set(BOARD_KEY, { id: board.id }); S.storageNote = '' } catch { S.storageNote = 'Sem a permissão de armazenamento, o quadro escolhido não fica salvo.' }
  void load('pick')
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
  $('refresh').disabled = S.inFlight || now < S.cooldownUntil || ['bridge', 'nosecret'].includes(S.phase)
  renderFilters()
  const body = $('body')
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
  $('note').textContent = S.storageNote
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
}
function columns(board, now) {
  const shown = M.filterCards(board.cards, S.filters, S.me, now)
  const wrap = el('div', 'cols')
  for (const list of board.lists) {
    if (S.filters.list && list.id !== S.filters.list) continue
    const cards = shown.filter(card => card.listId === list.id)
    const col = el('section', 'col'); col.setAttribute('aria-label', list.name)
    const head = el('h2', 'col-h'); head.append(el('span', 'col-n', list.name), el('span', 'mu', String(cards.length)))
    col.append(head)
    for (const card of cards) col.append(cardView(card, now))
    wrap.append(col)
  }
  if (!shown.length) { const none = message('Nenhum cartão com estes filtros.'); return none }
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
  item.append(head)
  if (open) {
    const more = el('div', 'tc-x')
    more.append(card.desc ? el('pre', 'desc', card.desc) : el('p', 'mu', 'Sem descrição.'))
    if (card.url) {
      const link = el('button', 'btn', 'Abrir no Trello'); link.type = 'button'
      const where = el('code', 'url', card.url); where.hidden = true
      // The card's page is sandboxed: when the window cannot open, the link is shown to copy.
      link.addEventListener('click', () => { let opened = null; try { opened = window.open(card.url, '_blank', 'noopener') } catch {} if (!opened) where.hidden = false })
      more.append(link, where)
    }
    item.append(more)
  }
  return item
}

function bind() {
  $('refresh').addEventListener('click', refresh)
  $('pick').addEventListener('click', () => void openPicker())
  $('f-list').addEventListener('change', event => { S.filters.list = event.target.value; render() })
  $('f-label').addEventListener('change', event => { S.filters.label = event.target.value; render() })
  $('f-mine').addEventListener('change', event => { S.filters.mine = event.target.checked; render() })
  $('f-overdue').addEventListener('change', event => { S.filters.overdue = event.target.checked; render() })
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
    try { const saved = await window.staticcore.storage.get(BOARD_KEY); if (saved && typeof saved.id === 'string' && /^[a-zA-Z0-9]{1,64}$/.test(saved.id)) S.boardId = saved.id } catch { S.storageNote = 'Sem a permissão de armazenamento, o quadro escolhido não fica salvo.' }
    S.phase = 'loading'
    void load('start')
    // Only the clock texts move between samples; the board is not rebuilt under the user's pointer.
    setInterval(() => { if (!S.inFlight) { $('status').textContent = statusText(Date.now()); $('foot-left').textContent = S.sampledAt ? 'atualizado ' + M.ago(S.sampledAt, Date.now()) : '' } }, 5000)
  }, 50)
})
