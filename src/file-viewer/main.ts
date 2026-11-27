// The File card's viewer page (contrato 6.6): main navigates the isolated guest here with ?format=pdf|txt, the bytes
// are at ../revision (this view's and generation's snapshot), commands arrive as a window event and every event leaves
// as a console line. Commands that come while the document loads wait for it, the last of each kind winning.
import './viewer.css'
import { COMMAND_EVENT, emit, parseCommand, searchResults, selection } from './host'
import { decodeText } from './text-decode'
import { TxtView } from './txt-view'
import type { DocumentView, ViewError } from './view'
import type { FileViewCommand } from '../../packages/protocol/file'

const root = document.getElementById('view')!
const notice = document.getElementById('notice')!
let view: DocumentView | null = null
const waiting = new Map<FileViewCommand['type'], FileViewCommand>()
let searchSeq = 0

function run(command: FileViewCommand) {
  if (!view) { waiting.set(command.type, command); return }
  if (command.type === 'zoom') view.zoom(command.scale)
  else if (command.type === 'goTo') view.goTo(command.page)
  else {
    const seq = ++searchSeq, current = view
    void current.search(command.query).then(matches => { if (seq === searchSeq) emit(searchResults(matches)) }, () => {})
  }
}
window.addEventListener(COMMAND_EVENT, event => { const command = parseCommand((event as CustomEvent).detail); if (command) run(command) })

const pages = (page: number, total: number) => emit({ type: 'pages', page, total })
const say = (text: string) => { notice.textContent = text; notice.hidden = false }

async function load() {
  const format = new URLSearchParams(location.search).get('format')
  let bytes: ArrayBuffer
  try {
    const response = await fetch(new URL('../revision', location.href))
    if (!response.ok) throw new Error(String(response.status))
    bytes = await response.arrayBuffer()
  } catch { return fail('load_failed') }
  if (format === 'txt') view = new TxtView(decodeText(new Uint8Array(bytes)).lines, root, { pages })
  else if (format === 'pdf') {
    try {
      const { openPdf } = await import('./pdf-view')
      view = await openPdf(bytes, root, { pages, noText: () => say('Este PDF não tem texto selecionável (provavelmente digitalizado): dá para ver as páginas, mas não buscar nem copiar o texto.') })
    } catch (error) { return fail(typeof error === 'string' ? error as ViewError : 'load_failed') }
  } else return fail('invalid_document')
  emit({ type: 'ready' })
  for (const type of ['zoom', 'goTo', 'search'] as const) { const command = waiting.get(type); if (command) run(command) }
  waiting.clear()
}
const MESSAGES: Record<ViewError, string> = {
  load_failed: 'Não foi possível carregar a prévia.',
  invalid_document: 'O arquivo não pôde ser lido: pode estar corrompido ou não ser do formato indicado.',
  password_required: 'Este PDF está protegido por senha.'
}
function fail(code: ViewError) {
  root.replaceChildren()
  say(MESSAGES[code])
  emit({ type: 'error', code })
}

// What the reader selected, said once it settles (for the card; empty clears).
let selectionTimer: ReturnType<typeof setTimeout> | undefined, lastSelection = ''
document.addEventListener('selectionchange', () => {
  clearTimeout(selectionTimer)
  selectionTimer = setTimeout(() => {
    const current = document.getSelection(), text = current?.toString() ?? ''
    const event = selection(text, text ? view?.pageOf(current?.anchorNode ?? null) ?? null : null)
    const key = `${event.page}:${event.text}`
    if (key !== lastSelection) { lastSelection = key; emit(event) }
  }, 250)
})
// Nothing here navigates: a dropped file or a link-like gesture stays on the page (main denies navigation anyway).
for (const type of ['dragover', 'drop'] as const) window.addEventListener(type, event => event.preventDefault())

void load()
