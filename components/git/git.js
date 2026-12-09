// Git (factory component, plano-git GT3): a read-only view of the workspace's repository and what agents connected to
// the card read. The host resolves the repository and hands over data already parsed (status, diff, log); this code only
// draws it. Everything from the repository (paths, branch names, authors, subjects, diff lines) is untrusted data and goes
// in by textContent only. The diff is virtualized by row (fixed height) and a big one opens folded. There is
// no watcher yet (GT2): the user's Atualizar, the start, the workspace event and coming back to the window re-read.
// Exposes: status, changes, log (first page), requests, and diff.<id> only when an agent asks by message.
const M = globalThis.GitModel
const $ = id => document.getElementById(id)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const REVISIT_MS = 15000, PAGE = 30

const S = {
  phase: 'bridge', // bridge | loading | ok | norepo | nogit | refused | denied | error
  problem: '', problemError: null, status: null, sampledAt: 0, tab: 'changes', inFlight: false, again: false, epoch: 0, note: '',
  sel: null, // { group, id }: the file shown in Alterações
  diffToken: 0, diffRev: '',
  log: { commits: [], next: null, head: null, loading: false, error: '', oid: undefined, token: 0 },
  open: null // the commit expanded in Histórico: { hash, files, truncated, error, sel }
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
function button(className, text, onClick, label) {
  const node = el('button', className, text)
  node.type = 'button'
  if (label) node.setAttribute('aria-label', label)
  node.addEventListener('click', onClick)
  return node
}

// ---- What agents read -------------------------------------------------------------------------------------------------
// One writer: the latest value per key wins, one call at a time, a short gap between calls (the host rate limits).
const wanted = new Map(), exposed = new Set(), tries = new Map()
let pumping = false
function publish(key, value) { wanted.set(key, value); tries.set(key, 0); void pump() }
function unpublish(key) { if (exposed.has(key) || wanted.has(key)) { wanted.set(key, null); tries.set(key, 0); void pump() } }
async function pump() {
  if (pumping || !window.staticcore) return
  pumping = true
  try {
    while (wanted.size) {
      const [key, value] = wanted.entries().next().value
      wanted.delete(key)
      try {
        if (value === null) { if (exposed.has(key)) { await window.staticcore.unexpose(key); exposed.delete(key) } }
        else { await window.staticcore.expose(key, value); exposed.add(key) }
      } catch (error) {
        const retry = (tries.get(key) || 0) + 1
        if (M.code(error) === 'component_limit_exceeded' && retry < 6) { tries.set(key, retry); if (!wanted.has(key)) wanted.set(key, value); await sleep(1000) }
        else if (value === null) exposed.delete(key)
      }
      await sleep(60)
    }
  } finally { pumping = false }
}
const agentDiffs = [] // ids, oldest first
function dropAgentDiffs() { for (const id of agentDiffs.splice(0)) unpublish('diff.' + id) }
function publishState() {
  if (S.phase === 'ok' && S.status) {
    publish('status', M.statusValue(S.status, { sampledAt: new Date(S.sampledAt).toISOString() }))
    publish('changes', M.changesValue(S.status, new Date(S.sampledAt).toISOString()))
  } else if (['norepo', 'nogit', 'refused', 'denied', 'error'].includes(S.phase)) {
    publish('status', M.problemValue(S.phase, S.problem, S.sampledAt ? new Date(S.sampledAt).toISOString() : null))
    unpublish('changes'); unpublish('log'); dropAgentDiffs()
  }
}
function publishLog() {
  if (S.phase !== 'ok') return
  const first = S.log.firstPage
  if (first) publish('log', M.logValue(first.commits, !!first.next, first.head, new Date(S.sampledAt).toISOString()))
}

// A message: strict shapes only; the answer is in `requests`, by the message's id.
let requests = []
function record(envelope, op, target, state, failure) {
  const item = {
    requestId: String(envelope && envelope.id || '').slice(0, 64), agentId: String(envelope && envelope.from && envelope.from.agentId || '').slice(0, 64),
    agent: String(envelope && envelope.from && envelope.from.name || '').slice(0, 80), op, target, state, ...(failure ? { code: failure } : {}), at: new Date().toISOString()
  }
  requests = [item, ...requests.filter(each => each.requestId !== item.requestId)].slice(0, 24)
  publish('requests', M.requestsValue(requests))
}
async function onMessage(envelope) {
  const request = M.parseRequest(envelope && envelope.payload)
  if (!request) return record(envelope, 'invalid', null, 'error', 'git_invalid_request')
  if (request.op === 'refresh') {
    if (S.inFlight) return record(envelope, 'refresh', null, 'error', 'git_busy')
    record(envelope, 'refresh', null, 'pending')
    await refresh('message')
    return S.phase === 'ok' && !S.problemError ? record(envelope, 'refresh', null, 'done') : record(envelope, 'refresh', null, 'error', M.problem(S.problemError).agent)
  }
  if (S.phase !== 'ok' || !S.status) return record(envelope, 'diff', request.id, 'error', 'git_unavailable')
  const side = M.sideFor(S.status, request.id)
  if (!side) return record(envelope, 'diff', request.id, 'error', 'git_unknown_file')
  record(envelope, 'diff', request.id, 'pending')
  const revision = S.status.revision
  let diff
  try { diff = M.parseDiff(await window.staticcore.git.diff({ id: request.id, side })) } catch (error) {
    return record(envelope, 'diff', request.id, 'error', M.code(error) === 'component_not_found' ? 'git_unknown_file' : M.problem(error).agent)
  }
  if (!diff) return record(envelope, 'diff', request.id, 'error', 'git_failed')
  // The tree moved while it was read: what was read may be older than what the card shows now.
  if (!S.status || S.status.revision !== revision) return record(envelope, 'diff', request.id, 'error', 'git_stale')
  const at = agentDiffs.indexOf(request.id)
  if (at >= 0) agentDiffs.splice(at, 1)
  agentDiffs.push(request.id)
  publish('diff.' + request.id, M.diffValue(diff, M.entryFor(S.status, request.id), new Date().toISOString()))
  for (const old of M.evictDiffs(agentDiffs)) { agentDiffs.splice(agentDiffs.indexOf(old), 1); unpublish('diff.' + old) }
  record(envelope, 'diff', request.id, 'done')
}

// ---- Reading the repository -------------------------------------------------------------------------------------------
async function refresh(reason) {
  if (!window.staticcore) return
  if (S.inFlight) { S.again = true; return }
  S.inFlight = true; S.again = false
  const epoch = ++S.epoch
  if (S.phase === 'bridge') S.phase = 'loading'
  render()
  try {
    let status
    try { status = M.parseStatus(await window.staticcore.git.status()) } catch (error) { return fail(error) }
    if (!status) return fail(new Error('component_protocol_invalid'))
    if (epoch !== S.epoch) return
    const previous = S.status
    S.status = status; S.phase = 'ok'; S.problem = ''; S.problemError = null; S.sampledAt = Date.now(); S.note = ''
    // The selection survives while the file is still in its group; its diff is re-read when the snapshot changed.
    if (S.sel && !status[S.sel.group].some(entry => entry.id === S.sel.id)) S.sel = null
    if (!previous || previous.revision !== status.revision) dropAgentDiffs()
    publishState()
    if (S.sel && (!previous || previous.revision !== status.revision || S.diffRev === '')) void loadDiff()
    // The log follows HEAD: read again only when it moved (or never read).
    const oid = status.head.oid || ''
    if (S.log.oid !== oid) void loadLog(false)
  } finally {
    S.inFlight = false
    if (S.again) { S.again = false; void refresh('again') } else render()
  }
}
function fail(error) {
  const found = M.problem(error)
  // Same repository, a hiccup: keep what was shown and say so; no repository to show: the state itself.
  S.problem = found.text; S.problemError = error; S.sampledAt = Date.now()
  if (S.status && found.phase === 'error') { S.note = found.text; return }
  S.phase = found.phase; S.status = null; S.sel = null; S.log = { commits: [], next: null, head: null, loading: false, error: '', oid: undefined, token: S.log.token + 1 }
  S.open = null
  dropAgentDiffs(); publishState()
}

// ---- Diff view (virtualized by row) -----------------------------------------------------------------------------------
let charWidth = 7.3
function createDiffView(host) {
  let observer = null, rows = [], maxLen = 0, diff = null, folded = new Set(), scroll, size, win, raf = 0
  const rowEl = row => {
    if (row.kind === 'hunk') {
      const node = el('div', 'dr hk')
      node.dataset.hunk = String(row.index); node.tabIndex = 0; node.setAttribute('role', 'button'); node.setAttribute('aria-expanded', String(!row.folded))
      node.append(el('span', 'g', row.folded ? '▸' : '▾'), el('span', 's', ''), el('span', 'x', row.text + (row.folded ? '  (' + row.lines + ' linhas)' : '')))
      return node
    }
    const node = el('div', 'dr ' + row.type)
    node.append(el('span', 'g', row.type === 'add' ? String(row.new ?? '') : String(row.old ?? '')), el('span', 's', row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' '), el('span', 'x', row.text))
    return node
  }
  function paint() {
    raf = 0
    if (!scroll) return
    const slice = M.windowFor(rows.length, scroll.scrollTop, scroll.clientHeight)
    win.style.transform = 'translateY(' + slice.first * M.ROW + 'px)'
    win.replaceChildren(...rows.slice(slice.first, slice.last).map(rowEl))
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(paint) }
  function layout() {
    const flat = M.flatten(diff, folded)
    rows = flat.rows; maxLen = flat.maxLen
    size.style.height = rows.length * M.ROW + 'px'
    size.style.width = Math.max(scroll.clientWidth, Math.ceil(maxLen * charWidth)) + 'px'
    paint()
  }
  function toggle(index) { if (folded.has(index)) folded.delete(index); else folded.add(index); layout() }
  function show(state) {
    if (observer) { observer.disconnect(); observer = null }
    host.replaceChildren(); scroll = null; rows = []
    if (state.phase !== 'ok') { host.append(el('div', 'dn' + (state.phase === 'error' ? ' bad' : ''), state.text)); return }
    diff = state.diff
    const head = el('div', 'dh')
    let add = 0, del = 0
    for (const hunk of diff.hunks) for (const line of hunk.lines) { if (line.type === 'add') add++; else if (line.type === 'del') del++ }
    head.append(el('span', 'p', state.title || diff.path))
    if (diff.hunks.length) { head.append(el('span', 'good', '+' + add), el('span', 'bad', '−' + del)) }
    if (diff.truncated) head.append(el('span', 'warn', 'cortado pelo limite'))
    if (diff.hunks.length > 1) {
      head.append(button('btn', 'dobrar', () => { folded = new Set(diff.hunks.map((_, index) => index)); layout() }, 'Dobrar todos os trechos'), button('btn', 'abrir', () => { folded = new Set(); layout() }, 'Abrir todos os trechos'))
    }
    host.append(head)
    const note = M.diffNote(diff)
    if (note || !diff.hunks.length) { host.append(el('div', 'dn', note || 'Sem mudança de conteúdo (por exemplo, só o modo do arquivo).')); return }
    folded = M.initialFolded(diff)
    scroll = el('div', 'dscroll'); size = el('div', 'dsize'); win = el('div', 'dwin')
    scroll.tabIndex = 0; scroll.setAttribute('aria-label', 'Diff de ' + diff.path)
    size.append(win); scroll.append(size); host.append(scroll)
    scroll.addEventListener('scroll', schedule)
    scroll.addEventListener('click', event => { const node = event.target.closest && event.target.closest('[data-hunk]'); if (node) toggle(Number(node.dataset.hunk)) })
    scroll.addEventListener('keydown', event => {
      const node = event.target.closest && event.target.closest('[data-hunk]')
      if (node && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggle(Number(node.dataset.hunk)) }
    })
    if ('ResizeObserver' in window) { observer = new ResizeObserver(() => { if (scroll.clientHeight) layout() }); observer.observe(scroll) }
    layout()
  }
  return { show }
}

// ---- Alterações ----------------------------------------------------------------------------------------------------------
let changes = null // { files, view } while the Alterações split is on screen
function groupLetter(entry, group) { return group === 'untracked' ? '?' : M.STATUS_LETTER[entry.status] || 'M' }
function fileList(host, groups, selected, onPick, keyOf) {
  const held = document.activeElement && host.contains(document.activeElement) ? document.activeElement.dataset.key : null
  host.replaceChildren()
  for (const group of groups) {
    if (!group.entries.length && !group.total) continue
    const head = el('div', 'gh', group.label + ' ')
    head.append(el('span', 'c', '(' + group.total + ')'))
    host.append(head)
    for (const entry of group.entries) {
      const key = keyOf(group.key, entry)
      const letter = groupLetter(entry, group.key)
      const node = button('fi', '', () => onPick(group.key, entry))
      node.dataset.key = key
      if (selected === key) node.setAttribute('aria-current', 'true')
      node.append(el('span', 'l ' + (group.key === 'untracked' ? 'untr' : letter), letter), el('span', 'p', M.entryLabel(entry)))
      node.title = M.entryLabel(entry)
      host.append(node)
    }
    if (group.total > group.entries.length) host.append(el('div', 'more', 'Mostrando ' + group.entries.length + ' de ' + group.total + '; o limite do host cortou a lista.'))
  }
  if (held) { const again = [...host.querySelectorAll('[data-key]')].find(node => node.dataset.key === held); if (again) again.focus({ preventScroll: true }) }
}
const changeKey = (group, entry) => group + ':' + entry.id
function renderChanges() {
  const body = $('body')
  if (!changes || body.dataset.view !== 'changes') {
    body.replaceChildren(); body.dataset.view = 'changes'
    const split = el('div', 'split'), files = el('div', 'pane files'), host = el('div', 'pane dv')
    files.setAttribute('aria-label', 'Arquivos alterados')
    split.append(files, host); body.append(split)
    changes = { files, view: createDiffView(host), host }
    changes.view.show({ phase: 'idle', text: 'Escolha um arquivo para ver o diff.' })
    if (S.sel) void loadDiff()
  }
  const status = S.status
  fileList(changes.files, M.GROUPS.map(group => ({ key: group.key, label: group.label, entries: status[group.key], total: status.counts[group.key] })), S.sel ? changeKey(S.sel.group, { id: S.sel.id }) : null,
    (group, entry) => { S.sel = { group, id: entry.id }; renderChanges(); void loadDiff() }, changeKey)
}
async function loadDiff() {
  if (!S.sel || !changes) return
  const token = ++S.diffToken, sel = S.sel
  const entry = S.status && S.status[sel.group].find(each => each.id === sel.id)
  if (!entry) return
  S.diffRev = S.status.revision
  changes.view.show({ phase: 'idle', text: 'Carregando o diff…' })
  try {
    const diff = M.parseDiff(await window.staticcore.git.diff({ id: sel.id, side: sel.group === 'staged' ? 'index' : 'worktree' }))
    if (token !== S.diffToken || !changes) return
    if (!diff) return changes.view.show({ phase: 'error', text: 'O host respondeu um diff que não é válido.' })
    changes.view.show({ phase: 'ok', diff, title: M.entryLabel(entry) })
  } catch (error) {
    if (token !== S.diffToken || !changes) return
    if (M.code(error) === 'component_not_found') { S.sel = null; S.note = 'O arquivo mudou; a lista foi relida.'; changes.view.show({ phase: 'idle', text: 'Escolha um arquivo para ver o diff.' }); void refresh('stale'); return }
    changes.view.show({ phase: 'error', text: M.problem(error).text })
  }
}

// ---- Histórico -----------------------------------------------------------------------------------------------------------
let logView = null // { list, more, nodes: Map(hash → { wrap, row, detail }) }
async function loadLog(more) {
  const L = S.log
  if (L.loading && more) return
  const token = ++L.token
  const oid = S.status ? S.status.head.oid || '' : ''
  if (!more) { L.loading = true; L.error = '' }
  else L.loading = true
  renderLogChrome()
  try {
    const result = M.parseLog(await window.staticcore.git.log(more && L.next ? { limit: PAGE, cursor: L.next } : { limit: PAGE }))
    if (token !== L.token) return
    if (!result) throw new Error('component_protocol_invalid')
    if (more) { L.commits = L.commits.concat(result.commits); appendCommits(result.commits) }
    else { L.commits = result.commits; L.firstPage = { commits: result.commits, next: result.next, head: result.head }; L.oid = oid; S.open = null; resetCommits() ; publishLog() }
    L.next = result.next; L.head = result.head || L.head; L.loading = false; L.error = ''
  } catch (error) {
    if (token !== L.token) return
    L.loading = false
    // The host forgets a cursor after a minute: start again from the newest instead of showing a dead button.
    if (more && M.code(error) === 'component_protocol_invalid') { L.next = null; void loadLog(false); return }
    L.error = M.problem(error).text
    if (!more) L.oid = oid
  }
  renderLogChrome()
}
function commitNode(commit) {
  const wrap = el('div', 'cw')
  const row = button('cm', '', () => void toggleCommit(commit.hash))
  row.setAttribute('aria-expanded', 'false')
  const sub = el('span', 'm'); sub.append(el('span', 'h', commit.short), document.createTextNode(' · ' + commit.author + ' · ' + M.when(commit.at)))
  row.append(el('span', 's', commit.subject || '(sem assunto)'), sub)
  row.title = commit.subject
  wrap.append(row)
  logView.nodes.set(commit.hash, { wrap, row, detail: null })
  return wrap
}
function resetCommits() {
  if (!logView) return
  logView.nodes.clear(); logView.list.replaceChildren()
  appendCommits(S.log.commits)
}
function appendCommits(commits) { if (logView) for (const commit of commits) logView.list.append(commitNode(commit)) }
function renderLogChrome() {
  if (!logView) return
  const L = S.log
  logView.more.replaceChildren()
  if (L.error) { const box = el('div', 'msg bad', L.error); box.append(document.createElement('br'), button('btn', 'Tentar de novo', () => void loadLog(false))); logView.more.append(box) }
  else if (!L.loading && !L.commits.length) logView.more.append(el('div', 'msg', S.status && S.status.head.unborn ? 'Este repositório ainda não tem commits.' : 'Nenhum commit.'))
  if (L.loading) logView.more.append(el('div', 'more', 'Carregando…'))
  else if (L.next) logView.more.append(button('btn', 'Carregar mais', () => void loadLog(true)))
}
function renderLog() {
  const body = $('body')
  if (!logView || body.dataset.view !== 'log') {
    body.replaceChildren(); body.dataset.view = 'log'
    const wrap = el('div', 'logwrap'), list = el('div', 'cl'), more = el('div', 'cmore')
    wrap.setAttribute('aria-label', 'Histórico de commits')
    wrap.append(list, more); body.append(wrap)
    logView = { list, more, nodes: new Map() }
    resetCommits()
  }
  renderLogChrome()
}
async function toggleCommit(hash) {
  const same = S.open && S.open.hash === hash
  if (S.open) {
    const node = logView && logView.nodes.get(S.open.hash)
    if (node) { node.row.setAttribute('aria-expanded', 'false'); if (node.detail) { node.detail.remove(); node.detail = null } }
    S.open = null
  }
  if (same || !logView) return
  const node = logView.nodes.get(hash)
  if (!node) return
  const open = S.open = { hash, files: null, truncated: false, error: '', sel: null }
  node.row.setAttribute('aria-expanded', 'true')
  node.detail = el('div', 'cd'); node.wrap.append(node.detail)
  node.detail.append(el('div', 'more', 'Carregando os arquivos do commit…'))
  try {
    const result = M.parseCommitFiles(await window.staticcore.git.diff({ commit: hash }))
    if (S.open !== open) return
    if (!result) throw new Error('component_protocol_invalid')
    open.files = result.files; open.truncated = result.truncated
  } catch (error) {
    if (S.open !== open) return
    open.error = M.code(error) === 'component_not_found' ? 'Commit não encontrado no repositório.' : M.problem(error).text
  }
  renderCommit(node, open)
}
function renderCommit(node, open) {
  node.detail.replaceChildren()
  if (open.error) { node.detail.append(el('div', 'dn bad', open.error)); return }
  if (!open.files.length) { node.detail.append(el('div', 'dn', 'Commit sem mudança de arquivos.')); return }
  const files = el('div', 'fl'), pane = el('div', 'dpane dv')
  const draw = () => fileList(files, [{ key: 'commit', label: 'Arquivos do commit', entries: open.files, total: open.files.length + (open.truncated ? 1 : 0) }],
    open.sel, (group, entry) => { open.sel = changeKey('commit', entry); draw(); void showCommitFile(open, entry, view) }, changeKey)
  const view = createDiffView(pane)
  view.show({ phase: 'idle', text: 'Escolha um arquivo do commit.' })
  node.detail.append(files, pane)
  draw()
}
async function showCommitFile(open, entry, view) {
  view.show({ phase: 'idle', text: 'Carregando o diff…' })
  try {
    const diff = M.parseDiff(await window.staticcore.git.diff({ commit: open.hash, id: entry.id }))
    if (S.open !== open || open.sel !== changeKey('commit', entry)) return
    view.show(diff ? { phase: 'ok', diff, title: M.entryLabel(entry) } : { phase: 'error', text: 'O host respondeu um diff que não é válido.' })
  } catch (error) {
    if (S.open !== open) return
    view.show({ phase: 'error', text: M.code(error) === 'component_not_found' ? 'Arquivo não encontrado neste commit.' : M.problem(error).text })
  }
}

// ---- The card -----------------------------------------------------------------------------------------------------------
function statusText() {
  if (S.inFlight) return 'Atualizando…'
  if (S.phase === 'ok') {
    const total = M.totalCount(S.status)
    return total ? total + (total === 1 ? ' alteração' : ' alterações') : 'árvore limpa'
  }
  return { bridge: 'Aguardando…', loading: 'Carregando…', norepo: 'Sem repositório', nogit: 'Git ausente', refused: 'Recusado', denied: 'Sem permissão', error: 'Falhou' }[S.phase] || ''
}
function render() {
  const ok = S.phase === 'ok' && S.status
  $('branch').textContent = ok ? M.branchText(S.status) : 'Git'
  $('sync').textContent = ok ? M.syncText(S.status) : ''
  const op = ok ? M.operationText(S.status) : ''
  $('op').hidden = !op; $('op').textContent = op
  $('status').textContent = statusText()
  $('refresh').disabled = S.inFlight || S.phase === 'bridge'
  const root = $('root')
  root.hidden = !ok; root.textContent = ok ? S.status.root + (S.status.linked ? ' (worktree ligada)' : '') : ''
  root.title = ok ? S.status.root : ''
  $('tabs').hidden = !ok
  $('tab-changes').setAttribute('aria-selected', String(S.tab === 'changes')); $('tab-log').setAttribute('aria-selected', String(S.tab === 'log'))
  $('n-changes').textContent = ok && M.totalCount(S.status) ? String(M.totalCount(S.status)) : ''
  $('foot-left').textContent = S.sampledAt && ok ? 'atualizado ' + M.ago(S.sampledAt, Date.now()) + (S.status.truncated ? ' · lista cortada pelo limite' : '') : ''
  $('note').textContent = S.note
  const body = $('body')
  if (!ok) {
    changes = null; logView = null
    body.dataset.view = 'msg'
    body.replaceChildren()
    if (S.phase === 'bridge' || S.phase === 'loading') body.append(el('div', 'msg', S.phase === 'bridge' ? 'Aguardando a ponte…' : 'Lendo o repositório…'))
    else body.append(el('div', 'msg' + (S.phase === 'refused' || S.phase === 'error' ? ' bad' : ''), S.problem))
    return
  }
  if (S.tab === 'log') { changes = null; renderLog(); return }
  logView = null
  if (!M.totalCount(S.status)) {
    changes = null
    if (body.dataset.view !== 'clean') { body.replaceChildren(el('div', 'msg', 'Nada a commitar: a árvore de trabalho está limpa.')); body.dataset.view = 'clean' }
    return
  }
  renderChanges()
}
function setTab(tab) { if (S.tab === tab) return; S.tab = tab; render() }

function bind() {
  $('refresh').addEventListener('click', () => void refresh('user'))
  $('tab-changes').addEventListener('click', () => setTab('changes'))
  $('tab-log').addEventListener('click', () => setTab('log'))
  // Arrow keys move between the two tabs.
  $('tabs').addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    setTab(S.tab === 'changes' ? 'log' : 'changes')
    $(S.tab === 'changes' ? 'tab-changes' : 'tab-log').focus()
  })
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.phase !== 'bridge' && (!S.sampledAt || Date.now() - S.sampledAt > REVISIT_MS)) void refresh('visible') })
  const probe = el('span', 'probe', 'MMMMMMMMMMMMMMMMMMMM')
  document.body.append(probe)
  const width = probe.getBoundingClientRect().width / 20
  if (width > 3 && width < 20) charWidth = width
  probe.remove()
}
addEventListener('keydown', event => { if (event.key === 'Escape' && window.staticcore) window.staticcore.escape() })
addEventListener('DOMContentLoaded', () => {
  bind(); render()
  const waiting = setInterval(() => {
    if (!window.staticcore) return
    clearInterval(waiting)
    window.staticcore.on('message', envelope => { void onMessage(envelope) })
    // Another folder for the workspace: read again.
    try { window.staticcore.on('workspace', () => void refresh('workspace')) } catch { /* older host */ }
    void refresh('start')
    // Waiting for a permission: look again now and then; only the clock text moves otherwise.
    setInterval(() => {
      if (S.phase === 'denied' && !S.inFlight) void refresh('denied')
      else if (S.phase === 'ok' && !S.inFlight) $('foot-left').textContent = 'atualizado ' + M.ago(S.sampledAt, Date.now()) + (S.status.truncated ? ' · lista cortada pelo limite' : '')
    }, 5000)
  }, 50)
})
