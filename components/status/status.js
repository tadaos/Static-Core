// A public JSON status endpoint (§6.4, a factory component): GitHub's status page summary, through http.request (the
// app's network, no logins), read when the card opens, every 5 minutes and on Atualizar. Without the network
// permission for its origin it says so.
const ENDPOINT = 'https://www.githubstatus.com/api/v2/status.json'
const INDICATORS = { none: 'Tudo operando', minor: 'Problema menor', major: 'Problema grave', critical: 'Fora do ar', maintenance: 'Em manutenção' }
const $ = id => document.getElementById(id)
const say = text => { $('state').textContent = text }
let busy = false
async function refresh() {
  if (busy) return
  busy = true
  $('refresh').disabled = true
  say('Consultando…')
  try {
    const response = await window.staticcore.http.request({ url: ENDPOINT, headers: { accept: 'application/json' } })
    if (response.status !== 200) throw new Error('status_' + response.status)
    const value = JSON.parse(response.body)
    const indicator = typeof value?.status?.indicator === 'string' ? value.status.indicator : 'unknown'
    $('summary').dataset.indicator = indicator
    $('summary').textContent = INDICATORS[indicator] ?? String(value?.status?.description ?? 'Desconhecido').slice(0, 120)
    const at = Date.parse(value?.page?.updated_at)
    $('updated').textContent = Number.isFinite(at) ? `Atualizado pela página em ${new Date(at).toLocaleString('pt-BR')}` : ''
    say(`Consultado às ${new Date().toLocaleTimeString('pt-BR')}`)
  } catch (error) {
    say(error && error.message === 'component_permission_denied'
      ? 'Sem permissão de rede para www.githubstatus.com. Permita em Permissões, no card.'
      : 'Não foi possível consultar o status agora.')
  } finally {
    busy = false
    $('refresh').disabled = false
  }
}
addEventListener('DOMContentLoaded', () => { $('refresh').addEventListener('click', () => void refresh()) })
addEventListener('keydown', event => { if (event.key === 'Escape' && window.staticcore) window.staticcore.escape() })
const waiting = setInterval(() => {
  if (!window.staticcore) return
  clearInterval(waiting)
  void refresh()
  setInterval(() => void refresh(), 5 * 60 * 1000)
}, 50)
