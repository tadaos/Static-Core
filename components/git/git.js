// Git (factory component, plano-git GT3): a read-only view of the workspace's repository and what agents connected to
// the card read. The host resolves the repository and hands over data already parsed (status, diff, log); this code only
// draws it. Everything from the repository (paths, branch names, authors, subjects, diff lines) is untrusted data and goes
// in by textContent only. The diff is virtualized by row (fixed height) and a big one opens folded. The host's watch
// (GT2, on('git')) says when the revision moved and which terminal (if any) the repository follows; while it is not
// watching, Atualizar, the workspace event and coming back to the window (after 15 s) re-read.
// Exposes: status, changes, log (first page), requests, and diff.<id> only when an agent asks by message.
// Review (E1): the diff may be read against a base branch; a click on a line writes a comment, a file may be marked as
// reviewed, and the pending comments go in one request to a linked agent: inside the message when they fit, else exposed as
// review.<id>, which stays until the agent (or the person) says it was read. Comments and marks are kept in the component's
// storage, per worktree.
const M = globalThis.GitModel
const $ = id => document.getElementById(id)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const REVISIT_MS = 15000, PAGE = 30, RESUBSCRIBE_MS = 30000

const S = {
  watching: false, target: undefined, // the 'git' event: live watch on, and the bound terminal id (null = project root)
  targets: { targets: [], bound: null },
  phase: 'bridge', // bridge | loading | ok | norepo | nogit | refused | denied | error
  problem: '', problemError: null, status: null, sampledAt: 0, tab: 'changes', inFlight: false, again: false, epoch: 0, note: '',
  sel: null, // { group, id }: the file shown in Alterações
  scope: 'work', base: noBase(), // Alterações: what is not committed, or everything since a base branch
  draft: null, // the comment being written on a diff line: an anchor (M.anchorFor) plus scope and text
  edit: null, // the pending comment being edited: { id, text }
  agents: null, agentsProblem: '', // agents.targets(), read when Comentários opens
  sent: null, reviewNote: '', // the request on its way: { requestId, label, ids, review, held } (held: only a review too big for the message)
  prefs: M.parsePrefs(null), prefsRead: false, picked: new Map(), // how to send; the agent chosen in this session, by worktreeId
  diffToken: 0, diffRev: '',
  log: { commits: [], next: null, head: null, loading: false, error: '', oid: undefined, token: 0 },
  open: null // the commit expanded in Histórico: { hash, files, truncated, error, sel }
}

function noBase() { return { list: null, ref: null, mergeBase: '', files: null, truncated: false, error: '', token: 0 } }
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

// Any git.* call may answer component_document_changed when the binding moved in the middle: ask once more.
async function again(call) {
  try { return await call() } catch (error) { if (M.code(error) === 'component_document_changed') return call(); throw error }
}
const api = {
  status: () => again(() => window.staticcore.git.status()),
  diff: options => again(() => window.staticcore.git.diff(options)),
  log: options => again(() => window.staticcore.git.log(options)),
  bases: () => again(() => window.staticcore.git.bases())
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
  if (request.op === 'read') {
    const refused = reviewRead(request.review, String(envelope.from && envelope.from.name || ''))
    return record(envelope, 'read', request.review, refused ? 'error' : 'done', refused)
  }
  if (request.op === 'refresh') {
    if (S.inFlight) return record(envelope, 'refresh', null, 'error', 'git_busy')
    record(envelope, 'refresh', null, 'pending')
    await refresh('message')
    return S.phase === 'ok' && !S.problemError ? record(envelope, 'refresh', null, 'done') : record(envelope, 'refresh', null, 'error', M.problem(S.problemError).agent)
  }
  if (S.phase !== 'ok' || !S.status) return record(envelope, 'diff', request.id, 'error', 'git_unavailable')
  const side = request.side ? (M.hasSide(S.status, request.id, request.side) ? request.side : null) : M.sideFor(S.status, request.id)
  if (!side) return record(envelope, 'diff', request.id, 'error', 'git_unknown_file')
  record(envelope, 'diff', request.id, 'pending')
  const revision = S.status.revision
  let diff
  try { diff = M.parseDiff(await api.diff({ id: request.id, side })) } catch (error) {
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
  void loadTargets()
  try {
    let status
    try { status = M.parseStatus(await api.status()) } catch (error) { return epoch === S.epoch ? fail(error) : undefined }
    if (epoch !== S.epoch) return
    if (!status) return fail(new Error('component_protocol_invalid'))
    await loadReview(status.worktreeId)
    if (epoch !== S.epoch) return
    const previous = S.status
    S.status = status; S.phase = 'ok'; S.problem = ''; S.problemError = null; S.sampledAt = Date.now(); S.note = ''
    // The selection survives while the file is still in its group; its diff is re-read when the snapshot changed.
    if (S.scope === 'work' && S.sel && !entryOf(S.sel)) S.sel = null
    if (!previous || previous.revision !== status.revision) dropAgentDiffs()
    publishState()
    if (S.tab === 'review' && (!previous || previous.revision !== status.revision)) void openReview()
    if (S.scope === 'base') void loadBase(reason !== 'watch')
    else if (S.sel && (!previous || previous.revision !== status.revision || S.diffRev === '')) void loadDiff()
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
  S.open = null; S.base = { ...noBase(), token: S.base.token + 1 }
  dropAgentDiffs(); publishState()
}

// ---- Which repository: the project root or a terminal linked to this card (GT2) -----------------------------------------
async function loadTargets() {
  let value
  try { value = M.parseTargets(await window.staticcore.git.targets()) } catch { return }
  if (!value) return
  S.targets = value
  const before = S.targetsSig
  renderTargets()
  // Who works in the folder shown may be another agent now.
  if (S.targetsSig !== before && S.tab === 'review') redrawReview()
}
// The binding moved (the user chose, a terminal was unlinked, the host's event): every id, cursor and diff of the old one
// is void. What is on screen is dropped and the status and the log are read again.
function resetBinding() {
  S.epoch++; S.diffToken++; S.log.token++
  S.status = null; S.sel = null; S.open = null; S.diffRev = ''; S.note = ''; S.draft = null; S.edit = null
  S.base = { ...noBase(), token: S.base.token + 1 }
  S.log = { commits: [], next: null, head: null, loading: false, error: '', oid: undefined, token: S.log.token + 1 }
  changes = null; logView = null
  dropAgentDiffs()
  if (S.phase === 'ok') S.phase = 'loading'
  $('body').dataset.view = ''
  S.again = S.inFlight
  render()
  if (!S.inFlight) void refresh('target')
}
function onTarget(target) {
  if (S.target === target) return
  const first = S.target === undefined
  S.target = target
  if (!first) resetBinding()
}
async function choose(value) {
  const target = value || null
  const previous = S.targets.bound
  if (target === previous) return
  const select = $('target')
  select.disabled = true
  try {
    const result = M.parseTargets(await window.staticcore.git.bind(target))
    if (result) { S.targets = result; if (S.target === undefined) S.target = previous; onTarget(result.bound) }
    S.note = ''
  } catch (error) { S.note = M.bindProblem(error); if (M.code(error) === 'component_not_found') void loadTargets() }
  select.disabled = false
  renderTargets(); render()
}
function renderTargets() {
  const select = $('target'), list = S.targets.targets
  // Discreet: only when there is something to choose, or a terminal is followed (so the root can always be got back).
  select.hidden = !list.length && S.targets.bound === null
  // Rebuilt only when it changed, so a list the user has open is not closed by a refresh.
  const signature = JSON.stringify([list, S.targets.bound])
  if (signature === S.targetsSig) return
  S.targetsSig = signature
  select.replaceChildren()
  const root = el('option', '', 'Raiz do projeto'); root.value = ''
  select.append(root)
  for (const each of list) { const option = el('option', '', M.targetLabel(each)); option.value = each.id; select.append(option) }
  select.value = S.targets.bound || ''
  select.title = 'Repositório: a raiz do projeto ou a pasta em que um terminal ou card de agente ligado nasceu (não vale um cd feito depois).'
}

// The host's 'git' event: only comes while the card is visible. The revision moved: read again. The target moved: start over.
let unsubscribe = null, subscribedAt = 0
function onGit(raw) {
  const event = M.parseGitEvent(raw)
  if (!event) return
  const wasWatching = S.watching
  S.watching = event.watching
  if (S.target !== undefined && event.target !== S.targets.bound) void loadTargets()
  const moved = S.target !== undefined && event.target !== S.target
  onTarget(event.target)
  if (!moved && event.revision && S.status && event.revision !== S.status.revision) void refresh('watch')
  if (wasWatching !== S.watching) render()
}
function subscribe() {
  if (unsubscribe) { try { unsubscribe() } catch { /* gone */ } unsubscribe = null }
  try { unsubscribe = window.staticcore.on('git', onGit); subscribedAt = Date.now() } catch { unsubscribe = null }
}

// ---- Diff view (virtualized by row) -----------------------------------------------------------------------------------
let charWidth = 7.3
// opts (Alterações only): onLine(diff, hunk, at) on a click in a line, marked(key) for the lines with a comment, extra(head).
function createDiffView(host, opts = {}) {
  let observer = null, rows = [], maxLen = 0, diff = null, folded = new Set(), scroll, size, win, raf = 0
  const rowEl = row => {
    if (row.kind === 'hunk') {
      const node = el('div', 'dr hk')
      node.dataset.hunk = String(row.index); node.tabIndex = 0; node.setAttribute('role', 'button'); node.setAttribute('aria-expanded', String(!row.folded))
      node.append(el('span', 'g', row.folded ? '▸' : '▾'), el('span', 's', ''), el('span', 'x', row.text + (row.folded ? '  (' + row.lines + ' linhas)' : '')))
      return node
    }
    const node = el('div', 'dr ' + row.type)
    if (opts.onLine) {
      node.dataset.at = row.hunk + ':' + row.at; node.tabIndex = 0; node.title = 'Comentar esta linha'
      if (opts.marked(M.lineKey(diff.path, diff.hunks[row.hunk].lines[row.at]))) node.classList.add('cmt')
    }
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
    host.replaceChildren(); scroll = null; rows = []; diff = null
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
    if (opts.extra) opts.extra(head)
    host.append(head)
    const note = M.diffNote(diff)
    if (note || !diff.hunks.length) { host.append(el('div', 'dn', note || 'Sem mudança de conteúdo (por exemplo, só o modo do arquivo).')); return }
    folded = M.initialFolded(diff)
    // A re-read of the same file keeps what the user did: a hunk whose hunkId is still there keeps its fold.
    const before = state.restore
    if (before && before.id === diff.id) {
      folded = new Set()
      const initial = M.initialFolded(diff)
      diff.hunks.forEach((hunk, index) => { if (before.seen.has(hunk.hunkId) ? before.folded.has(hunk.hunkId) : initial.has(index)) folded.add(index) })
    }
    scroll = el('div', 'dscroll'); size = el('div', 'dsize'); win = el('div', 'dwin')
    scroll.tabIndex = 0; scroll.setAttribute('aria-label', 'Diff de ' + diff.path)
    size.append(win); scroll.append(size); host.append(scroll)
    scroll.addEventListener('scroll', schedule)
    const act = event => {
      const node = event.target.closest && event.target.closest('[data-hunk],[data-at]')
      if (!node) return
      if (node.dataset.hunk) return toggle(Number(node.dataset.hunk))
      const [hunk, at] = node.dataset.at.split(':').map(Number)
      opts.onLine(diff, hunk, at)
    }
    // Selecting text to copy is not a click on the line.
    scroll.addEventListener('click', event => { if (getSelection().isCollapsed) act(event) })
    scroll.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); act(event) } })
    if ('ResizeObserver' in window) { observer = new ResizeObserver(() => { if (scroll.clientHeight) layout() }); observer.observe(scroll) }
    layout()
    if (before && before.id === diff.id) { scroll.scrollTop = before.top; scroll.scrollLeft = before.left; paint() }
  }
  // What a re-read of this same diff should keep: the scroll and which hunks (by hunkId) are folded.
  function snapshot() {
    if (!diff) return null
    const seen = new Set(diff.hunks.map(hunk => hunk.hunkId)), kept = new Set()
    diff.hunks.forEach((hunk, index) => { if (folded.has(index)) kept.add(hunk.hunkId) })
    return { id: diff.id, top: scroll ? scroll.scrollTop : 0, left: scroll ? scroll.scrollLeft : 0, seen, folded: kept }
  }
  return { show, snapshot, repaint: paint }
}

// ---- Alterações ----------------------------------------------------------------------------------------------------------
let changes = null // { files, view } while the Alterações split is on screen
function groupLetter(entry, group) { return group === 'untracked' ? '?' : M.STATUS_LETTER[entry.status] || 'M' }
function fileList(host, groups, selected, onPick, keyOf, seen = () => false) {
  const held = document.activeElement && host.contains(document.activeElement) ? document.activeElement.dataset.key : null
  host.replaceChildren()
  for (const group of groups) {
    if (!group.entries.length && !group.total) continue
    const head = el('div', 'gh', group.label + ' ')
    head.append(el('span', 'c', '(' + group.total + ')'))
    if (group.short) head.append(' · ' + group.short)
    if (group.hint) head.title = group.hint
    host.append(head)
    for (const entry of group.entries) {
      const key = keyOf(group.key, entry)
      const letter = groupLetter(entry, group.key)
      const node = button('fi', '', () => onPick(group.key, entry))
      node.dataset.key = key
      if (selected === key) node.setAttribute('aria-current', 'true')
      node.append(el('span', 'l ' + (group.key === 'untracked' ? 'untr' : letter), letter), el('span', 'p', M.entryLabel(entry)))
      node.title = M.entryLabel(entry)
      if (seen(group.key, entry)) { node.classList.add('seen'); node.append(el('span', 'ok', '✓ revisado')) }
      host.append(node)
    }
    if (group.total > group.entries.length) host.append(el('div', 'more', 'Mostrando ' + group.entries.length + ' de ' + group.total + '; o limite do host cortou a lista.'))
  }
  if (held) { const again = [...host.querySelectorAll('[data-key]')].find(node => node.dataset.key === held); if (again) again.focus({ preventScroll: true }) }
}
const changeKey = (group, entry) => group + ':' + entry.id
// The groups of the current scope, and the entry a selection names in them.
function groupsNow() {
  if (S.scope === 'work') return M.GROUPS.map(group => ({ ...group, entries: S.status[group.key], total: S.status.counts[group.key] }))
  const files = S.base.files || []
  return [{ key: 'base', label: 'Desde ' + M.baseLabel(S.base.ref), entries: files, total: files.length + (S.base.truncated ? 1 : 0) }]
}
function entryOf(sel) { const group = groupsNow().find(each => each.key === sel.group); return group && group.entries.find(each => each.id === sel.id) }
async function loadBase(relist) {
  const B = S.base, token = ++B.token
  try {
    if (relist || !B.list) {
      const found = M.parseBases(await api.bases())
      if (B !== S.base || token !== B.token) return
      if (!found) throw new Error('component_protocol_invalid')
      B.list = found.bases
      if (!found.bases.includes(B.ref)) { B.ref = found.default || found.bases[0] || null; B.files = null }
    }
    if (B.ref) {
      const result = M.parseBaseFiles(await api.diff({ base: B.ref }))
      if (B !== S.base || token !== B.token) return
      if (!result) throw new Error('component_protocol_invalid')
      Object.assign(B, result)
    }
    B.error = B.ref ? '' : 'Não há outra branch para comparar.'
  } catch (error) {
    if (B !== S.base || token !== B.token) return
    B.files = null
    B.error = M.code(error) === 'component_not_found' ? 'Esta base não tem um ponto em comum com a branch atual.' : M.problem(error).text
  }
  if (S.scope !== 'base' || !S.status) return
  if (S.sel && !entryOf(S.sel)) clearSelection()
  render()
  if (S.sel) void loadDiff()
}
function clearSelection() {
  S.sel = null; S.diffToken++
  if (changes) changes.view.show({ phase: 'idle', text: 'Escolha um arquivo para ver o diff.' })
}
// Both ways read again: the status and the base listing hand out what the file ids mean.
function setScope(scope, ref) {
  S.scope = scope
  if (ref) { S.base.ref = ref; S.base.files = null; S.base.token++ }
  clearSelection(); render(); void refresh('scope')
}
function renderScope() {
  $('scope').hidden = S.phase !== 'ok' || S.tab !== 'changes'
  $('scope-kind').value = S.scope
  const select = $('scope-base'), list = S.base.list || []
  select.hidden = S.scope !== 'base' || !list.length
  if (S.baseList !== list) { S.baseList = list; select.replaceChildren(...list.map(ref => { const option = el('option', '', M.baseLabel(ref)); option.value = ref; return option })) }
  select.value = S.base.ref || ''
}
function renderChanges() {
  const body = $('body')
  if (!changes || body.dataset.view !== 'changes') {
    body.replaceChildren(); body.dataset.view = 'changes'
    const split = el('div', 'split'), files = el('div', 'pane files'), pane = el('div', 'pane dv'), host = el('div', 'dv grow'), compose = el('div', '')
    pane.append(host, compose)
    files.setAttribute('aria-label', 'Arquivos alterados')
    split.append(files, pane); body.append(split)
    changes = { files, view: createDiffView(host, { onLine: startComment, marked: key => !!S.status && review().comments.some(each => each.key === key), extra: seenButton }), compose, shown: null }
    renderDraft()
    changes.view.show({ phase: 'idle', text: 'Escolha um arquivo para ver o diff.' })
    if (S.sel) void loadDiff()
  }
  fileList(changes.files, groupsNow(), S.sel ? changeKey(S.sel.group, { id: S.sel.id }) : null,
    (group, entry) => { S.sel = { group, id: entry.id }; renderChanges(); void loadDiff() }, changeKey, isSeen)
  if (S.scope === 'base' && !(S.base.files && S.base.files.length)) changes.files.append(el('div', 'dn' + (S.base.error ? ' bad' : ''), S.base.error || (S.base.files ? 'Nenhuma diferença desde a base.' : 'Comparando com a base…')))
}
async function loadDiff() {
  if (!S.sel || !changes) return
  const token = ++S.diffToken, sel = S.sel
  // What the diff on screen is of, as it was when asked for: a mark or a comment made on it never names a newer version.
  const entry = S.status && entryOf(sel)
  if (!entry) return
  const shown = { entry, seenKey: seenKey(sel.group, entry), of: {
    scope: sel.group === 'base' ? 'desde ' + M.baseLabel(S.base.ref) : sel.group === 'staged' ? 'staged' : 'não commitado',
    tree: sel.group === 'staged' ? 'index' : 'worktree', stamp: entry.stamp, ...(sel.group === 'base' ? { base: S.base.ref } : {})
  } }
  S.diffRev = S.status.revision
  // The same file read again (the watch saw a new revision): the old diff stays on screen until the new one arrives and
  // keeps its scroll and folded hunks (by hunkId).
  const kept = changes.view.snapshot()
  const restore = kept && kept.id === sel.id ? kept : null
  if (!restore) changes.view.show({ phase: 'idle', text: 'Carregando o diff…' })
  try {
    const diff = M.parseDiff(await api.diff(sel.group === 'base' ? { base: S.base.ref, id: sel.id } : { id: sel.id, side: sel.group === 'staged' ? 'index' : 'worktree' }))
    if (token !== S.diffToken || !changes) return
    if (!diff) return changes.view.show({ phase: 'error', text: 'O host respondeu um diff que não é válido.' })
    changes.shown = shown
    changes.view.show({ phase: 'ok', diff, title: M.entryLabel(entry), restore })
  } catch (error) {
    if (token !== S.diffToken || !changes) return
    if (M.code(error) === 'component_not_found') { S.sel = null; S.note = 'O arquivo mudou; a lista foi relida.'; changes.view.show({ phase: 'idle', text: 'Escolha um arquivo para ver o diff.' }); void refresh('stale'); return }
    changes.view.show({ phase: 'error', text: M.problem(error).text })
  }
}

// ---- Revisão: marks, comments and the request to an agent ------------------------------------------------------------------
// worktreeId → { id, comments, seen: Map(seenKey → stamp), known, marks (M.mergeReview), synced, unsaved, queue }.
const reviews = new Map()
const review = () => reviews.get(S.status.worktreeId)
// Runs before a status is shown.
async function loadReview(id) {
  if (!reviews.has(id)) reviews.set(id, { id, comments: [], seen: new Map(), known: new Set(), marks: new Map(), synced: false, unsaved: false, queue: Promise.resolve() })
  const R = reviews.get(id)
  if (!R.synced) await syncReview(R, R.unsaved)
  if (!S.prefsRead) await syncPrefs(() => {})
}
// The last mode and the agent chosen per worktree. `change` edits what was just read from the storage, one at a time.
let prefsQueue = Promise.resolve()
function syncPrefs(change) {
  change(S.prefs)
  return prefsQueue = prefsQueue.then(async () => {
    try {
      const stored = M.parsePrefs(await window.staticcore.storage.get('send'))
      const first = !S.prefsRead, before = JSON.stringify(M.storedPrefs(stored))
      change(stored)
      const after = M.storedPrefs(stored)
      if (first) { S.prefs = stored; S.prefsRead = true }
      if (JSON.stringify(after) !== before) await window.staticcore.storage.set('send', after)
    } catch { /* not kept: the choice still holds while the card is open */ }
  })
}
// Reads what is stored, merges and, with `write`, stores the result; one at a time. Nothing is written with a request on
// its way: a storage write voids the approval the person is looking at (§22). settle writes then.
function syncReview(R, write) {
  return R.queue = R.queue.then(async () => {
    const key = 'review.' + R.id, shown = JSON.stringify(R.comments)
    try {
      Object.assign(R, M.mergeReview(M.parseReview(await window.staticcore.storage.get(key)), R))
      R.synced = true
      if (write && !S.sent) {
        const ids = R.comments.map(each => each.id), marks = [...R.marks]
        await window.staticcore.storage.set(key, M.storedReview(R.comments, R.seen))
        R.known = new Set(ids)
        for (const [mark, stamp] of marks) if (R.marks.get(mark) === stamp) R.marks.delete(mark)
        R.unsaved = false
      } else if (write) R.late = true // release writes it
    } catch { R.unsaved = true }
    if (S.status && review() === R && JSON.stringify(R.comments) !== shown) redrawReview()
  })
}
const saveReview = R => syncReview(R, true)
// The stamps now of the files with comments: from the status and, for comments made against a base, its listing.
async function readStamps() {
  const status = S.status, stamps = new Map()
  for (const group of M.GROUPS) for (const entry of status[group.key]) stamps.set((group.key === 'staged' ? 'index:' : 'worktree:') + entry.path, entry.stamp)
  for (const base of new Set(review().comments.map(each => each.base).filter(Boolean))) {
    try { for (const entry of M.parseBaseFiles(await api.diff({ base })).files) stamps.set('worktree:' + entry.path, entry.stamp) } catch { /* the base is gone: its comments read as outdated */ }
  }
  if (S.status === status) S.stamps = stamps
}
// A mark is of one diff of the file (side, or merge base) at one stamp: another stamp means it changed again.
const seenKey = (group, entry) => (group === 'base' ? S.base.mergeBase : group === 'staged' ? 'index' : 'worktree') + ':' + entry.path
const isSeen = (group, entry) => !!entry.stamp && review().seen.get(seenKey(group, entry)) === entry.stamp
function seenButton(head) {
  const { entry, seenKey: key } = changes.shown, R = review()
  if (!entry.stamp) return
  const label = () => (R.seen.get(key) === entry.stamp ? '✓ revisado' : 'marcar revisado')
  const node = button('btn', label(), () => {
    const on = R.seen.get(key) !== entry.stamp
    R.marks.set(key, on ? entry.stamp : '')
    if (on) R.seen.set(key, entry.stamp); else R.seen.delete(key)
    void saveReview(R)
    node.textContent = label(); render()
  })
  head.append(node)
}
function startComment(diff, hunk, at) {
  // Text already typed moves to the new line instead of being lost.
  S.draft = { ...M.anchorFor(diff, hunk, at), ...changes.shown.of, text: S.draft ? S.draft.text : '' }
  renderDraft()
}
function editor(text, onInput, onSave, onCancel) {
  const box = el('div', 'ed'), area = el('textarea'), row = el('div', 'row')
  area.value = text; area.maxLength = M.COMMENT_CHARS; area.rows = 3; area.setAttribute('aria-label', 'Comentário'); area.placeholder = 'Comentário para o agente'
  const save = () => { if (area.value.trim()) onSave(area.value.trim()) }
  area.addEventListener('input', () => onInput(area.value))
  area.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); save() }
    if (event.key === 'Escape') { event.stopPropagation(); onCancel() }
  })
  row.append(button('btn', 'Salvar', save), button('btn', 'Cancelar', onCancel), el('span', 'mu', 'Ctrl+Enter salva'))
  box.append(area, row)
  setTimeout(() => { if (area.isConnected) area.focus() })
  return box
}
function renderDraft() {
  if (!changes) return
  changes.compose.replaceChildren()
  if (!S.draft) return
  const close = () => { S.draft = null; renderDraft(); changes.view.repaint(); render() }
  const box = el('div', 'compose')
  box.append(el('div', 'at', M.anchorLabel(S.draft)), el('pre', 'ex', S.draft.excerpt.join('\n')),
    editor(S.draft.text, text => { S.draft.text = text }, text => { const at = Date.now(); review().comments.push({ ...S.draft, text, at, id: at.toString(36) + Math.random().toString(36).slice(2, 8) }); void saveReview(review()); S.reviewNote = ''; close() }, close))
  changes.compose.append(box)
}
// Big reviews exposed as review.<id>, oldest first: { key, label, branch, count, ids, review, state, read }. state: sending |
// delivered | uncertain. While one is not read, its comments stay in the list, locked, and its key stays exposed.
const held = []
const holding = comment => held.find(each => !each.read && each.ids.has(comment.id))
const locked = comment => (!!S.sent && S.sent.ids.has(comment.id)) || !!holding(comment)
const sendable = R => R.comments.filter(each => !holding(each))
function renderReview(force) {
  const body = $('body')
  if (!force && body.dataset.view === 'review') return
  body.dataset.view = 'review'
  const R = review(), comments = R.comments, wrap = el('div', 'logwrap'), bar = el('div', 'send')
  if (!comments.length) wrap.append(el('div', 'msg', 'Nenhum comentário pendente. Em Alterações, clique numa linha do diff para comentar.'))
  for (const comment of comments) {
    const item = el('div', 'rc'), top = el('div', 'row')
    top.append(el('span', 'at', M.anchorLabel(comment)), el('span', 'mu', comment.scope))
    if (M.outdated(comment, S.stamps)) { const old = el('span', 'warn', 'desatualizado'); old.title = 'O arquivo mudou ou saiu do diff depois do comentário.'; top.append(old) }
    // sentTo is kept with the comment: a card that reloaded no longer exposes that review, and the comment may be sent again.
    if (typeof comment.sentTo === 'string') top.append(el('span', 'warn', 'enviado a ' + comment.sentTo.slice(0, 80) + ', leitura não confirmada'))
    item.append(top, el('pre', 'ex', comment.excerpt.join('\n')))
    if (S.edit && S.edit.id === comment.id && !locked(comment)) {
      const close = () => { S.edit = null; S.reviewNote = ''; renderReview(true) }
      item.append(editor(S.edit.text, text => { S.edit.text = text }, text => { R.comments = R.comments.map(each => (each.id === comment.id ? M.editComment(each, text, Date.now()) : each)); void saveReview(R); close() }, close))
    } else {
      item.append(el('div', 'tx', comment.text))
      if (!locked(comment)) top.append(button('btn', 'editar', () => { S.edit = { id: comment.id, text: comment.text }; renderReview(true) }, 'Editar o comentário em ' + M.anchorLabel(comment)),
        button('btn', 'remover', () => { R.comments = R.comments.filter(each => each.id !== comment.id); void saveReview(R); render(); renderReview(true) }, 'Remover o comentário em ' + M.anchorLabel(comment)))
    }
    wrap.append(item)
  }
  for (const each of held) {
    if (each.read || each.state === 'sending') continue
    const row = el('div', 'row held'), what = 'a revisão entregue a ' + each.label
    row.append(el('span', 'warn', 'Revisão com ' + each.count + (each.count === 1 ? ' comentário' : ' comentários') + (each.review === R ? '' : ' (' + each.branch + ')') +
      (each.state === 'uncertain' ? ': entrega incerta a ' + each.label + '. Confira no agente.' : ': entregue a ' + each.label + ', que ainda não avisou que leu.')))
    const read = button('btn', 'Já foi lida', () => finishRead(each), 'Já foi lida: tirar da lista ' + what), back = button('btn', 'Voltar à lista', () => void takeBack(each), 'Cancelar e voltar à lista ' + what)
    read.title = 'Tira estes comentários da lista.'; back.title = 'O agente deixa de poder ler esta revisão, e os comentários podem ser enviados de novo.'
    row.append(read, back); bar.append(row)
  }
  if (sendable(R).length && !S.sent) {
    if (S.agentsProblem) bar.append(el('span', 'warn', S.agentsProblem))
    else if (!S.agents) bar.append(el('span', 'mu', 'Lendo os agentes ligados…'))
    else bar.append(...sendControls(R))
  }
  if (S.reviewNote) bar.append(el('span', 'mu', S.reviewNote))
  if (R.unsaved) bar.append(el('span', 'warn', 'Comentários e marcas não estão guardados e somem se o card recarregar. Confira a permissão de guardar dados.'))
  body.replaceChildren(wrap, bar)
}
// What to ask, who receives and the button that says it.
function sendControls(R) {
  const mode = el('select', 'target'), select = el('select', 'target'), note = el('span', 'to')
  mode.setAttribute('aria-label', 'O que pedir ao agente')
  for (const each of M.MODES) { const option = el('option', '', each.label); option.value = each.key; mode.append(option) }
  mode.value = S.prefs.mode
  mode.title = 'Só perguntar: o agente responde na conversa dele e não altera arquivos.'
  mode.addEventListener('change', () => { const value = mode.value; void syncPrefs(prefs => { prefs.mode = value }) })
  // The followed folder as the host last said it: while the two disagree, nobody is taken for its agent.
  const settled = S.target === undefined || S.target === S.targets.bound
  const owner = settled ? M.ownerAgent(S.targets, S.agents) : null
  const picked = S.picked.get(R.id) || (S.prefs.picks.has(R.id) ? { label: S.prefs.picks.get(R.id) } : null)
  let agent = M.pickAgent(S.agents, owner, picked, !settled || S.targets.bound)
  select.setAttribute('aria-label', 'Quem recebe')
  const none = el('option', '', 'Escolha o agente…'); none.value = ''; none.disabled = true
  select.append(none)
  for (const each of S.agents) { const option = el('option', '', each.label + (each.state === 'idle' ? ' · ocioso' : each.state === 'busy' ? ' · ocupado' : '')); option.value = each.id; select.append(option) }
  const send = button('btn', '', () => void sendReview(agent))
  const show = () => {
    const said = M.recipientNote(agent, owner)
    select.value = agent ? agent.id : ''
    send.disabled = !agent; send.textContent = agent ? 'Enviar a ' + agent.label : 'Enviar'
    note.className = 'to ' + (said.warn ? 'warn' : 'mu'); note.textContent = said.text
  }
  select.addEventListener('change', () => {
    agent = S.agents.find(each => each.id === select.value) || null
    if (agent) { const label = agent.label; S.picked.set(R.id, { id: agent.id, label }); void syncPrefs(prefs => { prefs.picks.delete(R.id); prefs.picks.set(R.id, label) }) }
    show()
  })
  show()
  return [mode, select, send, note]
}
// Comentários on screen: what another card stored, and which comments are outdated.
async function openReview() {
  if (S.phase !== 'ok') return
  await syncReview(review(), false)
  if (S.phase !== 'ok') return
  await readStamps(); redrawReview()
}
function redrawReview() { render(); if (S.phase === 'ok' && S.tab === 'review') renderReview(true) }
async function loadAgents() {
  try {
    S.agents = await window.staticcore.agents.targets()
    S.agentsProblem = S.agents.length ? '' : 'Nenhum agente ligado. Ligue um card de agente a este card no canvas.'
  } catch (error) {
    S.agentsProblem = M.code(error) === 'component_permission_denied' ? 'Permita “Entregar a agentes” em Permissões.' : 'Não deu para listar os agentes ligados.'
  }
  redrawReview()
}
async function dropReview(entry) {
  const at = held.indexOf(entry)
  if (at < 0) return
  held.splice(at, 1)
  try { await window.staticcore.unexpose(entry.key) } catch { /* gone with the instance */ }
}
// Read (the agent's message, or the person says so): its comments leave the list. The key stays exposed until another big
// review needs the room.
function finishRead(entry) {
  entry.read = true
  entry.review.comments = entry.review.comments.filter(each => !entry.ids.has(each.id))
  S.reviewNote = 'Revisão lida por ' + entry.label + '.'
  void saveReview(entry.review)
  redrawReview()
}
async function takeBack(entry) {
  tag(entry, null)
  const dropped = dropReview(entry)
  S.reviewNote = ''
  void saveReview(entry.review)
  redrawReview()
  await dropped
}
// Writes on the comments of a review who it was delivered to, so a card that reloads can still say it (or null: clears it).
function tag(entry, label) {
  entry.review.comments = entry.review.comments.map(each => {
    if (!entry.ids.has(each.id)) return each
    const { sentTo, sentKey, ...rest } = each
    return { ...rest, at: Date.now(), ...(label === null ? {} : { sentTo: label, ...(entry.reader ? { sentKey: entry.key } : {}) }) }
  })
}
// The message {op: 'read'}: only the agent it was sent to counts (by the card's name; the host gives nothing else in common).
// Returns the error code, or '' when taken.
function reviewRead(key, name) {
  const entry = held.find(each => each.key === key)
  if (entry) {
    if (!M.isReader(entry.reader, name)) return 'git_not_recipient'
    if (entry.read) return ''
    // Its receipt has not come yet: settle finishes.
    if (S.sent && S.sent.held === entry) entry.early = true
    else finishRead(entry)
    return ''
  }
  // Read before this card reloaded: the comments kept the key.
  for (const R of reviews.values()) {
    const mine = R.comments.filter(each => each.sentKey === key)
    if (!mine.length) continue
    if (!M.isReader(mine[0].sentTo, name)) return 'git_not_recipient'
    if (S.sent && mine.some(each => S.sent.ids.has(each.id))) return 'git_busy'
    // The one being edited stays: what is typed in it was never sent.
    R.comments = R.comments.filter(each => each.sentKey !== key || (S.edit && S.edit.id === each.id))
    void saveReview(R); redrawReview()
    return ''
  }
  return 'git_unknown_review'
}
// The request on its way ended: what could not be stored meanwhile is stored now.
function release(R) {
  S.sent = null
  for (const each of reviews.values()) if (each === R || each.late) { each.late = false; void saveReview(each) }
}
async function sendReview(target) {
  if (S.sent || !target) return
  if (S.edit) { S.reviewNote = 'Salve ou cancele a edição antes de enviar.'; return redrawReview() }
  const R = review(), mode = S.prefs.mode
  const sent = S.sent = { requestId: null, label: target.label, ids: new Set(sendable(R).map(each => each.id)), review: R, held: null }
  S.reviewNote = 'Enviando…'
  redrawReview()
  const stop = note => { release(R); S.reviewNote = note; redrawReview() }
  try {
    // A choice still being stored would void the approval (§22).
    await prefsQueue
    await syncReview(R, false)
    if (!S.status || review() !== R) throw new Error('component_document_changed')
    await readStamps()
    if (!S.status || review() !== R) throw new Error('component_document_changed')
    const comments = sendable(R)
    sent.ids = new Set(comments.map(each => each.id))
    if (!comments.length) return stop('')
    let text = M.reviewInline(S.status, comments, S.stamps, mode)
    if (!text) {
      const value = M.reviewValue(S.status, comments, new Date().toISOString(), S.stamps, mode)
      if (!value) return stop('Comentários demais para um pedido só: encurte ou remova alguns.')
      // Only a review already read gives its room; one still to be read is never dropped for another.
      const old = held.length >= M.MAX_REVIEWS ? held.find(each => each.read) : null
      if (held.length >= M.MAX_REVIEWS && !old) return stop('Já há ' + held.length + ' revisões grandes esperando leitura. Antes de enviar outra, marque uma como lida ou volte uma à lista. Uma revisão curta cabe na mensagem e pode ir agora.')
      if (old) await dropReview(old)
      const key = 'review.' + Date.now().toString(36)
      const entry = sent.held = { key, label: target.label, reader: M.readerOf(S.agents, target.label), branch: M.branchText(S.status), count: comments.length, ids: sent.ids, review: R, state: 'sending', read: false, early: false }
      held.push(entry)
      if ((await window.staticcore.expose(key, value)).dropped) throw new Error('component_limit_exceeded')
      text = M.reviewText(key, comments.length, mode)
    }
    const receipt = await window.staticcore.agents.dispatch(target.id, text)
    sent.requestId = receipt.requestId
    settle([receipt])
    void watchExpiry(sent)
  } catch (error) {
    if (sent.held) void dropReview(sent.held)
    release(R)
    S.reviewNote = M.code(error) === 'component_permission_denied' ? 'Permita “Entregar a agentes” em Permissões.' : M.code(error) === 'component_not_connected' ? 'Esse agente não está mais ligado a este card.' : 'Não deu para enviar; os comentários continuam aqui.'
    void loadAgents()
  }
}
// An approval expires after 5 min, but the host only notices when asked: without this the list could wait forever.
async function watchExpiry(sent) {
  await sleep(301000)
  while (S.sent === sent) {
    try { settle(await window.staticcore.actions.receipts()) } catch { /* asked again below */ }
    await sleep(30000)
  }
}
// The host's receipts: the comments sent leave the list when the message that carries them was delivered; those of a big
// review, only when it was read.
function settle(receipts) {
  const sent = S.sent, receipt = sent && Array.isArray(receipts) && receipts.find(each => each && each.requestId === sent.requestId)
  if (!receipt) return
  const entry = sent.held, outcome = M.reviewOutcome(receipt, sent.label, !!entry)
  if (outcome.step === 'wait' && outcome.text === S.reviewNote) return
  S.reviewNote = outcome.text
  if (outcome.step === 'wait') return redrawReview()
  if (!entry) { if (outcome.step === 'sent') sent.review.comments = sent.review.comments.filter(each => !sent.ids.has(each.id)) }
  // An uncertain delivery may have arrived: its review stays readable too.
  else if (outcome.step === 'sent' || receipt.state === 'uncertain') { entry.state = outcome.step === 'sent' ? 'delivered' : 'uncertain'; tag(entry, entry.label) }
  else void dropReview(entry)
  release(sent.review)
  if (entry && entry.early && held.includes(entry)) return finishRead(entry)
  redrawReview()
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
    const result = M.parseLog(await api.log(more && L.next ? { limit: PAGE, cursor: L.next } : { limit: PAGE }))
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
    const result = M.parseCommitFiles(await api.diff({ commit: hash }))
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
    const diff = M.parseDiff(await api.diff({ commit: open.hash, id: entry.id }))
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
  $('sync').title = ok ? M.hintText(M.syncHint(S.status)) : ''
  $('op').title = ok ? M.hintText(M.operationHint(S.status)) : ''
  const hint = ok ? M.headerHint(S.status) : ''
  $('hint').hidden = !hint; $('hint').textContent = hint; $('hint').className = 'hint' + (ok && S.status.operation ? ' op' : '')
  const op = ok ? M.operationText(S.status) : ''
  $('op').hidden = !op; $('op').textContent = op
  $('status').textContent = statusText()
  $('refresh').disabled = S.inFlight || S.phase === 'bridge'
  const root = $('root')
  root.hidden = !ok; root.textContent = ok ? S.status.root + (S.status.linked ? ' (worktree ligada)' : '') + (S.targets.bound ? ' · pasta do card ligado' : '') : ''
  root.title = ok ? S.status.root : ''
  $('tabs').hidden = !ok
  for (const tab of TABS) $('tab-' + tab).setAttribute('aria-selected', String(S.tab === tab))
  $('n-review').textContent = ok && review().comments.length ? String(review().comments.length) : ''
  renderScope()
  $('n-changes').textContent = ok && M.totalCount(S.status) ? String(M.totalCount(S.status)) : ''
  $('foot-left').textContent = S.sampledAt && ok ? 'atualizado ' + M.ago(S.sampledAt, Date.now()) + (S.status.truncated ? ' · lista cortada pelo limite' : '') : ''
  $('note').textContent = S.note
  const live = $('watch')
  live.hidden = !ok; live.textContent = S.watching ? 'ao vivo' : 'atualizar manual'
  live.title = S.watching ? 'O app vigia o repositório e relê quando muda.' : 'Sem vigia ao vivo: use Atualizar.'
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
  if (S.tab === 'review') { changes = null; renderReview(); return }
  if (S.scope === 'work' && !M.totalCount(S.status)) {
    changes = null
    if (body.dataset.view !== 'clean') { body.replaceChildren(el('div', 'msg', 'Nada a commitar: a árvore de trabalho está limpa.')); body.dataset.view = 'clean' }
    return
  }
  renderChanges()
}
const TABS = ['changes', 'log', 'review']
function setTab(tab) { if (S.tab === tab) return; S.tab = tab; render(); if (tab === 'review') { void loadAgents(); void openReview() } }

function bind() {
  $('refresh').addEventListener('click', () => void refresh('user'))
  $('tab-changes').addEventListener('click', () => setTab('changes'))
  $('tab-log').addEventListener('click', () => setTab('log'))
  $('tab-review').addEventListener('click', () => setTab('review'))
  $('scope-kind').addEventListener('change', event => setScope(event.target.value))
  $('scope-base').addEventListener('change', event => setScope('base', event.target.value))
  // Arrow keys move between the tabs.
  $('tabs').addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    setTab(TABS[(TABS.indexOf(S.tab) + (event.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length])
    $('tab-' + S.tab).focus()
  })
  $('target').addEventListener('change', event => void choose(event.target.value))
  // Without the host's watch, coming back to the window re-reads; with it, the revision event does.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || S.phase === 'bridge' || !window.staticcore) return
    if (!S.watching && Date.now() - subscribedAt > 2000) subscribe()
    if (!S.watching && (!S.sampledAt || Date.now() - S.sampledAt > REVISIT_MS)) void refresh('visible')
  })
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
    try { window.staticcore.on('actions', settle); window.staticcore.on('readers', () => { if (S.tab === 'review') void loadAgents() }) } catch { /* older host */ }
    subscribe()
    void refresh('start')
    // Waiting for a permission: look again now and then; only the clock text moves otherwise. Not watching: asking for
    // the 'git' event again is how the host tries the watch again.
    setInterval(() => {
      if (!S.watching && S.phase !== 'bridge' && Date.now() - subscribedAt > RESUBSCRIBE_MS) subscribe()
      if (S.phase === 'denied' && !S.inFlight) void refresh('denied')
      else if (S.phase === 'ok' && !S.inFlight) $('foot-left').textContent = 'atualizado ' + M.ago(S.sampledAt, Date.now()) + (S.status.truncated ? ' · lista cortada pelo limite' : '')
    }, 5000)
  }, 50)
})
