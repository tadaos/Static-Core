// Modelo do estúdio: settings (saudacao, mostrarTema), theme.get(), os eventos theme e settings e expose.
const $ = id => document.getElementById(id)
let settings = {}, accent = '', cliques = 0

// Desenha a página a partir das configurações e do tema atuais.
function render() {
  $('greeting').textContent = settings.saudacao || 'Olá'
  $('theme').hidden = settings.mostrarTema === false || !accent
  $('accent').textContent = accent
  $('count').textContent = String(cliques)
}

// Publica um valor para os agentes ligados ao card (stcore component read). Só quando ele muda, nunca em loop.
const publicar = (key, value) => staticcore.expose(key, value).catch(error => console.warn('expose ' + key + ':', error.message))

// Espera o SDK (ele só existe depois do handshake com o app).
const waiting = setInterval(async () => {
  if (!window.staticcore) return
  clearInterval(waiting)
  $('state').textContent = 'Conectado'
  console.log('Olá conectado')
  // Valores que o usuário definiu em Configurações (ou os defaults do component.json).
  settings = await staticcore.settings.get()
  // Tokens --stcore-* atuais, os mesmos de /__sdk/theme.css.
  accent = (await staticcore.theme.get())['--stcore-accent'] || ''
  render()
  publicar('saudacao', settings.saudacao || 'Olá')
  publicar('contador', cliques)
  // O tema mudou no app: o SDK já aplicou as variáveis; aqui só o texto.
  staticcore.on('theme', theme => { accent = theme['--stcore-accent'] || ''; render() })
  // O usuário salvou Configurações: chega o conjunto inteiro.
  staticcore.on('settings', value => { settings = value; render(); publicar('saudacao', settings.saudacao || 'Olá') })
  // Cada clique publica o contador novo (o último valor vence; o app não guarda nada entre recargas).
  $('add').disabled = false
  $('add').addEventListener('click', () => { cliques++; render(); publicar('contador', cliques) })
}, 50)

// Esc dentro da página devolve o card ao canvas.
addEventListener('keydown', event => { if (event.key === 'Escape' && window.staticcore) staticcore.escape() })
