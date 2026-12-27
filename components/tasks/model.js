// Tarefas (factory component): the pure rules, no DOM. Loaded before tasks.js and tested in
// src/main/components/tasks-model.test.ts. A task is { id, text, state, note, by, owner, createdAt, stateAt, updatedAt }
// and is never changed in place: every operation returns a new list. What agents write is untrusted data; tasks.js draws
// it with textContent. `by` is a name to show; `owner` is the agentId (one per conversation) of the agent that is doing
// it or did it, '' when that is the person, when nobody is, or when it was stored before owners existed.
;(() => {
  const STATES = ['todo', 'doing', 'done'], ME = 'você'
  const MAX_TASKS = 200, TEXT = 200, NOTE = 500
  const ID = /^[a-z0-9]{1,16}$/
  // Host limits (§13): 64 KiB a value, 256 KiB an instance. A storage value also holds 64 KiB, so a long list goes in parts.
  const BUDGET = { tasks: 60000, requests: 8192, part: 60000 }
  const MAX_REQUESTS = 40, DISPATCH_BYTES = 1024

  const size = text => new TextEncoder().encode(text).length
  const bytes = value => size(JSON.stringify(value))
  // Cuts by characters without leaving half of an emoji behind.
  const cut = (text, max) => text.length <= max ? text : text.slice(0, max).replace(/[\ud800-\udbff]$/, '')
  // Control characters and bidi overrides out: they could make a line read as something else.
  const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
  const cleanText = value => value.replace(BIDI, '').replace(/[\s\x00-\x1f\x7f-\x9f]+/g, ' ').trim()
  const cleanNote = value => value.replace(BIDI, '').replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ' ').trim()
  const time = value => Number.isFinite(value) && value > 0 ? value : 0
  const agentId = value => typeof value === 'string' && /^[\x21-\x7e]{1,64}$/.test(value) ? value : ''

  // ---- Stored list ----------------------------------------------------------------------------------------------------
  // The first version stored [{ text, done }]. Its ids come from the position, so two cards that migrate the same list
  // agree on them.
  function parseTasks(raw) {
    const old = Array.isArray(raw), seen = new Set(), tasks = []
    for (const [index, each] of (old ? raw : Array.isArray(raw && raw.tasks) ? raw.tasks : []).entries()) {
      if (!each || typeof each !== 'object' || typeof each.text !== 'string') continue
      const text = cut(cleanText(each.text), TEXT), id = old ? 'm' + (index + 1) : each.id
      if (!text || typeof id !== 'string' || !ID.test(id) || seen.has(id)) continue
      seen.add(id)
      tasks.push({
        id, text, state: old ? (each.done === true ? 'done' : 'todo') : STATES.includes(each.state) ? each.state : 'todo',
        note: typeof each.note === 'string' ? cut(cleanNote(each.note), NOTE) : '', by: typeof each.by === 'string' ? cut(cleanText(each.by), 80) : '', owner: agentId(each.owner),
        createdAt: time(each.createdAt), stateAt: time(each.stateAt), updatedAt: time(each.updatedAt)
      })
    }
    return tasks
  }
  // One value while it fits. Past that, the rest goes in parts under fresh names and the head, written last, points at
  // them: a write cut in the middle leaves the previous list whole.
  function pack(tasks, stamp) {
    const chunks = [[]]
    let used = 0
    for (const task of tasks) {
      const cost = bytes(task) + 1
      if (used + cost > BUDGET.part && chunks[chunks.length - 1].length) { chunks.push([]); used = 0 }
      chunks[chunks.length - 1].push(task); used += cost
    }
    const parts = chunks.slice(1).map((each, index) => ({ key: 'tasks.' + stamp + '.' + (index + 1), value: each }))
    return { head: { v: 2, tasks: chunks[0], parts: parts.map(each => each.key) }, parts }
  }
  const partKeys = raw => (raw && !Array.isArray(raw) && Array.isArray(raw.parts) ? raw.parts : []).filter(key => typeof key === 'string' && /^tasks\.[a-z0-9]+\.\d+$/.test(key)).slice(0, 16)

  // Two cards of one project share the list. `base` is what this card last saw stored: a task gone from one side but
  // known in base was removed there; one not in base is new; one in both keeps the newest change.
  function merge(base, stored, mine) {
    const known = new Set(base.map(each => each.id)), theirs = new Map(stored.map(each => [each.id, each])), ours = new Map(mine.map(each => [each.id, each]))
    const pick = id => {
      const a = theirs.get(id), b = ours.get(id)
      if (a && b) return b.updatedAt >= a.updatedAt ? b : a
      return known.has(id) ? null : a || b
    }
    const order = tasks => tasks.filter(each => known.has(each.id) && ours.has(each.id)).map(each => each.id).join()
    const [first, second] = order(base) === order(mine) ? [stored, mine] : [mine, stored]
    return [...new Set([...first, ...second].map(each => each.id))].map(pick).filter(Boolean)
  }

  // ---- Operations -----------------------------------------------------------------------------------------------------
  const find = (tasks, id) => tasks.find(each => each.id === id)
  const patch = (tasks, id, change) => tasks.map(each => each.id === id ? { ...each, ...change } : each)
  const add = (tasks, id, text, now) => [...tasks, { id, text, state: 'todo', note: '', by: '', owner: '', createdAt: now, stateAt: now, updatedAt: now }]
  const setState = (tasks, id, state, by, now, owner = '') => patch(tasks, id, { state, by, owner, stateAt: now, updatedAt: now })
  const setText = (tasks, id, text, now) => patch(tasks, id, { text, updatedAt: now })
  const setNote = (tasks, id, note, now) => patch(tasks, id, { note, updatedAt: now })
  const matches = (task, filter) => filter === 'all' || (filter === 'done') === (task.state === 'done')
  // Up (-1) or down (1) past the nearest task the filter shows, so a click always moves something on screen.
  function move(tasks, id, step, filter) {
    const from = tasks.findIndex(each => each.id === id)
    let to = from + step
    while (from >= 0 && tasks[to] && !matches(tasks[to], filter)) to += step
    if (from < 0 || !tasks[to]) return tasks
    const next = tasks.filter(each => each.id !== id)
    next.splice(to, 0, tasks[from])
    return next
  }
  const newId = tasks => {
    for (;;) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => (byte % 36).toString(36)).join('')
      if (!find(tasks, id)) return id
    }
  }

  // ---- Messages of agents ---------------------------------------------------------------------------------------------
  const SHAPES = { add: ['op,text'], start: ['id,op'], done: ['id,op', 'id,note,op'], reopen: ['id,op'], note: ['id,note,op'] }
  // { request } or { code }: only the documented shapes, no extra key, nothing coerced.
  function parseRequest(payload) {
    const bad = { code: 'tasks_invalid_request' }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return bad
    const { op, id, text, note } = payload
    if (typeof op !== 'string' || !Object.hasOwn(SHAPES, op) || !SHAPES[op].includes(Object.keys(payload).sort().join(','))) return bad
    if (op === 'add') {
      if (typeof text !== 'string' || !cleanText(text)) return bad
      return text.length > TEXT ? { code: 'tasks_text_too_long' } : { request: { op, text: cleanText(text) } }
    }
    if (typeof id !== 'string' || !ID.test(id)) return bad
    if (!Object.hasOwn(payload, 'note')) return { request: { op, id } }
    if (typeof note !== 'string') return bad
    return note.length > NOTE ? { code: 'tasks_note_too_long' } : { request: { op, id, note: cleanNote(note) } }
  }
  // Is this task in progress with this agent? By id: conversations of one card share its name, and a card can be renamed.
  // A task stored without an owner goes by the name, and who matches becomes the owner in the same change; one the person
  // started has no owner either and matches no agent, as none signs "você".
  const holds = (task, from) => task.owner ? task.owner === from.id : task.by === from.name
  // { tasks, id } or { code, id }, for a message of the agent `from` { id, name }. Only who is doing a task changes it
  // while it is in progress: two agents that read the same `next` must not both take it, and one that lost the task must
  // not finish it for the next one.
  function apply(tasks, request, from, now, freshId) {
    const { op, id } = request
    if (op === 'add') return tasks.length >= MAX_TASKS ? { code: 'tasks_full', id: null } : { tasks: add(tasks, freshId, request.text, now), id: freshId }
    const task = find(tasks, id)
    if (!task) return { code: 'tasks_not_found', id }
    const doing = task.state === 'doing'
    if (doing && !holds(task, from)) return { code: op === 'start' ? 'tasks_already_started' : 'tasks_not_owner', id }
    if (op === 'note') return { tasks: setNote(doing ? patch(tasks, id, { owner: from.id }) : tasks, id, request.note, now), id }
    if (op === 'reopen') return { tasks: task.state === 'todo' ? tasks : setState(tasks, id, 'todo', from.name, now), id }
    if (task.state === 'done') return { code: 'tasks_already_done', id }
    if (op === 'start') {
      if (doing) return { tasks: task.owner ? tasks : patch(tasks, id, { owner: from.id, updatedAt: now }), id }
      return { tasks: setState(tasks, id, 'doing', from.name, now, from.id), id }
    }
    // To do but signed: it was given back, and may already be promised to another agent. A done that comes now can be a
    // late one of the round that was cancelled, so it takes a new start first.
    if (!doing && task.by) return { code: 'tasks_not_owner', id }
    const done = setState(tasks, id, 'done', from.name, now, from.id)
    return { tasks: request.note ? setNote(done, id, request.note, now) : done, id }
  }
  // What a refused agent reads beside the code, when the code alone does not say what to do next.
  const REFUSALS = {
    tasks_already_started: 'Outro agente, outra conversa ou a pessoa já está com esta tarefa. Não a faça: leia next de novo.',
    tasks_not_owner: 'Esta tarefa não está mais com você: foi devolvida à lista ou está com outro. Nada mudou. Não repita o pedido; leia tasks e só continue se a pessoa pedir e o seu start for aceito.'
  }
  const refusal = code => REFUSALS[code] || ''

  // ---- What agents read -----------------------------------------------------------------------------------------------
  const iso = at => at ? new Date(at).toISOString() : null
  const view = task => ({ id: task.id, text: task.text, state: task.state, ...(task.note ? { note: task.note } : {}), ...(task.by ? { by: task.by } : {}), changedAt: iso(task.updatedAt) })
  function counts(tasks) {
    const value = { todo: 0, doing: 0, done: 0, total: tasks.length }
    for (const each of tasks) value[each.state]++
    return value
  }
  const statusValue = (tasks, storage) => ({ source: 'tasks', counts: counts(tasks), limit: MAX_TASKS, storageGranted: storage === 'ok' ? true : storage === 'denied' ? false : null })
  // What does not fit is left out, done tasks first; the ones kept stay in the list's order.
  function tasksValue(tasks) {
    const kept = new Set()
    let used = 200
    for (const each of [...tasks.filter(task => task.state !== 'done'), ...tasks.filter(task => task.state === 'done')]) {
      used += bytes(view(each)) + 1
      if (used > BUDGET.tasks) break
      kept.add(each.id)
    }
    return { source: 'tasks', total: tasks.length, truncated: kept.size < tasks.length, tasks: tasks.filter(each => kept.has(each.id)).map(view) }
  }
  const nextValue = tasks => { const task = tasks.find(each => each.state === 'todo'); return task ? view(task) : null }
  // Each message by id, newest first, as many as fit.
  function requestsValue(items) {
    let value = { source: 'tasks', items }
    while (bytes(value) > BUDGET.requests && value.items.length > 1) value = { ...value, items: value.items.slice(0, -1) }
    return value
  }

  // ---- Entregar a… ----------------------------------------------------------------------------------------------------
  // The host takes one line of up to 1 KiB with no control or format character and shows it whole for approval.
  function dispatchText(task) {
    const tail = '" Use as ferramentas component_* com o card Tarefas (o nome dele está em component_list). Ao começar, envie com component_send, em data, {"op":"start","id":"' + task.id + '"}. Ao terminar, {"op":"done","id":"' + task.id + '","note":"<resultado em uma ou duas frases>"}. Confira a resposta na chave requests.'
    let text = task.text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu, ' ').trim()
    const lead = 'Faça esta tarefa da minha lista: "'
    while (size(lead + text + tail) > DISPATCH_BYTES) text = cut(text, text.length - 1)
    return lead + text + tail
  }
  // A receipt of the host in words. `held`: still waiting for the person; `final`: nothing else will come.
  function dispatchOutcome(receipt, label) {
    const state = receipt && receipt.state
    if (state === 'pending') return { held: true, final: false, text: 'Aprove na faixa do card para enviar a ' + label + '.' }
    if (state === 'sending') return { held: false, final: false, text: 'Na fila de ' + label + '.' }
    if (state === 'confirmed') return { held: false, final: true, text: 'Enviada a ' + label + '.' }
    if (state === 'uncertain') return { held: false, final: true, text: 'Entrega incerta a ' + label + ': confira no agente antes de enviar de novo.' }
    return { held: false, final: true, text: 'Não enviada a ' + label + (state === 'denied' && receipt.code === 'component_action_denied' ? ': você recusou.' : state === 'expired' ? ': a aprovação expirou.' : '.') }
  }

  // ---- Words ----------------------------------------------------------------------------------------------------------
  const plural = (count, one, many) => count + ' ' + (count === 1 ? one : many)
  function summary(tasks, readers) {
    const count = counts(tasks)
    if (!count.total) return 'Nenhuma tarefa.'
    return [plural(count.todo + count.doing, 'pendente', 'pendentes'), count.doing ? count.doing + ' em andamento' : '', plural(count.done, 'feita', 'feitas'), readers ? plural(readers, 'agente ligado', 'agentes ligados') : readers === 0 ? 'nenhum agente ligado' : ''].filter(Boolean).join(' · ')
  }
  // Who changed the state last, and when (the day only when it is not today).
  function changedBy(task, now) {
    if (!task.by) return ''
    const verb = { todo: 'Reaberta', doing: 'Iniciada', done: 'Feita' }[task.state]
    if (!task.stateAt) return verb + ' por ' + task.by
    const at = new Date(task.stateAt), p = n => String(n).padStart(2, '0')
    const day = at.toDateString() === new Date(now).toDateString() ? '' : p(at.getDate()) + '/' + p(at.getMonth() + 1) + ' '
    return verb + ' por ' + task.by + ' · ' + day + p(at.getHours()) + ':' + p(at.getMinutes())
  }
  // How long a task has been in progress, so one that was left behind shows.
  function standing(task, now) {
    if (task.state !== 'doing' || !task.stateAt) return ''
    const minutes = Math.floor(Math.max(0, now - task.stateAt) / 60000), hours = Math.floor(minutes / 60)
    return 'em andamento há ' + (minutes < 1 ? 'menos de 1 min' : hours < 1 ? minutes + ' min' : hours < 48 ? hours + ' h' : Math.floor(hours / 24) + ' dias')
  }
  const code = error => String(error && error.message || error).match(/component_[a-z_]+/)?.[0] || ''

  globalThis.TasksModel = Object.freeze({
    STATES, ME, MAX_TASKS, TEXT, NOTE, BUDGET, MAX_REQUESTS, DISPATCH_BYTES, bytes, cut, cleanText, cleanNote, parseTasks, pack, partKeys, merge, find, add, setState, setText, setNote,
    matches, move, newId, parseRequest, apply, refusal, agentId, counts, statusValue, tasksValue, nextValue, requestsValue, dispatchText, dispatchOutcome, summary, changedBy, standing, code
  })
})()
