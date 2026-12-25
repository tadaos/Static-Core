// Receitas (factory component): the pure rules, no DOM. Loaded before prompts.js and tested in
// src/main/components/prompts-model.test.ts. What agents send and what comes back from storage is untrusted data: this
// file only shapes it; prompts.js draws it with textContent.
;(() => {
  const TITLE = 80, WHEN = 200, BODY = 4000, FIELDS = 12, LABEL = 60, HINT = 160
  // One storage value (the host allows 64 KiB) holds the whole library. Agents get only part of the room, so that they
  // can never fill it and keep the person from saving.
  const MAX_MINE = 40, MAX_SUGGESTED = 20, LIBRARY_BYTES = 60000
  // Host limits for what is exposed: 64 KiB a value, 256 KiB an instance. Two fixed keys plus MAX_DELIVERIES.
  const BUDGET = { recipes: 40960, requests: 12288, delivery: 40960 }
  const MAX_DELIVERIES = 4, MAX_REQUESTS = 24
  const MINE = 'Minhas', FAVORITES = 'Favoritas'
  const ID = /^mine-[a-f0-9]{12}$/
  const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, HIDDEN_BODY = /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

  const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length
  const list = value => (Array.isArray(value) ? value : [])
  const blank = value => !String(value ?? '').trim()
  // Never half of a surrogate pair at the end.
  const cut = (value, max) => value.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')
  const line = (value, max) => cut((typeof value === 'string' ? value : '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim(), max)
  const newlines = value => value.replace(/\r\n?/g, '\n')
  const text = value => newlines(typeof value === 'string' ? value : '').replace(/[\p{Zl}\p{Zp}]/gu, '\n').replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, '').trim()

  // ---- Placeholders ---------------------------------------------------------------------------------------------------
  // {{campo}}: anything on one line, without braces. {{ }} is not a field and stays as written.
  const FIELD = /\{\{([^{}\n]{1,60})\}\}/g
  const keysOf = source => [...source.matchAll(FIELD)].map(match => match[1].trim()).filter(Boolean)
  const placeholders = body => [...new Set(keysOf(body))]
  const defaultField = key => ({ key, label: key, hint: '', multiline: false, optional: false })
  // One definition per placeholder, in the order of the body; a placeholder nobody described is a required short field.
  function fieldsOf(recipe) {
    const known = new Map(list(recipe.fields).map(each => [each.key, each]))
    return placeholders(recipe.body).map(key => known.get(key) || defaultField(key))
  }
  // values: Map of key to text. A line whose fields are all optional and blank leaves the text, with one of the empty
  // lines around it. It is a single pass: a {{x}} typed by the person inside a value is text, never another field.
  function fill(recipe, values) {
    const fields = new Map(fieldsOf(recipe).map(each => [each.key, each]))
    const empty = key => blank(values.get(key))
    // A label of the block below ("Casos:") has no field of its own, so it goes when all of its block went.
    const source = recipe.body.split('\n')
    const gone = source.map(each => { const keys = keysOf(each); return keys.length > 0 && keys.every(key => fields.get(key).optional && empty(key)) })
    source.forEach((each, at) => { if (/:\s*$/.test(each) && !keysOf(each).length && gone[at + 1] && blank(source[at + 2])) gone[at] = true })
    const out = []
    let dropped = false
    source.forEach((each, at) => {
      if (gone[at]) { dropped = true; return }
      if (blank(each) && dropped && (!out.length || blank(out[out.length - 1]))) return
      if (!blank(each)) dropped = false
      out.push(each.replace(FIELD, (raw, name) => {
        const field = fields.get(name.trim())
        if (!field) return raw
        if (empty(field.key)) return field.optional ? '' : '[' + field.label + ']'
        return newlines(String(values.get(field.key))).trimEnd()
      }))
    })
    return out.join('\n').trim()
  }
  const missing = (recipe, values) => fieldsOf(recipe).filter(each => !each.optional && blank(values.get(each.key)))

  // ---- Search and groups ------------------------------------------------------------------------------------------------
  const fold = value => String(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  // Every word has to be somewhere in the recipe; accents and case do not matter.
  function search(recipes, query) {
    const words = fold(query).split(/\s+/).filter(Boolean)
    return recipes.filter(each => { const all = fold([each.title, each.when, each.category, each.by || '', each.body].join('\n')); return words.every(word => all.includes(word)) })
  }
  // Favorites first (and only there), then the person's own, then the categories in the order they come.
  function groups(recipes, favorites) {
    const found = new Map([[FAVORITES, []], [MINE, []]])
    for (const each of recipes) {
      const name = favorites.includes(each.id) ? FAVORITES : each.category
      if (!found.has(name)) found.set(name, [])
      found.get(name).push(each)
    }
    return [...found].filter(([, items]) => items.length).map(([name, items]) => ({ name, items }))
  }

  // ---- The person's library ---------------------------------------------------------------------------------------------
  function cleanField(raw, key) {
    return { key, label: line(raw && raw.label, LABEL) || key, hint: line(raw && raw.hint, HINT), multiline: !!raw && raw.multiline === true, optional: !!raw && raw.optional === true }
  }
  // What the person wrote, cleaned: { recipe } or { error } with the part to fix (title, body or fields).
  function draftRecipe(raw) {
    const title = line(raw.title, TITLE), body = text(raw.body), keys = placeholders(body)
    if (!title) return { error: 'title' }
    if (!body || body.length > BODY) return { error: 'body' }
    if (keys.length > FIELDS) return { error: 'fields' }
    const known = new Map(list(raw.fields).filter(each => each && typeof each.key === 'string').map(each => [each.key, each]))
    return { recipe: { title, when: line(raw.when, WHEN), body, fields: keys.map(key => cleanField(known.get(key), key)) } }
  }
  const emptyLibrary = () => ({ v: 1, recipes: [], favorites: [] })
  // null: something is there that this version did not write. It is left alone instead of being overwritten.
  function parseLibrary(raw) {
    if (raw === null || raw === undefined) return emptyLibrary()
    if (typeof raw !== 'object' || raw.v !== 1 || !Array.isArray(raw.recipes) || !Array.isArray(raw.favorites)) return null
    const recipes = [], seen = new Set()
    for (const each of raw.recipes.slice(0, MAX_MINE)) {
      if (!each || typeof each !== 'object' || !ID.test(each.id) || seen.has(each.id)) continue
      const { recipe } = draftRecipe(each)
      if (!recipe) continue
      seen.add(each.id)
      const by = line(each.by, 80)
      recipes.push({ id: each.id, ...recipe, ...(by ? { by } : {}) })
    }
    return { v: 1, recipes, favorites: [...new Set(raw.favorites.filter(each => typeof each === 'string' && each.length <= 64))].slice(0, 100) }
  }
  const shown = recipe => ({ ...recipe, category: MINE, mine: true, tip: '' })
  // The changes: each takes a library and answers { library, ... } or { code }. None of them touches its argument.
  const stored = library => (bytes(library) <= LIBRARY_BYTES ? { library } : { code: 'recipes_full' })
  function put(library, recipe) {
    const at = library.recipes.findIndex(each => each.id === recipe.id)
    if (at < 0 && library.recipes.length >= MAX_MINE) return { code: 'recipes_full' }
    return stored({ ...library, recipes: at < 0 ? [...library.recipes, recipe] : library.recipes.map((each, index) => (index === at ? recipe : each)) })
  }
  const drop = (library, id) => ({ library: { ...library, recipes: library.recipes.filter(each => each.id !== id), favorites: library.favorites.filter(each => each !== id) } })
  const favorite = (library, id, on) => stored({ ...library, favorites: on ? [...library.favorites.filter(each => each !== id), id] : library.favorites.filter(each => each !== id) })
  // The same title and body again (an agent that repeats itself) answers with the recipe already there.
  function suggest(library, request, by, id) {
    const same = library.recipes.find(each => each.title === request.title && each.body === request.body)
    if (same) return { library, id: same.id, unchanged: true }
    if (library.recipes.filter(each => each.by).length >= MAX_SUGGESTED) return { code: 'recipes_full' }
    const { recipe } = draftRecipe(request)
    const result = put(library, { id, ...recipe, by: line(by, 80) || 'agente' })
    return result.code ? result : { ...result, id }
  }

  // ---- What agents send and read --------------------------------------------------------------------------------------------
  // Strict shapes only: { request } or { code }. Hidden characters are refused, not cleaned: the person would hand this
  // text to an agent later without seeing them.
  function parseMessage(payload) {
    const bad = { code: 'recipes_invalid_request' }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.op !== 'save') return bad
    if (Object.keys(payload).some(key => !['op', 'title', 'body', 'when'].includes(key))) return bad
    const { title, body, when = '' } = payload
    if (typeof title !== 'string' || typeof body !== 'string' || typeof when !== 'string' || blank(title) || blank(body)) return bad
    if (title.trim().length > TITLE || when.trim().length > WHEN || newlines(body).trim().length > BODY) return { code: 'recipes_too_large' }
    if (HIDDEN.test(title) || HIDDEN.test(when) || HIDDEN_BODY.test(newlines(body))) return { code: 'recipes_invalid_text' }
    if (placeholders(body).length > FIELDS) return { code: 'recipes_too_large' }
    return { request: { title: line(title, TITLE), when: line(when, WHEN), body: text(body) } }
  }
  function indexValue(recipes) {
    let items = recipes.map(each => ({ id: each.id, title: each.title, when: each.when, category: each.category, mine: !!each.mine, ...(each.by ? { suggestedBy: each.by } : {}) }))
    const value = () => ({ source: 'prompts', total: recipes.length, truncated: items.length < recipes.length, recipes: items })
    while (items.length && bytes(value()) > BUDGET.recipes) items = items.slice(0, -1)
    return value()
  }
  function requestsValue(items) {
    let kept = items.slice(0, MAX_REQUESTS)
    while (kept.length > 1 && bytes({ source: 'prompts', requests: kept }) > BUDGET.requests) kept = kept.slice(0, -1)
    return { source: 'prompts', requests: kept }
  }
  // What the agent reads in delivery.<id>. Null when it does not fit: nothing is cut in silence.
  function deliveryValue(recipe, filled, at) {
    const value = { source: 'prompts', kind: 'request', recipe: recipe.title, at, text: filled }
    return bytes(value) <= BUDGET.delivery ? value : null
  }
  // The request itself: the host takes one line of up to 1 KiB, shown to the person for approval, so it points at the text.
  const deliveryText = (recipe, key) => 'Pedido da pessoa, preenchido no card de receitas: "' + line(recipe.title, TITLE) + '". Leia a chave ' + key + ' desse card (ferramenta component_read com json; o nome do card está em component_list) e faça o que o campo text pede: a pessoa preencheu, viu e aprovou esse pedido. Responda aqui na conversa.'

  const code = error => String(error && error.message || error).match(/component_[a-z_]+/)?.[0] || ''
  // What a receipt means: the text for the person, and whether the delivery is still on its way.
  function outcome(receipt, label) {
    const state = receipt && receipt.state
    if (state === 'pending') return { waiting: true, text: 'Aguardando sua aprovação, na faixa sobre o card, para entregar a ' + label + '.' }
    if (state === 'sending') return { waiting: true, text: 'Na fila de ' + label + '.' }
    if (state === 'confirmed') return { waiting: false, delivered: true, text: 'Pedido entregue a ' + label + '. A resposta aparece no card do agente.' }
    if (state === 'uncertain') return { waiting: false, delivered: true, text: 'Entrega incerta a ' + label + ': confira no card do agente antes de entregar de novo.' }
    return { waiting: false, text: 'Não entregue a ' + label + (state === 'denied' && receipt.code === 'component_action_denied' ? ': você negou o envio.' : state === 'expired' ? ': a aprovação expirou.' : receipt && receipt.code === 'component_action_stale' ? ': as receitas deste projeto mudaram durante a espera. Entregue de novo.' : '.') }
  }

  globalThis.PromptsModel = Object.freeze({
    TITLE, WHEN, BODY, FIELDS, LABEL, HINT, MAX_MINE, MAX_SUGGESTED, LIBRARY_BYTES, BUDGET, MAX_DELIVERIES, MAX_REQUESTS, MINE, FAVORITES,
    bytes, line, placeholders, defaultField, fieldsOf, fill, missing, search, groups, draftRecipe, emptyLibrary, parseLibrary, shown,
    put, drop, favorite, suggest, parseMessage, indexValue, requestsValue, deliveryValue, deliveryText, code, outcome
  })
})()
