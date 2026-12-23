// Uso das IAs: pure formatting rules (no DOM), loaded before usage.js and tested in src/main/components/usage-format.test.ts.
(function () {
  const pad = n => (n < 10 ? '0' : '') + n
  const DAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']
  // Thresholds of the SPEC: up to 59% support color, 60–84% main color, 85%+ error color and "perto do limite".
  const level = p => (p >= 85 ? 'hi' : p >= 60 ? 'mid' : '')
  // The rings show what is left of the window; the host sends what was used (it may pass 100). Colors still go by use.
  const remaining = p => Math.min(100, Math.max(0, 100 - Math.round(p)))
  const near = provider => provider.limitsApply && provider.windows.some(w => w.usedPercent >= 85)
  const ringLabel = w => (w.kind === 'session' ? 'sessão' : w.kind === 'weekly' ? 'semana' : String(w.label || 'extra'))
  // "2h 05m" / "4m 09s" under a day; otherwise the local weekday and time of the reset.
  function reset(resetsAt, now) {
    if (!resetsAt) return ''
    const at = Date.parse(resetsAt)
    if (!Number.isFinite(at)) return ''
    const s = Math.max(0, Math.round((at - now) / 1000))
    if (s < 86400) {
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60)
      return 'reseta em ' + (h > 0 ? h + 'h ' + pad(m) + 'm' : m + 'm ' + pad(s % 60) + 's')
    }
    const d = new Date(at)
    return 'reseta ' + DAYS[d.getDay()] + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  }
  function ago(sampledAt, now) {
    const at = Date.parse(sampledAt || '')
    if (!Number.isFinite(at)) return ''
    const s = Math.max(0, Math.round((now - at) / 1000))
    if (s < 2) return 'atualizado agora'
    if (s < 120) return 'atualizado há ' + s + 's'
    if (s < 7200) return 'atualizado há ' + Math.round(s / 60) + 'min'
    return 'atualizado há ' + Math.round(s / 3600) + 'h'
  }
  const clock = iso => { const d = new Date(iso); return pad(d.getHours()) + ':' + pad(d.getMinutes()) }
  const ERRORS = { timeout: 'a CLI não respondeu a tempo', output_too_large: 'resposta grande demais', invalid_output: 'resposta fora do formato esperado', spawn_failed: 'a CLI não abriu', exit_failed: 'a CLI terminou sem responder', not_signed_in: 'não logado' }
  // What a provider's section says besides (or instead of) its rings.
  function notice(p) {
    if (p.state === 'not_signed_in') return { tone: 'warn', text: 'Não logado: entre na CLI e varra de novo.' }
    if (!p.limitsApply) return { tone: '', text: 'API, sem limite de plano.' }
    if (p.state === 'stale') return { tone: 'warn', text: 'Desatualizado: última leitura às ' + clock(p.sampledAt) + (p.error ? ' (' + (ERRORS[p.error] || p.error) + ')' : '') + '.' }
    if (p.state === 'error') return { tone: 'bad', text: 'Erro de leitura: ' + (ERRORS[p.error] || 'falha desconhecida') + '.' }
    if (p.state === 'unavailable' && !p.windows.length) return { tone: '', text: p.error === 'spawn_failed' ? 'Indisponível: a CLI não abriu.' : 'Indisponível: ainda sem leitura. Use varrer.' }
    if (p.state === 'reading' && !p.windows.length) return { tone: '', text: 'Lendo…' }
    return null
  }
  // U5: the session line in a 100 × 28 box, x by time; one path per run of points (a null in the series is a gap).
  function sparkPaths(points) {
    const real = (points || []).filter(Boolean)
    if (!real.length) return []
    const t0 = Date.parse(real[0].at), t1 = Math.max(Date.parse(real[real.length - 1].at), t0 + 1)
    const x = p => (real.length === 1 ? 100 : ((Date.parse(p.at) - t0) / (t1 - t0)) * 100).toFixed(1)
    const y = p => (27 - Math.min(100, Math.max(0, p.usedPercent)) * 0.26).toFixed(1)
    const runs = [], current = []
    for (const p of points) {
      if (p) { current.push(p); continue }
      if (current.length) runs.push(current.splice(0))
    }
    if (current.length) runs.push(current.splice(0))
    return runs.map(run => run.length === 1 ? 'M' + x(run[0]) + ',' + y(run[0]) + 'h0.01' : run.map((p, i) => (i ? 'L' : 'M') + x(p) + ',' + y(p)).join(''))
  }
  // The 7 days' bars: height relative to the busiest observed day; absent days and partial ones are marked.
  function bars(items) {
    const max = Math.max(1, ...(items || []).map(d => d.rise || 0))
    return (items || []).map(d => ({ date: d.date, rise: d.rise, partial: d.partial, absent: d.rise === null, height: d.rise === null ? 100 : Math.max(3, Math.round((d.rise / max) * 100)) }))
  }
  // "coletando desde HH:MM" while every day before today is still absent (the first day of observation).
  function collecting(history) {
    if (!history || !history.since) return ''
    const items = history.days ? history.days.items : []
    return items.slice(0, -1).every(d => d.rise === null) ? 'coletando desde ' + clock(history.since) : ''
  }
  const dayLabel = d => { const [, m, day] = d.date.split('-'); return day + '/' + m + (d.rise === null ? ': sem amostra' : ': +' + d.rise + '%' + (d.partial ? ' (parcial)' : '')) }
  const latest = providers => providers.reduce((best, p) => (p.sampledAt && (!best || p.sampledAt > best) ? p.sampledAt : best), null)
  globalThis.UsageFormat = Object.freeze({ level, remaining, near, ringLabel, reset, ago, notice, latest, clock, sparkPaths, bars, collecting, dayLabel })
})()
