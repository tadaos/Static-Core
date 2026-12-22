// The File card's viewer page (contrato 6.6): main navigates the isolated guest here with ?format=pdf|txt, the bytes
// are at ../revision (this view's and generation's snapshot), commands arrive as a window event and every event leaves
// as a console line. Commands that come while the document loads wait for it, the last of each kind winning.
import './viewer.css'
import { applyTheme, cellSelection, COMMAND_EVENT, emit, parseCommand, searchResults, selection, themeFromQuery } from './host'
import { decodeText } from './text-decode'
import { TxtDocument } from './txt-doc'
import type { DocumentView, ViewError, ViewReport } from './view'
import type { CellSelection } from './xlsx-view'
import type { FileViewCommand } from '../../packages/protocol/file'

const root = document.getElementById('view')!
const notice = document.getElementById('notice')!
const params = new URLSearchParams(location.search)
// The user's theme from the first paint (main puts it in the query, F1b); later changes come as theme commands.
const initialTheme = themeFromQuery(params)
if (initialTheme) applyTheme(document.documentElement, initialTheme)
let view: DocumentView | null = null
// Commands waiting for the document, the last of each slot winning (zoom and fit share the scale's).
type Slot = 'wrap' | 'scale' | 'goTo' | 'search'
const waiting = new Map<Slot, FileViewCommand>()
let searchSeq = 0

function run(command: FileViewCommand) {
  if (command.type === 'theme') return applyTheme(document.documentElement, command)
  if (!view) { waiting.set(command.type === 'zoom' || command.type === 'fit' ? 'scale' : command.type, command); return }
  switch (command.type) {
    case 'zoom': return view.zoom(command.scale)
    case 'fit': return view.fit()
    case 'goTo': return command.cell && view.goToCell ? void view.goToCell(command.sheet ?? command.page, command.cell) : view.goTo(command.page, command.match)
    case 'wrap': return view.wrap?.(command.on)
    case 'search': {
      const seq = ++searchSeq, current = view
      void current.search(command.query).then(matches => { if (seq === searchSeq) emit(searchResults(matches, undefined, current.describe?.bind(current))) }, () => {})
    }
  }
}
window.addEventListener(COMMAND_EVENT, event => { const command = parseCommand((event as CustomEvent).detail); if (command) run(command) })

const report: ViewReport = { pages: (page, total) => emit({ type: 'pages', page, total }), zoom: (scale, fit) => emit({ type: 'zoom', scale, fit }) }
const say = (text: string) => { notice.textContent = text; notice.hidden = false }

async function load() {
  const format = params.get('format')
  let bytes: ArrayBuffer
  try {
    const response = await fetch(new URL('../revision', location.href))
    if (!response.ok) throw new Error(String(response.status))
    bytes = await response.arrayBuffer()
  } catch { return fail('load_failed') }
  if (format === 'txt') view = new TxtDocument(decodeText(new Uint8Array(bytes)).lines, root, report)
  else if (format === 'docx' || format === 'pptx') {
    try {
      // Office documents (F3): the viewer for each format loads only when it is the one shown.
      view = format === 'docx' ? await (await import('./docx-view')).openDocx(bytes, root, report, say) : await (await import('./pptx-view')).openPptx(bytes, root, report, say)
    } catch (error) { return fail(typeof error === 'string' ? error as ViewError : 'invalid_document') }
  } else if (format === 'xlsx') {
    try {
      // F6: the grid; a selected cell is the selection (its shown text, its sheet as the unit).
      const { openXlsx } = await import('./xlsx-view')
      view = await openXlsx(bytes, root, { ...report, cell: picked => emitCell(picked) }, params.get('rest') !== '0')
    } catch (error) { return fail(typeof error === 'string' ? error as ViewError : 'invalid_document') }
  } else if (format === 'pdf') {
    try {
      const { openPdf } = await import('./pdf-view')
      // A scanned PDF (no text on any page): the card says so in its band (F1b), the page only shows it.
      view = await openPdf(bytes, root, { ...report, noText: () => emit({ type: 'noText' }) })
    } catch (error) { return fail(typeof error === 'string' ? error as ViewError : 'load_failed') }
  } else return fail('invalid_document')
  emit({ type: 'ready' })
  for (const slot of ['wrap', 'scale', 'goTo', 'search'] as const) { const command = waiting.get(slot); if (command) run(command) }
  waiting.clear()
}
const MESSAGES: Record<ViewError, string> = {
  load_failed: 'Não foi possível carregar a prévia.',
  invalid_document: 'O arquivo não pôde ser lido: pode estar corrompido ou não ser do formato indicado.',
  password_required: 'Este arquivo está protegido por senha.',
  limit_exceeded: 'O conteúdo compactado do arquivo passa dos limites da prévia.'
}
function fail(code: ViewError) {
  root.replaceChildren()
  say(MESSAGES[code])
  emit({ type: 'error', code })
}

// What the reader selected, said once it settles (for the card; empty clears). A spreadsheet's selection is a cell,
// said by the grid (F6), never the text selected in its formula bar.
let selectionTimer: ReturnType<typeof setTimeout> | undefined, lastSelection = ''
function emitCell(picked: CellSelection | null) {
  const event = picked ? cellSelection(picked.text, picked.sheet, picked.cell, picked.name) : selection('', null)
  lastSelection = `${event.page}:${event.text}`
  emit(event)
}
document.addEventListener('selectionchange', () => {
  if (params.get('format') === 'xlsx') return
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
