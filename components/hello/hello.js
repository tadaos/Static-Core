// The smallest component (§6.4, B2 part 1): it uses the SDK only for the handshake and says when the port arrived.
// Esc inside the page gives the card back to the canvas (host.escape).
const state = () => document.getElementById('state')
const waiting = setInterval(() => {
  if (!window.staticcore) return
  clearInterval(waiting)
  state().textContent = 'Conectado'
}, 50)
addEventListener('keydown', event => { if (event.key === 'Escape' && window.staticcore) window.staticcore.escape() })
