// Modelo do estúdio: settings (saudacao, mostrarTema), theme.get() e os eventos theme e settings.
const $ = id => document.getElementById(id)
let settings = {}, accent = ''

// Desenha a página a partir das configurações e do tema atuais.
function render() {
  $('greeting').textContent = settings.saudacao || 'Olá'
  $('theme').hidden = settings.mostrarTema === false || !accent
  $('accent').textContent = accent
}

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
  // O tema mudou no app: o SDK já aplicou as variáveis; aqui só o texto.
  staticcore.on('theme', theme => { accent = theme['--stcore-accent'] || ''; render() })
  // O usuário salvou Configurações: chega o conjunto inteiro.
  staticcore.on('settings', value => { settings = value; render() })
}, 50)

// Esc dentro da página devolve o card ao canvas.
addEventListener('keydown', event => { if (event.key === 'Escape' && window.staticcore) staticcore.escape() })
