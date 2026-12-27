import { Fragment, type ReactNode } from 'react'
import { marked, type Token, type Tokens } from 'marked'

// A note in Ler (plano-notas-markdown K1): marked only tokenizes (GFM); this file turns the tokens into React nodes from
// a closed list of elements. Nothing goes through innerHTML: raw HTML is shown as text, a link is its text and its
// destination (nothing opens yet, K4), an image is "imagem: alt (url)" with no element that loads it (K5), a task box is
// clickable when onToggle is given and its marker was located (K3), otherwise it only shows its state. Past a size, depth or node budget the note falls back to plain text.
export const MAX_NOTE_CHARS = 65_536
export const MAX_DEPTH = 24
export const MAX_NODES = 8_000

class Budget extends Error {}

// K3: onToggle(offset) receives the offset of the '[' of that item's marker in `text` as given (CRLF and all).
// K4: onOpenLink(href) receives the token's destination exactly, only for https:// links.
// K5: the card's in-memory image state, by URL (never in the layout).
export type NoteImageState = { loading?: boolean; dataUrl?: string; error?: string }
export type NoteImages = { state(url: string): NoteImageState | undefined; show(url: string): void; hide(url: string): void }
export const imageDataUrl = (value: unknown): value is string => typeof value === 'string' && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]*={0,2}$/.test(value)
// code: draws a code block in place of the plain one (an agent's answer adds Copiar; a note has none).
export function renderNoteMarkdown(text: string, onToggle?: (offset: number) => void, onOpenLink?: (href: string) => void, images?: NoteImages, code?: (text: string) => ReactNode): ReactNode {
  if (text.length > MAX_NOTE_CHARS || tableBound(text) > MAX_NODES) return plain(text)
  try {
    const tokens = marked.lexer(text, { gfm: true })
    const offsets = onToggle ? taskOffsets(text, tokens) : null
    let nodes = 0
    // Every element costs one; a table or list pays for all its rows, cells and items before any of them is built.
    const count = (depth: number, cost = 1) => { nodes += cost; if (nodes > MAX_NODES || depth > MAX_DEPTH) throw new Budget() }
    const inline = (tokens: Token[] | undefined, depth: number): ReactNode[] => (tokens ?? []).map((token, index) => <Fragment key={index}>{inlineOne(token, depth)}</Fragment>)
    const inlineOne = (token: Token, depth: number): ReactNode => {
      count(depth)
      switch (token.type) {
        case 'strong': return <strong>{inline(token.tokens, depth + 1)}</strong>
        case 'em': return <em>{inline(token.tokens, depth + 1)}</em>
        case 'del': return <del>{inline(token.tokens, depth + 1)}</del>
        case 'codespan': return <code>{token.text}</code>
        case 'br': return <br/>
        case 'link': {
          // K4: never an <a href>. An https destination (and only with onOpenLink) is a focusable span that opens by
          // Ctrl+click or Ctrl+Enter through the main process, which validates it again; a plain click only selects.
          const link = token as Tokens.Link, href = link.href
          if (!onOpenLink || !href.startsWith('https://')) return <span className="note-md-link" title={href}>{inline(link.tokens, depth + 1)} <small>({href})</small></span>
          return <span className="note-md-link note-md-open" role="link" tabIndex={0} title="Ctrl+clique para abrir" aria-description={href}
            onClick={event => { if (event.ctrlKey || event.metaKey) { event.preventDefault(); event.stopPropagation(); onOpenLink(href) } }}
            onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); onOpenLink(href) } }}>
            {inline(link.tokens, depth + 1)} <small>({href})</small></span>
        }
        case 'image': {
          // K5: text by default. An https image gets Exibir (only with images); the <img> src is only the data URL the
          // main process returned, and only of an allowed type; the note's URL never goes into src.
          const image = token as Tokens.Image, alt = decodeEntities(image.text), href = image.href
          const label = <span className="note-md-image">imagem: {alt} ({href})</span>
          if (!images || !href.startsWith('https://')) return label
          const state = images.state(href), dataUrl = state?.dataUrl
          return <span className="note-md-figure">{label}{' '}
            {dataUrl && imageDataUrl(dataUrl)
              ? <><button type="button" className="nodrag note-md-show" onClick={() => images.hide(href)}>Ocultar</button><img className="note-md-img" src={dataUrl} alt={alt}/></>
              : <button type="button" className="nodrag note-md-show" disabled={state?.loading} onClick={() => images.show(href)}>{state?.loading ? 'Buscando…' : 'Exibir'}</button>}
            {state?.error && <small className="note-md-image-error" role="status"> {state.error}</small>}
          </span>
        }
        case 'checkbox': {
          // Clickable only when its marker was located in the original text; otherwise it only shows its state.
          const checked = Boolean((token as Tokens.Checkbox).checked), offset = offsets?.get(token)
          return offset !== undefined && onToggle
            ? <input type="checkbox" className="nodrag" checked={checked} onChange={() => onToggle(offset)} onDoubleClick={event => event.stopPropagation()} aria-label="Marcar item da lista"/>
            : <input type="checkbox" checked={checked} disabled readOnly aria-label="Item da lista"/>
        }
        case 'text': return 'tokens' in token && token.tokens?.length ? inline(token.tokens, depth + 1) : decodeEntities(token.text)
        case 'escape': return token.text
        // html and anything unknown: its source, as text.
        default: return 'raw' in token ? String(token.raw) : ''
      }
    }
    const block = (tokens: Token[], depth: number): ReactNode[] => tokens.map((token, index) => <Fragment key={index}>{blockOne(token, depth)}</Fragment>)
    const blockOne = (token: Token, depth: number): ReactNode => {
      count(depth)
      switch (token.type) {
        case 'space': return null
        case 'heading': { const Tag = `h${Math.min(6, Math.max(1, (token as Tokens.Heading).depth))}` as 'h1'; return <Tag>{inline(token.tokens, depth + 1)}</Tag> }
        case 'paragraph': return <p>{inline(token.tokens, depth + 1)}</p>
        case 'text': return <p>{'tokens' in token && token.tokens?.length ? inline(token.tokens, depth + 1) : decodeEntities(token.text)}</p>
        case 'blockquote': return <blockquote>{block((token as Tokens.Blockquote).tokens, depth + 1)}</blockquote>
        case 'code': return code ? code((token as Tokens.Code).text) : <pre><code>{(token as Tokens.Code).text}</code></pre>
        case 'hr': return <hr/>
        case 'list': {
          const list = token as Tokens.List
          count(depth + 1, list.items.length)
          const items = list.items.map((item, index) => { return <li key={index} className={item.task ? 'task' : undefined}>{listItem(item, depth + 2)}</li> })
          return list.ordered ? <ol start={typeof list.start === 'number' && list.start !== 1 ? list.start : undefined}>{items}</ol> : <ul>{items}</ul>
        }
        case 'table': {
          const table = token as Tokens.Table
          // div, table, thead, tbody, then a tr per row and a cell per column (the header is a row too).
          count(depth + 1, 4 + (table.rows.length + 1) * (1 + table.header.length))
          const align = (index: number) => table.align[index] ?? undefined
          return <div className="note-md-table"><table>
            <thead><tr>{table.header.map((cell, index) => <th key={index} style={align(index) ? { textAlign: align(index)! } : undefined}>{inline(cell.tokens, depth + 1)}</th>)}</tr></thead>
            <tbody>{table.rows.map((row, r) => <tr key={r}>{row.map((cell, index) => <td key={index} style={align(index) ? { textAlign: align(index)! } : undefined}>{inline(cell.tokens, depth + 1)}</td>)}</tr>)}</tbody>
          </table></div>
        }
        // html blocks and anything unknown: the source, as text.
        default: return <p className="note-md-raw">{'raw' in token ? String(token.raw) : ''}</p>
      }
    }
    // A tight item's children are text tokens (rendered inline); a loose item's are blocks.
    const listItem = (item: Tokens.ListItem, depth: number): ReactNode[] => item.tokens.map((token, index) => <Fragment key={index}>{
      token.type === 'checkbox' ? <>{inlineOne(token, depth)} </> : token.type === 'text' && !item.loose ? inlineOne(token, depth) : blockOne(token, depth)
    }</Fragment>)
    return block(tokens, 0)
  } catch { return plain(text) } // over budget (Budget) or a lexer failure: the text as it is

}

// marked 18 keeps character references in text tokens (&amp; stays "&amp;"; its HTML renderer leaves them to the
// browser). React shows text literally, so they are decoded here: the common named ones and numeric ones. The result is
// a React text child, never markup. Code (spans and blocks) keeps them as written, as Markdown says.
// A Map, so an inherited name (&constructor;, &__proto__;) is never a reference.
const NAMED = new Map(Object.entries({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–' }))
export function decodeEntities(text: string): string {
  return text.replace(/&(#\d{1,7}|#[xX][\da-fA-F]{1,6}|[a-zA-Z]+);/g, (match, body: string) => {
    if (body[0] !== '#') return NAMED.get(body) ?? match
    const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '�'
  })
}

// marked.lexer builds a table whole and pads every row to the header's width, before any budget here can count it: a
// wide header over many short rows (with or without '|': any line until a blank one is a row) would be millions of
// cells inside the size cap. So, before tokenizing, an upper bound of the cells of every table that could start: a line
// that could be a delimiter row (only space, tab, > | : - * + digits . ) and at least one '-'; a superset, so a table
// inside a quote or a list is counted too) makes columns = max('|' of the line before, '|' of it) + 1 and rows = the
// lines after it until a blank one; the bound sums columns × (rows + 2). Line breaks are the lexer's (\r\n, \r, \n).
const DELIMITER = /^[ \t>|:\-*+\d.)]*-[ \t>|:\-*+\d.)]*$/
const pipes = (line: string) => { let count = 0; for (let index = 0; index < line.length; index++) if (line.charCodeAt(index) === 124) count++; return count }
export function tableBound(text: string): number {
  const lines = text.split(/\r\n|\r|\n/)
  // untilBlank[i]: how many lines from i on come before the first blank one (computed backwards: linear, not quadratic).
  const untilBlank = new Array<number>(lines.length + 1).fill(0)
  for (let index = lines.length - 1; index >= 0; index--) untilBlank[index] = lines[index].length ? untilBlank[index + 1] + 1 : 0 // only an empty line ends it: the lexer keeps a row of U+00A0
  let bound = 0
  for (let index = 0; index < lines.length; index++) {
    if (!DELIMITER.test(lines[index])) continue
    const columns = Math.max(index ? pipes(lines[index - 1]) : 0, pipes(lines[index])) + 1
    bound += columns * (untilBlank[index + 1] + 2)
    if (bound > MAX_NODES) return bound
  }
  return bound
}

// K3: the lexer gives an item only its raw (dedented inside lists, without the '>' inside quotes, CRLF already LF), so
// the markers are found again in the original text: every line (outside a fenced block) that starts, after any '>' and
// list bullets, with '[ ]'/'[x]' then space and text, as the lexer requires. The k-th task item of the lexer (document
// order) is paired with the k-th such line only when the counts agree and each pair has the same state and the same rest
// of line; any disagreement makes every box of the note read-only (never a guess at which marker a click means).
const TASK_LINE = /^((?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+)\[([ xX])\][ \t]+(\S.*)$/
const FENCE_LINE = /^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})/
export function taskMarkers(text: string): { offset: number; checked: boolean; rest: string }[] {
  const markers: { offset: number; checked: boolean; rest: string }[] = []
  let fence = ''
  for (let start = 0; start <= text.length;) {
    const lineBreak = /\r\n|\r|\n/g; lineBreak.lastIndex = start
    const found = lineBreak.exec(text), end = found ? found.index : text.length
    const line = text.slice(start, end)
    const opening = FENCE_LINE.exec(line)
    if (fence) { if (opening && opening[1][0] === fence[0] && opening[1].length >= fence.length) fence = '' }
    else if (opening) fence = opening[1]
    else { const task = TASK_LINE.exec(line); if (task) markers.push({ offset: start + task[1].length, checked: task[2] !== ' ', rest: task[3].trimEnd() }) }
    if (!found) break
    start = end + found[0].length
  }
  return markers
}
// Keyed by the item's checkbox token (in a loose item it sits inside the paragraph, not in the item's own tokens).
function taskOffsets(text: string, tokens: Token[]): Map<Token, number> | null {
  const items: Tokens.ListItem[] = []
  marked.walkTokens(tokens, token => { if (token.type === 'list_item' && (token as Tokens.ListItem).task) items.push(token as Tokens.ListItem) })
  const markers = taskMarkers(text)
  if (items.length !== markers.length) return null
  const offsets = new Map<Token, number>()
  for (let index = 0; index < items.length; index++) {
    const first = items[index].raw.split('\n')[0], marker = /\[([ xX])\][ \t]+/.exec(first)
    if (!marker || (marker[1] !== ' ') !== markers[index].checked || first.slice(marker.index + marker[0].length).trimEnd() !== markers[index].rest) return null
    // The item's own checkbox: the first one under it that is not inside a nested item.
    let box: Token | undefined
    const find = (list: Token[] | undefined) => { for (const token of list ?? []) { if (box) return; if (token.type === 'checkbox') box = token; else if (token.type !== 'list' && 'tokens' in token) find(token.tokens) } }
    find(items[index].tokens)
    if (!box) return null
    offsets.set(box, markers[index].offset)
  }
  return offsets
}
// The text with the marker at offset flipped, or null when offset is not a task marker of this exact text.
export function toggleTask(text: string, offset: number): string | null {
  const marker = taskMarkers(text).find(candidate => candidate.offset === offset)
  if (!marker || !/^\[[ xX]\]$/.test(text.slice(offset, offset + 3))) return null
  return text.slice(0, offset + 1) + (marker.checked ? ' ' : 'x') + text.slice(offset + 2)
}

function plain(text: string): ReactNode { return <pre className="note-md-plain">{text}</pre> }
