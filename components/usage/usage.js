// Uso das IAs (a factory component, plano-uso-das-ias U4): plan and usage of the AI CLIs the host detected, through
// staticcore.usage (grant "Uso das IAs"). get() when it opens, on('usage') for every change, refresh() on varrer.
// Every label from the host goes in by textContent, never as markup.
// An update changes the nodes that are there (rings turn, numbers count, bars grow); only a provider that was not on
// screen is built, so nothing blinks and the entrance animation plays once.
const F = globalThis.UsageFormat
const $ = id => document.getElementById(id)
const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches
const GLYPHS = { claude: '✺', codex: '◈', antigravity: '✦' }
const SVG = 'http://www.w3.org/2000/svg'
let state = null, problem = null, scanning = false
// What is on screen: the grid's kind ('list' or a message), a section per provider id, a chip per provider id.
let gridKind = ''
const sections = new Map(), chips = new Map()

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text }
const setClass = (node, name) => { if (node.className !== name) node.className = name }
const later = fn => { if (REDUCE) fn(); else requestAnimationFrame(() => requestAnimationFrame(fn)) }
const offset = v => String(264 * (1 - Math.min(100, Math.max(0, v)) / 100))

// Counts the number from where it is to the new value; a newer count takes over an older one.
function count(ref, to) {
  const from = ref.number.value, run = ++ref.number.run, start = performance.now(), ms = REDUCE ? 0 : 900
  const step = now => {
    if (run !== ref.number.run) return
    let k = ms ? Math.min(1, (now - start) / ms) : 1
    k = 1 - Math.pow(1 - k, 3)
    ref.number.value = from + (to - from) * k
    ref.number.node.textContent = Math.round(ref.number.value) + '%'
    if (k < 1) requestAnimationFrame(step)
  }
  step(start)
}
function buildRing() {
  const wrap = el('div', 'rw'), box = el('div', 'rg')
  box.setAttribute('role', 'img')
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('aria-hidden', 'true')
  for (const name of ['tk', 'pg']) {
    const circle = document.createElementNS(SVG, 'circle')
    circle.setAttribute('class', name); circle.setAttribute('cx', '50'); circle.setAttribute('cy', '50'); circle.setAttribute('r', '42')
    svg.appendChild(circle)
  }
  const value = el('div', 'rv'), number = el('b', '', '0%'), label = el('span', 'lb')
  value.append(number, el('i', '', 'restante'))
  box.append(svg, value)
  const sub = el('span', 'sb'), when = el('em')
  sub.append(when)
  wrap.append(box, label, sub)
  const progress = svg.lastChild
  progress.style.strokeDashoffset = offset(0)
  if (REDUCE) progress.style.transition = 'none'
  return { wrap, box, progress, label, when, number: { node: number, value: 0, run: 0 }, target: null }
}
function updateRing(ref, provider, window) {
  const label = F.ringLabel(window), p = F.remaining(window.usedPercent)
  setClass(ref.wrap, 'rw' + (window.kind === 'extra' ? ' ex' : ''))
  setClass(ref.box, ('rg ' + F.level(window.usedPercent)).trim())
  ref.box.setAttribute('aria-label', label + ' ' + p + '% restante')
  ref.box.dataset.key = provider.id + '.' + window.id
  setText(ref.label, label)
  ref.when.dataset.reset = window.resetsAt || ''
  setText(ref.when, F.reset(window.resetsAt, Date.now()))
  if (ref.target === p) return
  const first = ref.target === null
  ref.target = p
  // The ring empties as the window is used. A new one fills from zero once it is on screen; one already there turns from where it is.
  const move = () => { if (ref.target !== p) return; ref.progress.style.strokeDashoffset = offset(p); count(ref, p) }
  if (first) later(move); else move()
}
function updateHead(ref, provider) {
  const plan = !provider.limitsApply ? 'API' : provider.plan || ''
  const alert = F.alert(provider), signature = JSON.stringify([provider.id, provider.name, provider.version || '', alert, plan])
  if (ref.headSignature === signature) return
  ref.headSignature = signature
  ref.head.textContent = ''
  ref.head.append(el('span', 'gl', GLYPHS[provider.id] || '◇'), el('b', '', provider.name))
  if (provider.version) ref.head.append(el('span', 'v', 'v' + provider.version))
  if (alert) ref.head.append(el('span', 'alert', '⚠ ' + alert))
  if (plan) ref.head.append(el('span', 'plan', plan))
}
function updateRings(ref, provider) {
  const windows = provider.limitsApply ? provider.windows : []
  const seen = new Set()
  windows.forEach((window, index) => {
    seen.add(window.id)
    let ring = ref.rings.get(window.id)
    if (!ring) { ring = buildRing(); ref.rings.set(window.id, ring) }
    if (ref.ringBox.children[index] !== ring.wrap) ref.ringBox.insertBefore(ring.wrap, ref.ringBox.children[index] || null)
    updateRing(ring, provider, window)
  })
  for (const [id, ring] of ref.rings) if (!seen.has(id)) { ring.number.run++; ring.wrap.remove(); ref.rings.delete(id) }
  ref.ringBox.hidden = !windows.length
}
// U5: the two charts of the prototype, from what staticCore observed (labelled so): the session line and the 7 days.
function buildHistory() {
  const wrap = el('div', 'history'), box = el('div', 'charts'), spark = el('div'), days = el('div')
  spark.append(el('span', 'cl', 'consumo na sessão · observado'))
  days.append(el('span', 'cl', 'últimos 7 dias · observado'))
  const row = el('div', 'bars')
  row.setAttribute('role', 'img')
  days.append(row)
  box.append(spark, days)
  wrap.append(box)
  later(() => row.classList.add('on'))
  return { wrap, spark, sparkNode: null, sparkSignature: null, row, bars: [], first: null }
}
function updateSpark(ref, history) {
  const paths = F.sparkPaths(history.session ? history.session.points : [])
  const signature = paths.join('|')
  if (ref.sparkSignature === signature) return
  ref.sparkSignature = signature
  if (!paths.length) {
    if (ref.sparkNode && ref.sparkNode.tagName === 'SPAN') return
    if (ref.sparkNode) ref.sparkNode.remove()
    ref.sparkNode = el('span', 'none-text', 'sem amostras ainda')
    ref.spark.append(ref.sparkNode)
    return
  }
  // The line is revealed once, when it first appears; a later reading only swaps the drawing.
  let svg = ref.sparkNode && ref.sparkNode.tagName !== 'SPAN' ? ref.sparkNode : null
  if (!svg) {
    if (ref.sparkNode) ref.sparkNode.remove()
    svg = document.createElementNS(SVG, 'svg')
    svg.setAttribute('class', 'sp'); svg.setAttribute('viewBox', '0 0 100 28'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true')
    ref.sparkNode = svg
    ref.spark.append(svg)
    later(() => svg.classList.add('on'))
  }
  const drawn = []
  for (const d of paths) {
    const area = document.createElementNS(SVG, 'path')
    area.setAttribute('class', 'ar'); area.setAttribute('d', d + 'V28H' + (d.match(/^M([\d.]+)/) || [0, 0])[1] + 'Z')
    const line = document.createElementNS(SVG, 'path')
    line.setAttribute('class', 'ln'); line.setAttribute('d', d)
    drawn.push(area, line)
  }
  svg.replaceChildren(...drawn)
}
function updateBars(ref, history) {
  const items = history.days ? F.bars(history.days.items) : []
  ref.row.setAttribute('aria-label', 'Últimos 7 dias, uso observado: ' + (history.days ? history.days.items.map(F.dayLabel).join('; ') : 'sem dados'))
  items.forEach((item, k) => {
    let bar = ref.bars[k]
    if (!bar) { bar = el('i'); bar.style.setProperty('--k', String(k)); ref.bars[k] = bar; ref.row.append(bar) }
    setClass(bar, item.absent ? 'none' : item.partial ? 'part' : '')
    bar.style.setProperty('--h', item.height + '%')
    bar.title = F.dayLabel(item)
  })
  while (ref.bars.length > items.length) ref.bars.pop().remove()
}
function updateHistory(ref, provider) {
  const history = provider.limitsApply && provider.windows.length ? provider.history : null
  if (!history) { if (ref.history) { ref.history.wrap.remove(); ref.history = null } return }
  if (!ref.history) { ref.history = buildHistory(); ref.node.insertBefore(ref.history.wrap, ref.note) }
  updateSpark(ref.history, history)
  updateBars(ref.history, history)
  const first = F.collecting(history)
  if (first) {
    if (!ref.history.first) { ref.history.first = el('p', 'note'); ref.history.wrap.append(ref.history.first) }
    setText(ref.history.first, first)
  } else if (ref.history.first) { ref.history.first.remove(); ref.history.first = null }
}
function updateNote(ref, provider) {
  const note = F.notice(provider, Date.now())
  if (!note) { ref.note.hidden = true; return }
  setClass(ref.note, ('note ' + note.tone).trim())
  setText(ref.note, note.text)
  ref.note.hidden = false
}
function buildSection(provider, index) {
  const node = el('section', 'ai')
  node.style.setProperty('--i', String(index))
  node.dataset.provider = provider.id
  const head = el('div', 'ah'), ringBox = el('div', 'rings'), note = el('p', 'note')
  ringBox.hidden = true; note.hidden = true
  node.append(head, ringBox, note)
  return { node, head, headSignature: null, ringBox, rings: new Map(), history: null, note }
}
function header() {
  const st = $('st')
  let tone = 'ok', text
  if (problem === 'denied') { tone = 'bad'; text = ' sem permissão' }
  else if (problem) { tone = 'bad'; text = ' erro' }
  else if (!state) { if (st.dataset.kind !== 'wait') { st.dataset.kind = 'wait'; st.textContent = 'Aguardando a ponte…' } return }
  else if (scanning || state.providers.some(p => p.state === 'reading')) text = ' varrendo…'
  else text = ' ' + state.providers.length + (state.providers.length === 1 ? ' detectada' : ' detectadas')
  const kind = tone + text
  if (st.dataset.kind === kind) return
  st.dataset.kind = kind
  st.textContent = ''
  st.append('– ', el('i', tone, '●'), text)
}
// A message in place of the list (no permission, error, nothing detected); drawn only when it changes.
function message(kind, text) {
  const grid = $('grid')
  if (gridKind === kind) return
  gridKind = kind
  sections.clear()
  grid.textContent = ''
  grid.append(el('div', 'empty', text))
}
function scanLine() {
  const scan = $('scan')
  if (problem || !state) { scan.textContent = ''; chips.clear(); return }
  let cmd = scan.querySelector('.cmd'), box = scan.querySelector('.chips')
  if (!cmd) { cmd = el('div', 'cmd'); cmd.append(el('span')); box = el('div', 'chips'); scan.append(cmd, box) }
  const ids = state.providers.map(p => p.id)
  setText(cmd.firstChild, '$ which ' + (ids.length ? ids.join(' ') : '…'))
  const cursor = cmd.querySelector('.cur')
  if (scanning && !cursor) cmd.append(el('span', 'cur')); else if (!scanning && cursor) cursor.remove()
  state.providers.forEach((p, index) => {
    let chip = chips.get(p.id)
    if (!chip) { const node = el('span', 'chip'), name = el('span', '', '✓ ' + p.id), version = el('i'); node.append(name, ' ', version); chip = { node, version }; chips.set(p.id, chip) }
    setText(chip.version, p.version || '')
    if (box.children[index] !== chip.node) box.insertBefore(chip.node, box.children[index] || null)
  })
  for (const [id, chip] of chips) if (!ids.includes(id)) { chip.node.remove(); chips.delete(id) }
}
function render() {
  header()
  scanLine()
  const grid = $('grid')
  $('hint').hidden = !!problem || !state || !state.providers.some(p => p.limitsApply && p.windows.length)
  if (problem === 'denied') return message('denied', 'Sem permissão para ver o uso das IAs. Permita "Uso das IAs" em Permissões, no card.')
  if (problem) return message('error', 'Não foi possível ler o uso das IAs agora.')
  if (!state) return
  if (!state.providers.length) return message('empty', 'Nenhuma IA detectada. Instale uma CLI compatível (ou ligue-a em Configurações → Uso das IAs) e varra de novo.')
  if (gridKind !== 'list') { gridKind = 'list'; grid.textContent = ''; sections.clear() }
  const ids = state.providers.map(p => p.id)
  for (const [id, ref] of sections) if (!ids.includes(id)) { ref.node.remove(); sections.delete(id) }
  state.providers.forEach((provider, index) => {
    let ref = sections.get(provider.id)
    if (!ref) { ref = buildSection(provider, index); sections.set(provider.id, ref) }
    if (grid.children[index] !== ref.node) grid.insertBefore(ref.node, grid.children[index] || null)
    updateHead(ref, provider)
    updateRings(ref, provider)
    updateHistory(ref, provider)
    updateNote(ref, provider)
  })
  tick()
}
// Every second: the reset countdowns, "atualizado há" and the time in a note move without a new reading.
function tick() {
  const now = Date.now()
  if (state) for (const provider of state.providers) { const ref = sections.get(provider.id); if (ref) updateNote(ref, provider) }
  for (const node of document.querySelectorAll('em[data-reset]')) setText(node, F.reset(node.dataset.reset || null, now))
  setText($('upd'), state ? F.ago(F.latest(state.providers), now) : '')
}
const failed = error => { problem = error && error.message === 'component_permission_denied' ? 'denied' : 'error'; render() }
function accept(value) {
  if (!value || !Array.isArray(value.providers)) return
  problem = null; state = value; render()
}
async function rescan() {
  const button = $('rescan')
  button.disabled = true; scanning = true; render()
  try { accept(await window.staticcore.usage.refresh()) } catch (error) { failed(error) }
  finally {
    // The reading itself arrives as a 'usage' event; the cursor blinks a moment so the click is seen.
    setTimeout(() => { scanning = false; button.disabled = false; render() }, REDUCE ? 0 : 900)
  }
}
addEventListener('keydown', event => { if (event.key === 'Escape' && window.staticcore) window.staticcore.escape() })
addEventListener('DOMContentLoaded', () => { $('rescan').addEventListener('click', () => void rescan()) })
// Subscribes and reads. Without the grant the host refuses both (and keeps no subscription), so while denied this is
// tried again every few seconds: once the user allows it in Permissões, the card fills in by itself.
let unsubscribe = null
function connect() {
  if (unsubscribe) unsubscribe()
  unsubscribe = window.staticcore.on('usage', accept)
  return window.staticcore.usage.get().then(accept, failed)
}
const waiting = setInterval(() => {
  if (!window.staticcore) return
  clearInterval(waiting)
  connect().finally(() => { $('rescan').disabled = false })
  setInterval(tick, 1000)
  setInterval(() => { if (problem === 'denied') void connect() }, 3000)
}, 50)
