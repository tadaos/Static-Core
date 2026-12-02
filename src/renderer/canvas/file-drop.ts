// Files dragged from the Explorer onto the canvas (plano-arquivos §6, F3): routed by extension before the component
// import. A single .json is still a component for the Studio's review; documents open as File cards through main
// (which checks the path and the real type again); anything else is refused with what the canvas accepts.

// What main's file:open-dropped takes: the card's formats and the Office ones it opens in a blocked state
// (formato antigo, macros) so the card can offer Abrir no aplicativo.
export const FILE_CARD_EXTENSIONS = ['pdf', 'txt', 'docx', 'pptx', 'doc', 'ppt', 'docm', 'pptm'] as const
export const MAX_DROPPED = 8
const extension = (name: string) => /\.([^.\\/]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''
export const opensAsFile = (name: string) => (FILE_CARD_EXTENSIONS as readonly string[]).includes(extension(name))

export type DropRoute<F> =
  | { kind: 'import' }
  | { kind: 'files'; open: F[]; refused: string[]; extra: number }
  | { kind: 'refused'; message: string }

export function routeDrop<F extends { name: string }>(files: readonly F[]): DropRoute<F> {
  if (!files.length) return { kind: 'refused', message: 'Nada foi solto.' }
  if (files.length === 1 && extension(files[0].name) === 'json') return { kind: 'import' }
  const open = files.filter(file => opensAsFile(file.name))
  if (!open.length) {
    const xlsx = files.some(file => /^xls[xm]?$/.test(extension(file.name)))
    return { kind: 'refused', message: xlsx ? 'Planilhas ainda não abrem no card de Arquivo. Solte PDF, TXT, Word (.docx) ou PowerPoint (.pptx).'
      : 'Solte PDF, TXT, Word (.docx) ou PowerPoint (.pptx) para abrir um Arquivo, ou um único .json de componente.' }
  }
  return { kind: 'files', open: open.slice(0, MAX_DROPPED), refused: files.filter(file => !opensAsFile(file.name)).map(file => file.name), extra: Math.max(0, open.length - MAX_DROPPED) }
}
// Several files open in a cascade from the drop point.
export const cascade = (at: { x: number; y: number }, index: number) => ({ x: Math.round(at.x + index * 32), y: Math.round(at.y + index * 32) })

// What a refused drop says (main's error codes from file:open-dropped).
export function dropError(error: unknown): string {
  const text = String(error instanceof Error ? error.message : error)
  if (/file_invalid_path/.test(text)) return 'caminho recusado (só arquivos locais acessíveis: sem rede, atalhos ou junções).'
  if (/file_unsupported/.test(text)) return 'formato não suportado pelo card de Arquivo.'
  if (/file_limit_exceeded/.test(text)) return 'arquivo grande demais.'
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

// While an OS file drag is over the window, pages inside cards (a Portal's or File's webview, a component's iframe,
// a terminal) let it through to the canvas, so the canvas can say "solte fora dos cards" over any card. A counter
// of enter/leave on the window, cleared on drop, end and a quiet timeout (a drag cancelled outside the window).
export function trackFileDrags(target: Window = window): () => void {
  let depth = 0, quiet: ReturnType<typeof setTimeout> | undefined
  const body = target.document.body
  const files = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files')
  const clear = () => { depth = 0; clearTimeout(quiet); body.classList.remove('os-file-drag') }
  const enter = (event: DragEvent) => { if (!files(event)) return; depth++; body.classList.add('os-file-drag') }
  const leave = (event: DragEvent) => { if (!files(event)) return; depth = Math.max(0, depth - 1); if (!depth) clear() }
  const over = (event: DragEvent) => { if (!files(event)) return; clearTimeout(quiet); quiet = setTimeout(clear, 1500) }
  target.addEventListener('dragenter', enter, true); target.addEventListener('dragleave', leave, true)
  target.addEventListener('dragover', over, true); target.addEventListener('drop', clear, true); target.addEventListener('dragend', clear, true)
  return () => {
    clear()
    target.removeEventListener('dragenter', enter, true); target.removeEventListener('dragleave', leave, true)
    target.removeEventListener('dragover', over, true); target.removeEventListener('drop', clear, true); target.removeEventListener('dragend', clear, true)
  }
}
