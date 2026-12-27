// Receitas (factory component): ready-to-use requests the person fills in and hands to a linked agent. The built-in ones
// are data (recipes.js); the person's own ("Minhas") and the favorites are one storage value for this project. Without
// the Armazenamento permission the built-in ones still work and the state line says so.
// A delivery is approved by the person in the host's band. The band takes one short line, so the whole text is exposed
// under a key of its own (delivery.<id>, never rewritten) and the line points at it, like the Git card's comments.
// Agents read the index and may save a recipe by message. Their text goes in by textContent and .value only.
const M = globalThis.PromptsModel, BUILT_IN = globalThis.PromptRecipes
const KEY = 'library', RECEIPTS_MS = 30000, CONFIRM_MS = 5000, RETRY_MS = 5000
const $ = id => document.getElementById(id)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const S = {
  library: M.emptyLibrary(), saving: false, // saving: the storage answered, so Minhas and favorites can change
  problem: '', // why it did not: 'denied' or 'error'
  recipe: null, // the one open in the recipe view
  draft: null, // the one open in the editor: { id, by, from, fields: Map }
  values: new Map(), // recipe id → Map(field → text): only for this session
  agents: [], agentsDenied: false, delivering: false
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
const note = text => { $('note').textContent = text }
const randomId = size => [...crypto.getRandomValues(new Uint8Array(size))].map(byte => byte.toString(16).padStart(2, '0')).join('')
const recipes = () => [...S.library.recipes.map(M.shown), ...BUILT_IN]
const valuesOf = recipe => { if (!S.values.has(recipe.id)) S.values.set(recipe.id, new Map()); return S.values.get(recipe.id) }

// ---- What agents read -------------------------------------------------------------------------------------------------
// The latest value per key wins, one call at a time with a short gap (the host rate limits).
const wanted = new Map()
let pumping = false
function publish(key, value) { wanted.set(key, value); void pump() }
async function pump() {
  if (pumping) return
  pumping = true
  let failures = 0
  while (wanted.size) {
    const [key, value] = wanted.entries().next().value
    wanted.delete(key)
    try { await window.staticcore.expose(key, value); failures = 0 } catch (error) {
      if (M.code(error) === 'component_limit_exceeded' && ++failures < 6) { if (!wanted.has(key)) wanted.set(key, value); await sleep(1000) }
    }
    await sleep(60)
  }
  pumping = false
}

// ---- The library ----------------------------------------------------------------------------------------------------------
// One at a time, and every change starts from what is stored now: another Receitas card of this project may have written.
let queue = Promise.resolve()
const inLine = run => { const next = queue.then(run); queue = next.catch(() => {}); return next }
async function read() {
  const library = M.parseLibrary(await window.staticcore.storage.get(KEY))
  if (!library) throw new Error('unknown library format')
  return library
}
function adopt(library) {
  const changed = !S.saving || JSON.stringify(library) !== JSON.stringify(S.library)
  S.library = library; S.saving = true; S.problem = ''
  if (!changed) return
  const mine = library.recipes.length
  $('state').textContent = mine ? mine + (mine === 1 ? ' receita sua' : ' receitas suas') : 'Suas receitas e favoritas ficam guardadas neste projeto.'
  $('retry').hidden = true
  publish('recipes', M.indexValue(recipes()))
  renderList(); renderTools()
}
function unavailable(error) {
  // The same answer to the retry of every few seconds: nothing on screen is rebuilt nor announced again.
  const problem = M.code(error) === 'component_permission_denied' ? 'denied' : 'error'
  if (!S.saving && S.problem === problem) return
  S.saving = false; S.problem = problem
  if (M.code(error) === 'component_permission_denied') S.library = M.emptyLibrary()
  $('state').textContent = M.code(error) === 'component_permission_denied'
    ? 'Sem permissão de Armazenamento: só as receitas prontas, sem Minhas nem favoritas. Permita em Permissões, no card.'
    : 'Não deu para ler as suas receitas agora; as prontas funcionam.'
  $('retry').hidden = false
  publish('recipes', M.indexValue(recipes()))
  renderList(); renderTools()
}
const load = () => inLine(read).then(adopt, unavailable)
// change: library → { library, ... } or { code }. Answers what the change answered; throws when the storage fails.
// Any write to the storage makes the host drop a delivery still waiting for approval (§22), so nothing is written then.
const mutate = change => inLine(async () => {
  if (deliveries.some(each => each.pending)) return { code: 'recipes_busy' }
  const result = change(await read())
  if (!result.code && !result.unchanged) { await window.staticcore.storage.set(KEY, result.library); adopt(result.library) }
  return result
})
// A change the person asked for: true when it is stored, otherwise the note says why not.
async function store(change) {
  try {
    const result = await mutate(change)
    if (!result.code) return true
    if (result.code === 'recipes_busy') note('Há uma entrega esperando sua aprovação na faixa sobre o card. Aprove ou negue e tente de novo: guardar agora a cancelaria.')
    else note('Não há mais espaço em Minhas (até ' + M.MAX_MINE + ' receitas). Exclua alguma para guardar outra.')
  } catch (error) {
    if (M.code(error) === 'component_permission_denied') unavailable(error)
    note('Não foi guardado: ' + (M.code(error) === 'component_permission_denied' ? 'falta a permissão de Armazenamento.' : 'o armazenamento não respondeu. Tente de novo.'))
  }
  return false
}

// ---- Views ------------------------------------------------------------------------------------------------------------------
function show(view) {
  for (const id of ['list-view', 'recipe-view', 'edit-view']) $(id).hidden = id !== view
  $(view).scrollTop = 0
}
function renderList() {
  const host = $('groups'), query = $('search').value
  // Rebuilt whole; the button that had the focus gets it back.
  const held = host.contains(document.activeElement) ? document.activeElement.dataset.key : null
  const found = M.search(recipes(), query)
  $('found').textContent = !query.trim() ? '' : found.length ? found.length + (found.length === 1 ? ' receita encontrada' : ' receitas encontradas') : 'Nenhuma receita com esse texto.'
  $('new').disabled = !S.saving
  host.replaceChildren(...M.groups(found, S.library.favorites).map(group => {
    const section = el('section'), items = el('ul')
    section.setAttribute('aria-label', group.name)
    items.append(...group.items.map(listItem))
    section.append(el('h2', '', group.name), items)
    return section
  }))
  if (held) [...host.querySelectorAll('[data-key]')].find(node => node.dataset.key === held)?.focus()
}
function listItem(recipe) {
  const item = el('li'), open = el('button', 'open')
  open.type = 'button'; open.dataset.key = 'open:' + recipe.id
  open.append(el('span', '', recipe.title))
  if (recipe.when) open.append(el('small', '', recipe.when))
  if (recipe.by) open.append(el('small', '', 'Sugerida por ' + recipe.by))
  open.addEventListener('click', () => openRecipe(recipe))
  item.append(open)
  if (S.saving) {
    const on = S.library.favorites.includes(recipe.id), star = el('button', 'star', on ? '★' : '☆')
    star.type = 'button'; star.dataset.key = 'star:' + recipe.id
    star.setAttribute('aria-pressed', String(on)); star.setAttribute('aria-label', 'Favorita: ' + recipe.title)
    star.title = on ? 'Tirar das favoritas' : 'Fixar no topo'
    star.addEventListener('click', () => void store(library => M.favorite(library, recipe.id, !on)))
    item.append(star)
  }
  return item
}
function toList() {
  const id = S.recipe && S.recipe.id
  S.recipe = null; S.draft = null; disarm()
  show('list-view'); renderList()
  const back = [...$('groups').querySelectorAll('[data-key]')].find(node => node.dataset.key === 'open:' + id)
  ;(back || $('search')).focus()
}

function openRecipe(recipe) {
  S.recipe = recipe; S.draft = null; note(''); disarm()
  $('title').textContent = recipe.title
  $('when').textContent = [recipe.when, recipe.by && 'Sugerida por ' + recipe.by + ': leia o texto antes de entregar.'].filter(Boolean).join(' ')
  $('tip').textContent = recipe.tip ? 'Antes: ' + recipe.tip : ''
  renderFields(); renderPreview(); renderTools(); renderAgents()
  show('recipe-view'); $('title').focus()
  void loadAgents()
}
function renderFields() {
  const values = valuesOf(S.recipe)
  $('fields').replaceChildren(...M.fieldsOf(S.recipe).map((field, index) => {
    const wrap = el('div', 'field'), label = el('label', '', field.label + (field.optional ? ' (opcional)' : ''))
    const input = el(field.multiline ? 'textarea' : 'input')
    input.id = label.htmlFor = 'field-' + index
    if (field.multiline) input.rows = 4; else input.type = 'text'
    input.maxLength = field.multiline ? 12000 : 500
    input.value = values.get(field.key) || ''
    input.required = !field.optional
    input.dataset.field = field.key
    input.addEventListener('input', () => { values.set(field.key, input.value); input.removeAttribute('aria-invalid'); renderPreview() })
    wrap.append(label, input)
    if (field.hint) { const hint = el('small', '', field.hint); hint.id = input.id + '-hint'; input.setAttribute('aria-describedby', hint.id); wrap.append(hint) }
    return wrap
  }))
  $('clear').hidden = !M.fieldsOf(S.recipe).length
}
const renderPreview = () => { $('preview').value = M.fill(S.recipe, valuesOf(S.recipe)) }
function renderTools() {
  if (!S.recipe) return
  $('duplicate').disabled = $('edit').disabled = $('remove').disabled = !S.saving
  $('edit').hidden = $('remove').hidden = !S.recipe.mine
}

// Excluir asks for a second click; leaving the button or waiting gives up.
let armed = 0
function disarm() { clearTimeout(armed); armed = 0; delete $('remove').dataset.armed; $('remove').textContent = 'Excluir' }
async function remove() {
  if (!armed) {
    armed = setTimeout(disarm, CONFIRM_MS)
    $('remove').dataset.armed = ''; $('remove').textContent = 'Excluir mesmo?'
    return note('Clique outra vez para excluir esta receita. Não dá para desfazer.')
  }
  const { id, title } = S.recipe
  disarm()
  if (!await store(library => M.drop(library, id))) return
  S.values.delete(id)
  if (S.recipe && S.recipe.id === id) toList()
  note('Receita excluída: ' + title)
}

// ---- Editor --------------------------------------------------------------------------------------------------------------------
// source: null (new), one of Minhas (edit) or any recipe with copy (nothing is stored until Salvar).
function openEditor(source, copy) {
  const id = source && !copy ? source.id : 'mine-' + randomId(6)
  S.draft = { id, by: source && source.by, from: S.recipe, fields: new Map(source ? M.fieldsOf(source).map(each => [each.key, { ...each }]) : []) }
  $('edit-heading').textContent = !source ? 'Nova receita' : copy ? 'Duplicar em Minhas' : 'Editar receita'
  $('edit-title').value = source ? copy ? M.line(source.title, M.TITLE - 8) + ' (cópia)' : source.title : ''
  $('edit-when').value = source ? source.when : ''
  $('edit-body').value = source ? source.body : ''
  $('edit-fields').replaceChildren()
  note(''); disarm(); renderEditFields(); show('edit-view'); $('edit-heading').focus()
}
// The rows follow the {{campos}} of the text. A field taken out and typed again keeps its definition.
function renderEditFields() {
  const { fields } = S.draft, keys = M.placeholders($('edit-body').value).slice(0, M.FIELDS), host = $('edit-fields')
  if (JSON.stringify(keys) === JSON.stringify([...host.children].map(node => node.dataset.field))) return
  host.replaceChildren(...keys.map((key, index) => {
    if (!fields.has(key)) fields.set(key, M.defaultField(key))
    const field = fields.get(key), box = el('fieldset'), checks = el('div', 'checks')
    box.dataset.field = key
    box.append(el('legend', '', '{{' + key + '}}'))
    for (const [name, label, max] of [['label', 'Nome do campo', M.LABEL], ['hint', 'Dica (opcional)', M.HINT]]) {
      const wrap = el('div', 'field'), caption = el('label', '', label), input = el('input')
      input.type = 'text'; input.maxLength = max; input.value = field[name]; input.id = caption.htmlFor = 'edit-' + name + '-' + index
      input.addEventListener('input', () => { field[name] = input.value })
      wrap.append(caption, input); box.append(wrap)
    }
    for (const [name, label] of [['multiline', 'Várias linhas'], ['optional', 'Opcional']]) {
      const caption = el('label'), input = el('input')
      input.type = 'checkbox'; input.checked = field[name]
      input.addEventListener('change', () => { field[name] = input.checked })
      caption.append(input, label); checks.append(caption)
    }
    box.append(checks)
    return box
  }))
}
const EDIT_ERRORS = {
  title: ['edit-title', 'Dê um título à receita.'],
  body: ['edit-body', 'Escreva o texto do pedido (até ' + M.BODY + ' caracteres).'],
  fields: ['edit-body', 'São campos demais: use até ' + M.FIELDS + '.']
}
async function save() {
  const draft = S.draft
  const { recipe, error } = M.draftRecipe({ title: $('edit-title').value, when: $('edit-when').value, body: $('edit-body').value, fields: [...draft.fields.values()] })
  if (error) { note(EDIT_ERRORS[error][1]); return $(EDIT_ERRORS[error][0]).focus() }
  const mine = { id: draft.id, ...recipe, ...(draft.by ? { by: draft.by } : {}) }
  $('save').disabled = true
  const done = await store(library => M.put(library, mine))
  $('save').disabled = false
  if (!done || S.draft !== draft) return
  openRecipe(M.shown(mine)); note('Receita guardada em Minhas.')
}
function cancel() { const { from } = S.draft; if (from) openRecipe(from); else toList(); note('') }

// ---- Delivering to a linked agent ---------------------------------------------------------------------------------------------
async function loadAgents() {
  let problem = '', agents = [], denied = false
  try {
    agents = await window.staticcore.agents.targets()
    if (!agents.length) problem = 'Nenhum agente ligado: selecione este card, clique em Conectar no cabeçalho e escolha o card do agente.'
  } catch (error) {
    denied = M.code(error) === 'component_permission_denied'
    problem = denied ? 'Para entregar daqui, permita “Entregar a agentes” em Permissões, no card.' : 'Não deu para listar os agentes ligados.'
  }
  S.agents = agents; S.agentsDenied = denied
  if ($('agents-problem').textContent !== problem) $('agents-problem').textContent = problem
  $('agents-again').hidden = !problem
  renderAgents()
}
function renderAgents() {
  const select = $('agents'), picked = select.value
  $('deliver-bar').hidden = !S.agents.length
  select.replaceChildren(...S.agents.map(agent => {
    const option = el('option', '', agent.label + (agent.state === 'busy' ? ' (ocupado: entra na fila)' : ''))
    option.value = agent.id
    return option
  }))
  if (S.agents.some(agent => agent.id === picked)) select.value = picked
}
// { key, requestId, target, label, text, waiting, pending, said }, oldest first. waiting: not settled yet; pending: the
// part of it in which the person has not decided in the band.
const deliveries = []
async function retire(delivery) {
  const at = deliveries.indexOf(delivery)
  if (at < 0) return
  deliveries.splice(at, 1)
  try { await window.staticcore.unexpose(delivery.key) } catch { /* gone with the instance */ }
}
async function deliver() {
  const recipe = S.recipe, values = valuesOf(recipe), target = S.agents.find(agent => agent.id === $('agents').value)
  if (S.delivering || !target) return
  const blanks = M.missing(recipe, values)
  if (blanks.length) {
    for (const input of $('fields').querySelectorAll('[data-field]')) if (blanks.some(each => each.key === input.dataset.field)) input.setAttribute('aria-invalid', 'true')
    note('Falta preencher: ' + blanks.map(each => each.label).join(', ') + '.')
    return [...$('fields').querySelectorAll('[aria-invalid]')][0]?.focus()
  }
  const text = M.fill(recipe, values), value = M.deliveryValue(recipe, text, new Date().toISOString())
  if (!value) return note('O texto ficou longo demais para uma entrega. Encurte os campos ou deixe o material num card de Arquivo ligado ao agente.')
  if (deliveries.some(each => each.waiting && each.target === target.id && each.text === text)) return note('Este mesmo pedido já está a caminho de ' + target.label + '.')
  // The last ones stay readable: their agents may still be getting to them. One on its way is never taken out.
  if (deliveries.length >= M.MAX_DELIVERIES) {
    const old = deliveries.find(each => !each.waiting)
    if (!old) return note('Já há ' + M.MAX_DELIVERIES + ' pedidos a caminho. Aprove ou negue os que esperam antes de entregar outro.')
    await retire(old)
  }
  const delivery = { key: 'delivery.' + randomId(6), requestId: null, target: target.id, label: target.label, text, waiting: true, pending: false, said: '' }
  deliveries.push(delivery)
  S.delivering = true; $('deliver').disabled = true
  try {
    // In line with the storage, so that no write already on its way lands after the proposal and drops it.
    await inLine(async () => {
      if ((await window.staticcore.expose(delivery.key, value)).dropped) throw new Error('component_limit_exceeded')
      const receipt = await window.staticcore.agents.dispatch(target.id, M.deliveryText(recipe, delivery.key))
      delivery.requestId = receipt.requestId
      settle([receipt])
    })
  } catch (error) {
    void retire(delivery)
    const reason = M.code(error)
    note(reason === 'component_permission_denied' ? 'Não entregue: permita “Entregar a agentes” em Permissões, no card.' : reason === 'component_not_connected' ? 'Não entregue: esse agente não está mais ligado a este card.' : 'Não deu para entregar agora. O texto continua aqui.')
    void loadAgents()
  }
  S.delivering = false; $('deliver').disabled = false
}
// The host's receipts for this card.
function settle(receipts) {
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    const delivery = receipt && deliveries.find(each => each.waiting && each.requestId === receipt.requestId)
    if (!delivery) continue
    const outcome = M.outcome(receipt, delivery.label)
    delivery.waiting = outcome.waiting; delivery.pending = receipt.state === 'pending'
    if (outcome.text !== delivery.said) { delivery.said = outcome.text; note(outcome.text) }
    // Never delivered: nobody will read it.
    if (!outcome.waiting && !outcome.delivered) void retire(delivery)
  }
}

// ---- Messages from agents --------------------------------------------------------------------------------------------------------
let requests = []
function record(envelope, state, extra) {
  const item = {
    requestId: String(envelope.id || '').slice(0, 64), agentId: String(envelope.from && envelope.from.agentId || '').slice(0, 64),
    agent: M.line(envelope.from && envelope.from.name, 80), state, ...extra, at: new Date().toISOString()
  }
  requests = [item, ...requests.filter(each => each.requestId !== item.requestId)].slice(0, M.MAX_REQUESTS)
  publish('requests', M.requestsValue(requests))
}
async function onMessage(envelope) {
  if (!envelope) return
  const { request, code } = M.parseMessage(envelope.payload)
  if (!request) return record(envelope, 'error', { code })
  record(envelope, 'pending')
  const by = M.line(envelope.from && envelope.from.name, 80) || 'agente'
  try {
    const result = await mutate(library => M.suggest(library, request, by, 'mine-' + randomId(6)))
    if (result.code) return record(envelope, 'error', { code: result.code })
    record(envelope, 'done', { id: result.id })
    if (!result.unchanged) note(by + ' sugeriu uma receita, guardada em Minhas: ' + request.title)
  } catch (error) {
    record(envelope, 'error', { code: M.code(error) === 'component_permission_denied' ? 'recipes_no_storage' : 'recipes_failed' })
  }
}

// ---- Start ---------------------------------------------------------------------------------------------------------------------------
function bind() {
  $('edit-title').maxLength = M.TITLE; $('edit-when').maxLength = M.WHEN; $('edit-body').maxLength = M.BODY
  $('search').addEventListener('input', renderList)
  $('new').addEventListener('click', () => openEditor(null, false))
  $('back').addEventListener('click', () => { toList(); note('') })
  $('deliver').addEventListener('click', () => void deliver())
  $('agents-again').addEventListener('click', () => void loadAgents())
  // The SDK has no clipboard and the sandbox grants none: the text is selected and Ctrl+C copies it.
  $('select').addEventListener('click', () => { $('preview').focus(); $('preview').select(); note('Texto selecionado: Ctrl+C copia.') })
  $('clear').addEventListener('click', () => { S.values.delete(S.recipe.id); renderFields(); renderPreview(); note('Campos limpos.') })
  $('duplicate').addEventListener('click', () => openEditor(S.recipe, true))
  $('edit').addEventListener('click', () => openEditor(S.recipe, false))
  $('remove').addEventListener('click', () => void remove())
  $('remove').addEventListener('blur', disarm)
  $('edit-body').addEventListener('input', renderEditFields)
  $('save').addEventListener('click', () => void save())
  $('cancel').addEventListener('click', cancel)
  $('retry').addEventListener('click', () => void load())
}
addEventListener('keydown', event => { if (event.key === 'Escape' && window.staticcore) window.staticcore.escape() })
addEventListener('DOMContentLoaded', () => {
  bind(); renderList()
  const waiting = setInterval(() => {
    if (!window.staticcore) return
    clearInterval(waiting)
    window.staticcore.on('message', envelope => { void onMessage(envelope) })
    window.staticcore.on('actions', settle)
    window.staticcore.on('readers', () => { if (S.recipe) void loadAgents() })
    void load()
    // Nothing tells the page that a permission was given: while one is missing it asks again, like Tarefas.
    setInterval(() => {
      if (!S.saving) void load()
      if (S.recipe && S.agentsDenied && !S.delivering) void loadAgents()
    }, RETRY_MS)
    // An approval expires after 5 min, but the host only notices when asked.
    setInterval(() => { if (deliveries.some(each => each.waiting && each.requestId)) window.staticcore.actions.receipts().then(settle, () => {}) }, RECEIPTS_MS)
  }, 50)
})
