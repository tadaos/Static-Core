// Uso das IAs (a factory component, plano-uso-das-ias U4): plan and usage of the AI CLIs the host detected, through
// staticcore.usage (grant "Uso das IAs"). get() when it opens, on('usage') for every change, refresh() on varrer.
// Every label from the host goes in by textContent, never as markup.
const F = globalThis.UsageFormat
const $ = id => document.getElementById(id)
const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches
const GLYPHS = { claude: '✺', codex: '◈', antigravity: '✦' }
const SVG = 'http://www.w3.org/2000/svg'
let state = null, problem = null, scanning = false
// The last value each ring showed (provider.window id), so a change counts from it instead of from zero.
const shown = new Map()

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
function count(target, from, to, ms) {
  const start = performance.now()
  const step = now => {
    let k = ms ? Math.min(1, (now - start) / ms) : 1
    k = 1 - Math.pow(1 - k, 3)
    target.textContent = Math.round(from + (to - from) * k) + '%'
    if (k < 1) requestAnimationFrame(step)
  }
  step(start)
}
function ring(provider, window) {
  const key = provider.id + '.' + window.id, label = F.ringLabel(window), p = window.usedPercent
  const wrap = el('div', 'rw' + (window.kind === 'extra' ? ' ex' : ''))
  const box = el('div', 'rg ' + F.level(p))
  box.setAttribute('role', 'img')
  box.setAttribute('aria-label', label + ' ' + Math.round(p) + '%')
  box.dataset.key = key
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('aria-hidden', 'true')
  for (const name of ['tk', 'pg']) {
    const circle = document.createElementNS(SVG, 'circle')
    circle.setAttribute('class', name); circle.setAttribute('cx', '50'); circle.setAttribute('cy', '50'); circle.setAttribute('r', '42')
    svg.appendChild(circle)
  }
  const value = el('div', 'rv'), number = el('b', '', '0%')
  value.append(number, el('i', '', label))
  box.append(svg, value)
  const sub = el('span', 'sb')
  const when = el('em')
  when.dataset.reset = window.resetsAt || ''
  when.textContent = F.reset(window.resetsAt, Date.now())
  sub.append(when)
  wrap.append(box, sub)
  const from = shown.has(key) ? shown.get(key) : 0
  shown.set(key, p)
  const progress = svg.lastChild
  const offset = v => String(264 * (1 - Math.min(100, Math.max(0, v)) / 100))
  progress.style.strokeDashoffset = offset(from)
  if (REDUCE) { progress.style.transition = 'none'; progress.style.strokeDashoffset = offset(p); number.textContent = Math.round(p) + '%' }
  else requestAnimationFrame(() => requestAnimationFrame(() => { progress.style.strokeDashoffset = offset(p); count(number, from, Math.round(p), 900) }))
  return wrap
}
function section(provider, index) {
  const node = el('section', 'ai')
  node.style.setProperty('--i', String(index))
  node.dataset.provider = provider.id
  const head = el('div', 'ah')
  head.append(el('span', 'gl', GLYPHS[provider.id] || '◇'), el('b', '', provider.name))
  if (provider.version) head.append(el('span', 'v', 'v' + provider.version))
  if (F.near(provider)) head.append(el('span', 'alert', '⚠ perto do limite'))
  const plan = !provider.limitsApply ? 'API' : provider.plan
  if (plan) head.append(el('span', 'plan', plan))
  node.append(head)
  const note = F.notice(provider)
  if (provider.limitsApply && provider.windows.length) {
    const rings = el('div', 'rings')
    for (const window of provider.windows) rings.append(ring(provider, window))
    node.append(rings)
  }
  if (provider.limitsApply && provider.windows.length && provider.history) node.append(charts(provider.history))
  if (note) node.append(el('p', 'note ' + note.tone, note.text))
  else if (provider.state === 'reading') node.append(el('p', 'note', 'Lendo…'))
  return node
}
// U5: the two charts of the prototype, from what staticCore observed (labelled so): the session line and the 7 days.
function charts(history) {
  const box = el('div', 'charts')
  const spark = el('div')
  spark.append(el('span', 'cl', 'consumo na sessão · observado'))
  const paths = F.sparkPaths(history.session ? history.session.points : [])
  if (paths.length) {
    const svg = document.createElementNS(SVG, 'svg')
    svg.setAttribute('class', 'sp'); svg.setAttribute('viewBox', '0 0 100 28'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true')
    for (const d of paths) {
      const area = document.createElementNS(SVG, 'path')
      area.setAttribute('class', 'ar'); area.setAttribute('d', d + 'V28H' + (d.match(/^M([\d.]+)/) || [0, 0])[1] + 'Z')
      const line = document.createElementNS(SVG, 'path')
      line.setAttribute('class', 'ln'); line.setAttribute('d', d)
      svg.append(area, line)
    }
    spark.append(svg)
    if (REDUCE) svg.classList.add('on'); else requestAnimationFrame(() => requestAnimationFrame(() => svg.classList.add('on')))
  } else spark.append(el('span', 'none-text', 'sem amostras ainda'))
  const days = el('div')
  days.append(el('span', 'cl', 'últimos 7 dias · observado'))
  const row = el('div', 'bars')
  row.setAttribute('role', 'img')
  const items = history.days ? F.bars(history.days.items) : []
  row.setAttribute('aria-label', 'Últimos 7 dias, uso observado: ' + (history.days ? history.days.items.map(F.dayLabel).join('; ') : 'sem dados'))
  items.forEach((item, k) => {
    const bar = el('i', item.absent ? 'none' : item.partial ? 'part' : '')
    bar.style.setProperty('--h', item.height + '%'); bar.style.setProperty('--k', String(k))
    bar.title = F.dayLabel(item)
    row.append(bar)
  })
  days.append(row)
  if (REDUCE) row.classList.add('on'); else requestAnimationFrame(() => requestAnimationFrame(() => row.classList.add('on')))
  box.append(spark, days)
  const wrap = el('div', 'history')
  wrap.append(box)
  const first = F.collecting(history)
  if (first) wrap.append(el('p', 'note', first))
  return wrap
}
function header() {
  const st = $('st')
  st.textContent = ''
  if (problem === 'denied') { st.append('– ', el('i', 'bad', '●'), ' sem permissão'); return }
  if (problem) { st.append('– ', el('i', 'bad', '●'), ' erro'); return }
  if (!state) { st.textContent = 'Aguardando a ponte…'; return }
  if (scanning || state.providers.some(p => p.state === 'reading')) { st.append('– ', el('i', 'ok', '●'), ' varrendo…'); return }
  st.append('– ', el('i', 'ok', '●'), ' ' + state.providers.length + (state.providers.length === 1 ? ' detectada' : ' detectadas'))
}
function render() {
  header()
  const scan = $('scan'), grid = $('grid')
  scan.textContent = ''; grid.textContent = ''
  if (problem === 'denied') { grid.append(el('div', 'empty', 'Sem permissão para ver o uso das IAs. Permita "Uso das IAs" em Permissões, no card.')); return }
  if (problem) { grid.append(el('div', 'empty', 'Não foi possível ler o uso das IAs agora.')); return }
  if (!state) return
  const ids = state.providers.map(p => p.id)
  const cmd = el('div', 'cmd', '$ which ' + (ids.length ? ids.join(' ') : '…'))
  if (scanning) cmd.append(el('span', 'cur'))
  const chips = el('div', 'chips')
  for (const p of state.providers) { const chip = el('span', 'chip', '✓ ' + p.id); if (p.version) chip.append(' ', el('i', '', p.version)); chips.append(chip) }
  scan.append(cmd, chips)
  if (!state.providers.length) { grid.append(el('div', 'empty', 'Nenhuma IA detectada. Instale uma CLI compatível (ou ligue-a em Configurações → Uso das IAs) e varra de novo.')); return }
  state.providers.forEach((p, i) => grid.append(section(p, i)))
  tick()
}
// Every second: the reset countdowns and "atualizado há" move without a new reading.
function tick() {
  const now = Date.now()
  for (const node of document.querySelectorAll('em[data-reset]')) node.textContent = F.reset(node.dataset.reset || null, now)
  $('upd').textContent = state ? F.ago(F.latest(state.providers), now) : ''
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
