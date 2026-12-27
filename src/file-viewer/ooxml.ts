// What the DOCX, PPTX and XLSX previews share about an Office package: elements by local name (transitional and strict
// files use different namespaces for the same names), relationships, picture types, and a chart or a SmartArt diagram
// as lines of text, for what the previews do not draw (chart.ts reads the charts they do). Pure over a DOM parser and a
// part reader, so it is tested in node with xmldom.

export type Parts = { has(name: string): boolean; text(name: string): Promise<string> }
export type ParseXml = (text: string) => Document
export type Rel = { id: string; type: string; target: string; external: boolean }

export const elementsOf = (node: Node): Element[] => Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1)
// The descendant reached by one child of each name in turn.
export function child(el: Element | undefined, ...names: string[]): Element | undefined {
  for (const name of names) el = el && elementsOf(el).find(item => item.localName === name)
  return el
}
export const descendants = (el: Element | undefined, name: string): Element[] => el ? Array.from(el.getElementsByTagNameNS('*', name)) : []
// A relationship id attribute (r:id, r:embed, r:dm...), by namespace since the prefix is the file's choice.
export const relId = (el: Element | undefined, name = 'id') =>
  el && Array.from(el.attributes).find(attr => attr.localName === name && /\/relationships$/.test(attr.namespaceURI ?? ''))?.value

// A part path from a relationship target, relative to the part that holds the relationship (or absolute).
export function resolvePart(target: string, from: string): string | null {
  const parts = target.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const piece of target.replace(/^\//, '').split('/')) {
    if (piece === '..') { if (!parts.length) return null; parts.pop() }
    else if (piece && piece !== '.') parts.push(piece)
  }
  return parts.join('/') || null
}
export async function readRels(parts: Parts, parse: ParseXml, part: string): Promise<Rel[]> {
  const at = part.lastIndexOf('/') + 1, path = `${part.slice(0, at)}_rels/${part.slice(at)}.rels`
  if (!parts.has(path)) return []
  return elementsOf(parse(await parts.text(path)).documentElement).filter(el => el.localName === 'Relationship').map(el => ({
    id: el.getAttribute('Id') ?? '', type: el.getAttribute('Type') ?? '', target: el.getAttribute('Target') ?? '', external: el.getAttribute('TargetMode') === 'External'
  }))
}
// The part of the package a relationship points to: by id, or the first of a type. Never one outside the package.
export function relTarget(rels: Rel[], from: string, by: { id?: string; type?: string }): string | null {
  const rel = rels.find(item => !item.external && (by.type ? item.type.endsWith('/' + by.type) : !!by.id && item.id === by.id))
  return rel ? resolvePart(rel.target, from) : null
}

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' }
const extension = (path: string) => path.split('.').at(-1)!.toLowerCase()
// The type of a picture the page can draw; undefined for the others (EMF, WMF, TIFF).
export const imageType = (path: string): string | undefined => IMAGE_TYPES[extension(path)]
export const undrawable = (path: string | null) => path ? `Imagem em formato ${extension(path).toUpperCase().slice(0, 5)}, não desenhada na prévia` : 'Imagem de fora do arquivo, não carregada'

const says = (value: string) => value.trim() && Number.isFinite(Number(value)) ? Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 4 }) : value
// The points a chart cached for one of its references, by index (of several category levels, the innermost).
const points = (el: Element | undefined) => {
  const found = new Map<string, string>()
  for (const point of descendants(el, 'pt')) { const at = point.getAttribute('idx') ?? ''; if (!found.has(at)) found.set(at, child(point, 'v')?.textContent ?? '') }
  return found
}
// A chart as text: its title, then each series with the values the file saved for it.
export function chartLines(root: Element): string[] {
  const title = descendants(child(root, 'chart', 'title'), 't').map(t => t.textContent).join('').trim()
  return [title ? `Gráfico: ${title}` : 'Gráfico', ...descendants(root, 'ser').map(series => {
    const name = child(series, 'tx', 'v')?.textContent || [...points(child(series, 'tx')).values()].join(' '), categories = points(child(series, 'cat') ?? child(series, 'xVal'))
    const values = [...points(child(series, 'val') ?? child(series, 'yVal'))].map(([at, value]) => `${says(categories.get(at) ?? String(Number(at) + 1))} = ${says(value)}`)
    return `${name || 'Série'}: ${values.join('; ')}`
  })]
}
// The text of a:p paragraphs, one line each: runs, fields and line breaks.
export const paragraphText = (paragraph: Element) => elementsOf(paragraph).map(el => el.localName === 'br' ? '\n' : child(el, 't')?.textContent ?? '').join('')
export const textLines = (el: Element | undefined) => descendants(el, 'p').map(paragraphText).filter(text => text.trim())

// The text shown for charts and diagrams, per package: a part is read once however many drawings point to it, each one
// says at most GRAPHIC_CHARS, and all of them together GRAPHICS_CHARS (a small file can repeat one chart thousands of times).
const GRAPHIC_CHARS = 20_000, GRAPHICS_CHARS = 1_000_000
const graphicsOf = new WeakMap<Parts, { read: Map<string, Promise<string[]>>; left: number }>()
const clip = (lines: string[]) => {
  let left = GRAPHIC_CHARS
  const kept = lines.map(line => { const part = line.slice(0, left); left -= part.length; return part }).filter(Boolean)
  return lines.some((line, i) => line !== kept[i]) ? [...kept, '… (o restante não é mostrado na prévia)'] : kept
}
// A chart or a SmartArt diagram inside a graphicFrame, a Word drawing or a sheet's drawing, as text; null for anything else.
export async function graphicLines(parts: Parts, parse: ParseXml, rels: Rel[], from: string, graphic: Element): Promise<string[] | null> {
  const data = descendants(graphic, 'graphicData')[0], inner = data && elementsOf(data)[0]
  const kind = inner?.localName === 'chart' ? 'Gráfico' : inner?.localName === 'relIds' ? 'Diagrama' : null
  if (!kind) return null
  const path = relTarget(rels, from, { id: relId(inner, kind === 'Gráfico' ? 'id' : 'dm') })
  if (!path || !parts.has(path)) return [kind]
  let shared = graphicsOf.get(parts)
  if (!shared) graphicsOf.set(parts, shared = { read: new Map(), left: GRAPHICS_CHARS })
  let lines = shared.read.get(path)
  if (!lines) shared.read.set(path, lines = parts.text(path).then(text => { const root = parse(text).documentElement; return clip(kind === 'Gráfico' ? chartLines(root) : [kind, ...textLines(root)]) }))
  const said = await lines
  shared.left -= said.reduce((sum, line) => sum + line.length, 0)
  return shared.left < 0 ? [`${kind} (dados não mostrados: limite da prévia)`] : said
}
