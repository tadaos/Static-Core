// Tarefas (factory component, §6.4): a short list the person writes and the agents connected to the card can work
// through. Agents read it (expose: status, tasks, next, requests) and write to it only by the messages in component.json;
// removing is the person's alone. Names, texts and notes of agents are untrusted data and go in by textContent only.
// The list is kept with storage, for this project. Without the Armazenamento permission everything still works on screen
// and the card says it is not being kept. The rules are in model.js.
const M = globalThis.TasksModel
const KEY = 'tasks', SAVE_MS = 250, RETRY_MS = 5000, APPROVAL_MS = 301000
const $ = id => document.getElementById(id)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const S = {
  tasks: [], base: [], // base: what storage held when last read or written (see merge in the model)
  storage: 'unknown', // unknown | ok | denied | error
  ready: false, filter: 'all', readers: null, notice: '',
  open: null, // the task with its actions showing
  edit: null, // { id, field: 'text' | 'note' }
  hand: null, // { id, targets, problem }: Entregar a… open on a task
  confirm: null, confirmTimer: 0, // 'remove:<id>' or { clear: ids }, waiting for the second click
  sent: new Map() // task id → { requestId, label, at, held, final, text }
}

// ---- What agents read -------------------------------------------------------------------------------------------------
// One writer: the latest value per key wins, one call at a time with a short gap (the host takes 20 updates a second).
const wanted = new Map()
let pumping = false
function publish(key, value) { wanted.set(key, value); void pump() }
async function pump() {
  if (pumping || !S.ready) return
  pumping = true
  try {
    let tries = 0
    while (wanted.size) {
      const [key, value] = wanted.entries().next().value
      wanted.delete(key)
      try { await window.staticcore.expose(key, value); tries = 0 } catch (error) {
        if (M.code(error) === 'component_limit_exceeded' && ++tries < 6) { if (!wanted.has(key)) wanted.set(key, value); await sleep(1000) }
      }
      await sleep(60)
    }
  } finally { pumping = false }
}
function publishList() {
  publish('status', M.statusValue(S.tasks, S.storage))
  publish('tasks', M.tasksValue(S.tasks))
  publish('next', M.nextValue(S.tasks))
}

// ---- Storage ------------------------------------------------------------------------------------------------------------
async function readStored() {
  for (let attempt = 0; ; attempt++) {
    const raw = await window.staticcore.storage.get(KEY)
    if (Array.isArray(raw)) return { tasks: M.parseTasks(raw), parts: [] }
    const parts = M.partKeys(raw), rest = []
    for (const key of parts) rest.push(await window.staticcore.storage.get(key))
    // A part missing: another card rewrote the list between the two reads. Read again.
    if (rest.some(each => !Array.isArray(each)) && attempt < 3) { await sleep(200); continue }
    return { tasks: M.parseTasks({ tasks: [...(raw && Array.isArray(raw.tasks) ? raw.tasks : []), ...rest.flatMap(each => Array.isArray(each) ? each : [])] }), parts }
  }
}
async function writeStored(tasks, oldParts) {
  const { head, parts } = M.pack(tasks, Date.now().toString(36) + M.newId([]))
  const written = []
  try {
    for (const each of parts) { written.push(each.key); await window.staticcore.storage.set(each.key, each.value) }
    await window.staticcore.storage.set(KEY, head)
  } catch (error) {
    // Parts nobody points at would only eat the quota. An uncertain write keeps them: the head may be in place.
    if (!error.mayHaveActed) for (const key of written) await window.staticcore.storage.remove(key).catch(() => {})
    throw error
  }
  for (const key of oldParts) await window.staticcore.storage.remove(key).catch(() => {})
}
// A storage write voids an approval the person is looking at (§22), so nothing is written while a request waits for it;
// settle() writes afterwards.
let handing = 0
const held = () => handing > 0 || [...S.sent.values()].some(each => each.held)
let syncing = null, again = false, saveTimer = 0
// Reads, merges what another Tarefas card of the project may have written, and writes when there is a difference.
function sync() {
  if (syncing) { again = true; return syncing }
  syncing = (async () => {
    do {
      again = false
      try {
        const stored = await readStored()
        const merged = M.merge(S.base, stored.tasks, S.tasks)
        S.base = stored.tasks
        if (JSON.stringify(merged) !== JSON.stringify(S.tasks)) { S.tasks = merged; publishList() }
        if (!held() && JSON.stringify(merged) !== JSON.stringify(stored.tasks)) {
          await writeStored(merged, stored.parts)
          S.base = merged
        }
        setStorage('ok')
      } catch (error) {
        setStorage(M.code(error) === 'component_permission_denied' ? 'denied' : 'error')
        break
      }
      render()
    } while (again)
    syncing = null
    render()
  })()
  return syncing
}
function setStorage(value) {
  if (S.storage === value) return
  S.storage = value
  publish('status', M.statusValue(S.tasks, S.storage))
}
// The person's change is written right away; those of agents, which come in bursts, together.
function save(delay) {
  if (syncing) { again = true; return }
  if (delay && saveTimer) return
  clearTimeout(saveTimer)
  saveTimer = 0
  if (!delay) return void sync()
  saveTimer = setTimeout(() => { saveTimer = 0; void sync() }, delay)
}
function commit(tasks, delay = 0, focus) {
  S.notice = ''
  if (tasks !== S.tasks) { S.tasks = tasks; publishList(); save(delay) }
  render(focus)
}

// ---- Messages of agents -------------------------------------------------------------------------------------------------
let requests = []
function onMessage(envelope) {
  const from = envelope && envelope.from || {}, name = M.cut(M.cleanText(String(from.name || '')), 80)
  // "você" is how the list names the person: no agent signs with it.
  const by = !name || name.toLowerCase() === M.ME ? 'agente' : name
  const parsed = M.parseRequest(envelope && envelope.payload)
  const result = parsed.request ? M.apply(S.tasks, parsed.request, { id: M.agentId(from.agentId), name: by }, Date.now(), M.newId(S.tasks)) : { code: parsed.code, id: null }
  const why = result.code ? M.refusal(result.code) : ''
  if (result.tasks) commit(result.tasks, SAVE_MS)
  requests = [{
    requestId: String(envelope && envelope.id || '').slice(0, 64), agent: by, op: parsed.request ? parsed.request.op : 'invalid', id: result.id,
    state: result.code ? 'error' : 'done', ...(result.code ? { code: result.code } : {}), ...(why ? { message: why } : {}), at: new Date().toISOString()
  }, ...requests].slice(0, M.MAX_REQUESTS)
  // After the list: who reads the answer finds the list already changed.
  publish('requests', M.requestsValue(requests))
}

// ---- Entregar a… ----------------------------------------------------------------------------------------------------------
async function openHand(id) {
  if (S.hand && S.hand.id === id) { S.hand = null; return render() }
  const hand = S.hand = { id, targets: null, problem: '' }
  render()
  try {
    hand.targets = await window.staticcore.agents.targets()
    if (!hand.targets.length) hand.problem = 'Nenhum agente ligado. Conecte este card a um card de agente.'
  } catch (error) {
    hand.problem = M.code(error) === 'component_permission_denied' ? 'Permita “Entregar a agentes” em Permissões, no card.' : 'Não deu para listar os agentes ligados.'
  }
  render()
}
async function handTo(id, target) {
  const task = M.find(S.tasks, id)
  if (!task || handing) return
  S.hand = null
  const entry = { requestId: null, label: target.label, at: Date.now(), held: false, final: false, text: 'Enviando a ' + target.label + '…' }
  S.sent.set(id, entry)
  render({ id, act: 'more' })
  handing++
  try {
    // A write already on its way ends first (see held); from here on none starts.
    if (syncing) await syncing
    const receipt = await window.staticcore.agents.dispatch(target.id, M.dispatchText(task))
    entry.requestId = receipt.requestId
    settle([receipt])
  } catch (error) {
    entry.final = true
    entry.text = M.code(error) === 'component_permission_denied' ? 'Permita “Entregar a agentes” em Permissões, no card.'
      : M.code(error) === 'component_not_connected' ? target.label + ' não está mais ligado a este card.' : 'Não deu para enviar a ' + target.label + '.'
  }
  handing--
  save(0)
  render()
}
function settle(receipts) {
  if (!Array.isArray(receipts)) return
  let released = false
  for (const entry of S.sent.values()) {
    const receipt = entry.requestId && !entry.final && receipts.find(each => each && each.requestId === entry.requestId)
    if (!receipt) continue
    const was = entry.held
    Object.assign(entry, M.dispatchOutcome(receipt, entry.label))
    if (was && !entry.held) released = true
  }
  if (released) save(0)
  render()
}

// ---- Drawing --------------------------------------------------------------------------------------------------------------
const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
// act names the control inside its task, to give the focus back when the task is drawn again.
function button(text, act, label, run, className) {
  const node = el('button', className, text)
  node.type = 'button'
  node.dataset.act = act
  if (label) node.setAttribute('aria-label', label)
  node.addEventListener('click', run)
  return node
}
const STATE_LABELS = { todo: ['○', 'A fazer'], doing: ['◐', 'Fazendo'], done: ['✓', 'Feita'] }
function stateControl(task) {
  const group = el('div', 'states')
  group.setAttribute('role', 'radiogroup')
  group.setAttribute('aria-label', 'Estado de ' + task.text)
  for (const state of M.STATES) {
    const [glyph, name] = STATE_LABELS[state]
    const label = el('label', state), input = el('input'), mark = el('span', '', glyph)
    input.type = 'radio'; input.name = 'state-' + task.id; input.checked = task.state === state
    input.dataset.act = 'state-' + state
    input.setAttribute('aria-label', name)
    input.addEventListener('change', () => commit(M.setState(S.tasks, task.id, state, M.ME, Date.now()), 0, { id: task.id, act: 'state-' + state }))
    mark.setAttribute('aria-hidden', 'true')
    label.title = name
    label.append(input, mark)
    group.append(label)
  }
  return group
}
function editor(task) {
  const { field } = S.edit, isText = field === 'text'
  const form = el('form', 'edit'), input = el(isText ? 'input' : 'textarea')
  if (isText) input.type = 'text'
  else input.rows = 3
  input.maxLength = isText ? M.TEXT : M.NOTE
  input.value = task[field]
  input.dataset.act = 'input'
  input.setAttribute('aria-label', isText ? 'Texto da tarefa' : 'Nota de ' + task.text)
  const close = () => { S.edit = null }
  const done = event => {
    if (event) event.preventDefault()
    const value = isText ? M.cleanText(input.value) : M.cleanNote(input.value)
    if (isText && !value) return input.focus()
    const current = M.find(S.tasks, task.id)
    close()
    const focus = { id: task.id, act: 'more' }
    if (!current || current[field] === value) return render(focus)
    commit((isText ? M.setText : M.setNote)(S.tasks, task.id, value, Date.now()), 0, focus)
  }
  form.addEventListener('submit', done)
  form.addEventListener('keydown', event => {
    if (event.isComposing) return
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); render({ id: task.id, act: 'more' }) }
    else if (event.key === 'Enter' && (event.ctrlKey || isText)) done(event)
  })
  // No submit in the sandboxed iframe (no allow-forms): the button saves by its click.
  const buttons = el('div', 'acts'), submit = el('button', '', 'Salvar')
  submit.type = 'button'
  submit.addEventListener('click', done)
  buttons.append(submit, button('Cancelar', 'cancel', '', () => { close(); render({ id: task.id, act: 'more' }) }))
  form.append(input, buttons)
  return form
}
function actions(task, place) {
  const row = el('div', 'acts'), name = task.text
  const edit = field => () => { S.edit = { id: task.id, field }; render({ id: task.id, act: 'input' }) }
  const up = button('↑', 'up', 'Subir ' + name, () => commit(M.move(S.tasks, task.id, -1, S.filter), 0, { id: task.id, act: 'up' }))
  const down = button('↓', 'down', 'Descer ' + name, () => commit(M.move(S.tasks, task.id, 1, S.filter), 0, { id: task.id, act: 'down' }))
  up.disabled = place.first; down.disabled = place.last
  const sure = S.confirm === 'remove:' + task.id
  row.append(
    button('Editar', 'edit', 'Editar ' + name, edit('text')), button(task.note ? 'Editar nota' : 'Anotar', 'note', (task.note ? 'Editar a nota de ' : 'Anotar em ') + name, edit('note')), up, down,
    button(sure ? 'Confirmar remoção' : 'Remover', 'remove', (sure ? 'Confirmar a remoção de ' : 'Remover ') + name, () => {
      if (S.confirm !== 'remove:' + task.id) return ask('remove:' + task.id)
      S.confirm = null
      commit(S.tasks.filter(each => each.id !== task.id))
    }, sure ? 'danger' : ''))
  return row
}
function handPanel() {
  const box = el('div', 'hand')
  if (S.hand.problem) box.append(el('p', 'meta', S.hand.problem))
  else if (!S.hand.targets) box.append(el('p', 'meta', 'Procurando agentes ligados…'))
  else {
    const row = el('div', 'acts'), id = S.hand.id
    row.setAttribute('role', 'group')
    row.setAttribute('aria-label', 'Escolha o agente')
    for (const [index, target] of S.hand.targets.entries()) {
      row.append(button(target.label + (target.state === 'busy' ? ' (ocupado)' : ''), 'target-' + index, 'Entregar a ' + target.label + (target.state === 'busy' ? ', ocupado' : ''), () => void handTo(id, target)))
    }
    box.append(row)
  }
  return box
}
function draw(task, place) {
  const item = el('li')
  item.dataset.id = task.id
  item.dataset.state = task.state
  if (S.edit && S.edit.id === task.id) { item.append(editor(task)); return item }
  const row = el('div', 'row'), open = S.open === task.id
  const more = button('⋯', 'more', 'Ações de ' + task.text, () => { S.open = open ? null : task.id; S.confirm = null; render({ id: task.id, act: 'more' }) }, 'more')
  more.setAttribute('aria-expanded', String(open))
  row.append(stateControl(task), el('span', 'text', task.text), more)
  item.append(row)
  if (task.note) item.append(el('p', 'note', task.note))
  const by = M.changedBy(task, Date.now()), standing = M.standing(task, Date.now()), sent = S.sent.get(task.id)
  if (by) item.append(el('p', 'meta', by))
  if (standing) item.append(el('p', 'meta standing', standing))
  if (sent) item.append(el('p', 'meta sent', sent.text))
  if (open) item.append(actions(task, place))
  // With no agent connected there is nobody to hand to; an older host that cannot count still offers it.
  if (task.state !== 'done' && S.readers !== 0 && !(sent && !sent.final)) {
    const expanded = !!S.hand && S.hand.id === task.id
    const hand = button('Entregar a…', 'hand', 'Entregar a um agente: ' + task.text, () => void openHand(task.id), 'give')
    hand.setAttribute('aria-expanded', String(expanded))
    item.append(hand)
    if (expanded) item.append(handPanel())
  }
  return item
}
// A task is drawn again only when something of it changed, and never while it is being edited: a message of an agent
// must not take the text the person is typing.
const drawn = new Map() // id → { node, sign }
function render(focus) {
  // What became of a request matters until the task moves on; one still on its way is kept, for held() and settle().
  for (const [id, entry] of S.sent) if (entry.final && M.find(S.tasks, id)?.state !== 'todo') S.sent.delete(id)
  if (S.edit && !M.find(S.tasks, S.edit.id)) S.edit = null
  if (S.hand && !M.find(S.tasks, S.hand.id)) S.hand = null
  const list = $('list'), active = document.activeElement, activeItem = active && active !== list && list.contains(active) ? active.closest('li') : null
  const editing = task => !!S.edit && S.edit.id === task.id
  const shown = S.tasks.filter(task => M.matches(task, S.filter) || editing(task))
  const was = activeItem ? { id: activeItem.dataset.id, act: active.dataset.act, at: [...list.children].indexOf(activeItem) } : null
  const ids = new Set(shown.map(task => task.id))
  for (const [id, each] of drawn) if (!ids.has(id)) { each.node.remove(); drawn.delete(id) }
  let cursor = list.firstChild
  shown.forEach((task, index) => {
    const place = { first: index === 0, last: index === shown.length - 1 }, open = S.open === task.id
    const sign = editing(task) ? 'edit:' + S.edit.field : JSON.stringify([task, open && [place, S.confirm === 'remove:' + task.id], S.hand && S.hand.id === task.id && S.hand, S.sent.get(task.id), S.readers === 0])
    let each = drawn.get(task.id)
    if (!each || each.sign !== sign) {
      const node = draw(task, place)
      if (each) { if (cursor === each.node) cursor = node; each.node.replaceWith(node) }
      drawn.set(task.id, each = { node, sign })
    }
    if (cursor === each.node) cursor = cursor.nextSibling
    else list.insertBefore(each.node, cursor)
  })
  drawChrome(shown.length)
  restoreFocus(focus, was)
}
function restoreFocus(focus, was) {
  const target = focus || was
  // Redrawn by an agent's message while the person is in another card: taking the focus back would steal it from there.
  if (!target || (!focus && (!document.hasFocus() || $('list').contains(document.activeElement)))) return
  const each = drawn.get(target.id), enabled = act => each.node.querySelector(`[data-act="${act}"]:not(:disabled)`)
  if (each) {
    // The arrow that reached the end is disabled now: the other one, then the task's own button.
    const node = enabled(target.act) || (target.act && target.act.startsWith('state-') && each.node.querySelector('input:checked')) || enabled(target.act === 'up' ? 'down' : 'up') || enabled('more') || enabled('input')
    if (node && node !== document.activeElement) { node.focus(); if (focus && focus.act === 'input') node.select() }
    return
  }
  // The task left the list (removed, or out of the filter): the one that took its place.
  const items = $('list').children, near = items[Math.min(was ? was.at : 0, items.length - 1)]
  const next = near && near.querySelector('[data-act="more"]')
  ;(next || $('text')).focus()
}
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text } // a live region speaks on every write
function drawChrome(shown) {
  const count = M.counts(S.tasks), loaded = S.ready
  $('bar').hidden = !count.total
  $('empty').hidden = !loaded || count.total > 0
  $('none').hidden = !count.total || shown > 0
  for (const node of $('filters').children) node.setAttribute('aria-pressed', String(node.dataset.filter === S.filter))
  const sure = !!S.confirm && !!S.confirm.clear
  $('clear').hidden = !count.done
  $('clear').classList.toggle('danger', sure)
  setText($('clear'), sure ? 'Confirmar: apagar ' + S.confirm.clear.length : 'Limpar feitas')
  if (loaded) setText($('state'), S.notice || M.summary(S.tasks, S.readers))
  const problem = S.storage === 'denied' ? 'A lista não está sendo guardada. Permita Armazenamento em Permissões, no card.' : S.storage === 'error' ? 'Não foi possível guardar a lista agora.' : ''
  $('problem').hidden = !problem
  setText($('problem-text'), problem)
}
// The first click asks, the second within 4 s does it.
function ask(what) {
  S.confirm = what
  clearTimeout(S.confirmTimer)
  S.confirmTimer = setTimeout(() => { S.confirm = null; render() }, 4000)
  render()
}

function bind() {
  // The card's iframe is sandboxed without allow-forms: a submit never reaches the page, so the button and Enter add.
  const add = event => {
    event.preventDefault()
    const text = M.cut(M.cleanText($('text').value), M.TEXT)
    if (!text) return
    if (S.tasks.length >= M.MAX_TASKS) { S.notice = 'A lista está cheia (' + M.MAX_TASKS + '). Limpe as feitas para continuar.'; return render() }
    $('text').value = ''
    if (S.filter === 'done') S.filter = 'all'
    commit(M.add(S.tasks, M.newId(S.tasks), text, Date.now()))
  }
  $('add').addEventListener('submit', add)
  $('add-button').addEventListener('click', add)
  $('text').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) add(event) })
  $('filters').addEventListener('click', event => {
    const chosen = event.target.closest('[data-filter]')
    if (chosen) { S.filter = chosen.dataset.filter; render() }
  })
  $('clear').addEventListener('click', () => {
    if (!S.confirm || !S.confirm.clear) return ask({ clear: S.tasks.filter(each => each.state === 'done').map(each => each.id) })
    // Only what was done at the first click: an agent may have finished another one since.
    const ids = new Set(S.confirm.clear)
    S.confirm = null
    commit(S.tasks.filter(each => each.state !== 'done' || !ids.has(each.id)))
    $('text').focus()
  })
  $('retry').addEventListener('click', () => void sync())
  // Another Tarefas card may have changed the list; and what waits for its timer is written before the window goes.
  document.addEventListener('visibilitychange', () => { if (S.ready) save(0) })
}
async function loadReaders() {
  try { S.readers = (await window.staticcore.readers.get()).count } catch { S.readers = null }
  render()
}
let askedAt = 0
function tick() {
  if (S.storage !== 'ok') void sync()
  // Only the words change: drawing the task again could take a click or the focus away.
  for (const task of S.tasks) {
    const node = task.state === 'doing' && drawn.get(task.id)?.node.querySelector('.standing')
    if (node) setText(node, M.standing(task, Date.now()))
  }
  // An approval expires after 5 min, but the host only notices when asked.
  const now = Date.now()
  if (now - askedAt > 30000 && [...S.sent.values()].some(each => each.requestId && !each.final && now - each.at > APPROVAL_MS)) {
    askedAt = now
    window.staticcore.actions.receipts().then(settle, () => {})
  }
}
async function start() {
  await sync()
  S.ready = true
  publishList()
  publish('requests', M.requestsValue(requests))
  // Only now: a message before the list was read would answer about a list that is not there.
  window.staticcore.on('message', onMessage)
  window.staticcore.on('actions', settle)
  window.staticcore.on('readers', () => void loadReaders())
  await loadReaders()
  setInterval(tick, RETRY_MS)
}
addEventListener('keydown', event => { if (event.key === 'Escape' && window.staticcore) window.staticcore.escape() })
addEventListener('DOMContentLoaded', () => {
  bind()
  const waiting = setInterval(() => {
    if (!window.staticcore) return
    clearInterval(waiting)
    void start()
  }, 50)
})
