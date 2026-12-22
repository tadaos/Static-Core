// A PPTX as a model of its slides, for pptx-view.ts to draw: every slide in the presentation's order (p:sldIdLst through
// its relationships, hidden ones included and flagged, as the extractor numbers slide:N), with its shapes in place,
// what it takes from its layout and master (background, decoration, positions and text styles of placeholders), its
// tables, pictures and speaker notes. The drawing is approximate: preset shapes without an outline here are boxes,
// charts and SmartArt without a saved drawing are text, animations and effects are ignored.
// Pure over a DOM parser and a part reader, so it is tested in node with xmldom. Lengths are CSS pixels.
import { child, descendants, elementsOf, graphicLines, imageType, paragraphText, readRels, relId, relTarget, resolvePart, undrawable, type ParseXml, type Parts, type Rel } from './ooxml'

export type Box = { x: number; y: number; width: number; height: number; rotate: number; flipX: boolean; flipY: boolean }
// A picture of the package, or why there is none; crop is the fraction hidden on each side (left, top, right, bottom).
export type Picture = { part: string | null; label: string; crop: [number, number, number, number] }
export type Fill = { css: string } | { picture: Picture }
export type Line = { color: string; width: number; dash: boolean }
export type Outline = 'rect' | 'round' | 'ellipse' | { path: string }
export type Run = { text: string; size: number; color: string; font?: string; bold: boolean; italic: boolean; underline: boolean; strike: boolean; shift: number }
export type Paragraph = { align: string; level: number; left: number; indent: number; before: number; after: number; line: string; bullet?: { text: string; font?: string; color?: string }; runs: Run[] }
export type Text = { paragraphs: Paragraph[]; anchor: string; insets: number[]; nowrap: boolean; vertical?: string }
export type Cell = { text: Text; fill?: Fill; lines: (Line | null)[]; columns: number; rows: number }
export type Shape = {
  box: Box; outline: Outline; fill?: Fill; line?: Line; text?: Text
  picture?: Picture; children?: Shape[]; table?: { columns: number[]; rows: { height: number; cells: Cell[] }[] }
  // What is said in the shape's place when it is not drawn.
  label?: string[]
}
export type Slide = { number: number; hidden: boolean; title: string | null; background: Fill; decoration: Shape[]; shapes: Shape[]; notes: string[]; pictures: number; graphics: number }
// total: the slides the file has; cut: the preview stopped before the end of the deck.
export type Deck = { width: number; height: number; slides: Slide[]; total: number; cut: boolean }

// What one deck may draw: slides, pieces (shapes, table cells, paragraphs, runs, points of a path) and characters. Far
// beyond a real deck; a small file can ask for much more by repeating a master's drawing on every slide.
const MAX_SLIDES = 2000, MAX_PIECES = 300_000, MAX_CHARS = 8_000_000
type Budget = { pieces: number; chars: number }
const spent = (budget: Budget) => budget.pieces <= 0 || budget.chars <= 0
// Takes from the budget; false once it is over.
function spend(budget: Budget, pieces: number, chars = 0): boolean {
  if (spent(budget)) return false
  budget.pieces -= pieces; budget.chars -= chars
  return !spent(budget)
}
// A number attribute; strict files write a percentage as "90%" where the others write 90000.
const number = (el: Element | undefined, name: string, fallback = 0) => { const text = el?.getAttribute(name) ?? '', value = Number.parseFloat(text) * (text.endsWith('%') ? 1000 : 1); return Number.isFinite(value) ? value : fallback }
// An attribute with a value; an absent or empty one is undefined.
const attr = (el: Element | undefined, name: string) => el?.getAttribute(name) || undefined
const px = (emu: number) => Math.round(emu / 95.25) / 100
const on = (value: string | null | undefined) => value === '1' || value === 'true'

// ---- Colors ----
type Theme = { colors: Map<string, string>; map: Map<string, string>; fonts: { major?: string; minor?: string } }
const PRESET: Record<string, string> = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080', grey: '808080', orange: 'FFA500', purple: '800080' }
// Lightness changed in HSL, as lumMod and lumOff ask.
function lightness([r, g, b]: number[], change: (l: number) => number): number[] {
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255, l = (max + min) / 2, d = max - min
  const next = Math.min(1, Math.max(0, change(l)))
  if (!d) return [next * 255, next * 255, next * 255]
  const s = d / (1 - Math.abs(2 * l - 1)), spread = s * (1 - Math.abs(2 * next - 1))
  return [r, g, b].map(value => ((value / 255 - min) / d * spread + next - spread / 2) * 255)
}
// The color held by an element (solidFill, a gradient stop, fontRef...).
export function colorOf(holder: Element | undefined, theme: Theme): string | undefined {
  const el = holder && elementsOf(holder).find(item => /^(srgb|scheme|sys|prst|scrgb)Clr$/.test(item.localName))
  if (!el) return undefined
  const value = el.getAttribute('val') ?? ''
  const hex = el.localName === 'schemeClr' ? theme.colors.get(theme.map.get(value) ?? value) : el.localName === 'sysClr' ? attr(el, 'lastClr') : el.localName === 'prstClr' ? PRESET[value] ?? '808080' : value
  let rgb = el.localName === 'scrgbClr' ? ['r', 'g', 'b'].map(name => number(el, name) / 100000 * 255) : /^[0-9a-f]{6}$/i.test(hex ?? '') ? [0, 2, 4].map(at => Number.parseInt(hex!.slice(at, at + 2), 16)) : null
  if (!rgb) return undefined
  let alpha = 1
  for (const change of elementsOf(el)) {
    const by = number(change, 'val', 100000) / 100000
    if (change.localName === 'lumMod') rgb = lightness(rgb, l => l * by)
    else if (change.localName === 'lumOff') rgb = lightness(rgb, l => l + by)
    else if (change.localName === 'shade') rgb = rgb.map(part => part * by)
    else if (change.localName === 'tint') rgb = rgb.map(part => 255 - (255 - part) * by)
    else if (change.localName === 'alpha') alpha = by
  }
  return `rgb(${rgb.map(part => Math.round(Math.min(255, Math.max(0, part)))).join(' ')}${alpha < 1 ? ` / ${alpha}` : ''})`
}

// ---- Parts a slide is made of ----
type Layer = { path: string; root: Element; rels: Rel[]; placeholders: Element[] }
type Context = { parts: Parts; parse: ParseXml; theme: Theme; layers: Layer[]; styles: Element | undefined; defaults: Element | undefined; tables: Map<string, Element>; size: { width: number; height: number }; slide: Slide; budget: Budget; layerOf(path: string): Promise<Layer> }

const pictureOf = (blipFill: Element | undefined, layer: Layer): Picture => {
  const blip = child(blipFill, 'blip'), crop = child(blipFill, 'srcRect')
  const part = relTarget(layer.rels, layer.path, { id: relId(blip, 'embed') })
  return { part: part && imageType(part) ? part : null, label: undrawable(part), crop: ['l', 't', 'r', 'b'].map(name => number(crop, name) / 100000) as Picture['crop'] }
}
// The fill of a shape, cell or background: undefined when it says none, null when it asks for no fill.
function fillOf(props: Element | undefined, layer: Layer, theme: Theme): Fill | null | undefined {
  if (!props) return undefined
  if (child(props, 'noFill')) return null
  const solid = colorOf(child(props, 'solidFill'), theme) ?? colorOf(child(props, 'pattFill', 'bgClr'), theme)
  if (solid) return { css: solid }
  const gradient = child(props, 'gradFill')
  if (gradient) {
    const stops = elementsOf(child(gradient, 'gsLst') ?? gradient).map(stop => [number(stop, 'pos') / 1000, colorOf(stop, theme)] as const).filter(([, color]) => color).sort((a, b) => a[0] - b[0])
    if (stops.length > 1) return { css: `linear-gradient(${number(child(gradient, 'lin'), 'ang') / 60000 + 90}deg, ${stops.map(([at, color]) => `${color} ${at}%`).join(', ')})` }
    return stops.length ? { css: stops[0][1]! } : undefined
  }
  const blip = child(props, 'blipFill')
  return blip ? { picture: pictureOf(blip, layer) } : undefined
}
function lineOf(ln: Element | undefined, theme: Theme, styled?: string): Line | undefined {
  if (child(ln, 'noFill')) return undefined
  const color = colorOf(child(ln, 'solidFill'), theme) ?? colorOf(child(ln, 'gradFill', 'gsLst', 'gs'), theme) ?? styled
  return color ? { color, width: Math.max(0.75, px(number(ln, 'w', 9525))), dash: (attr(child(ln, 'prstDash'), 'val') ?? 'solid') !== 'solid' } : undefined
}

// ---- Outlines ----
const polygon = (...at: number[][]) => ({ path: `M${at.map(([x, y]) => `${Math.round(x * 100) / 100},${Math.round(y * 100) / 100}`).join('L')}Z` })
function outlineOf(props: Element | undefined, w: number, h: number): Outline {
  const custom = child(props, 'custGeom', 'pathLst')
  if (custom) { const path = elementsOf(custom).map(item => customPath(item, w, h)).join(''); return path && !path.includes('NaN') ? { path } : 'rect' }
  const kind = attr(child(props, 'prstGeom'), 'prst') ?? 'rect', head = Math.min(w, h) / 2
  switch (kind) {
    case 'ellipse': case 'flowChartConnector': return 'ellipse'
    case 'roundRect': case 'flowChartAlternateProcess': case 'flowChartTerminator': case 'wedgeRoundRectCallout': return 'round'
    case 'triangle': return polygon([w / 2, 0], [w, h], [0, h])
    case 'rtTriangle': return polygon([0, 0], [w, h], [0, h])
    case 'diamond': case 'flowChartDecision': return polygon([w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2])
    case 'parallelogram': case 'flowChartInputOutput': return polygon([head / 2, 0], [w, 0], [w - head / 2, h], [0, h])
    case 'trapezoid': return polygon([head / 2, 0], [w - head / 2, 0], [w, h], [0, h])
    case 'hexagon': return polygon([head / 2, 0], [w - head / 2, 0], [w, h / 2], [w - head / 2, h], [head / 2, h], [0, h / 2])
    case 'homePlate': return polygon([0, 0], [w - head, 0], [w, h / 2], [w - head, h], [0, h])
    case 'chevron': return polygon([0, 0], [w - head, 0], [w, h / 2], [w - head, h], [0, h], [head, h / 2])
    case 'rightArrow': return polygon([0, h / 4], [w - head, h / 4], [w - head, 0], [w, h / 2], [w - head, h], [w - head, h * 3 / 4], [0, h * 3 / 4])
    case 'leftArrow': return polygon([w, h / 4], [head, h / 4], [head, 0], [0, h / 2], [head, h], [head, h * 3 / 4], [w, h * 3 / 4])
    case 'downArrow': return polygon([w / 4, 0], [w * 3 / 4, 0], [w * 3 / 4, h - head], [w, h - head], [w / 2, h], [0, h - head], [w / 4, h - head])
    case 'upArrow': return polygon([w / 4, h], [w * 3 / 4, h], [w * 3 / 4, head], [w, head], [w / 2, 0], [0, head], [w / 4, head])
    case 'line': case 'straightConnector1': return { path: `M0,0L${w},${h}` }
    case 'bentConnector2': return { path: `M0,0H${w}V${h}` }
    case 'bentConnector3': case 'curvedConnector3': return { path: `M0,0H${w / 2}V${h}H${w}` }
    default: return 'rect'
  }
}
// A custom path scaled to the shape. Points given by formulas (guides) are NaN here, and the shape is drawn as a box.
function customPath(path: Element, w: number, h: number): string {
  const sx = w / (number(path, 'w') || w * 9525), sy = h / (number(path, 'h') || h * 9525)
  let x = 0, y = 0
  return elementsOf(path).map(step => {
    const points = descendants(step, 'pt').map(pt => [Number(pt.getAttribute('x')) * sx, Number(pt.getAttribute('y')) * sy])
    if (points.length) [x, y] = points.at(-1)!
    const list = points.map(point => point.join(',')).join(' ')
    switch (step.localName) {
      case 'moveTo': return `M${list}`
      case 'lnTo': return `L${list}`
      case 'cubicBezTo': return `C${list}`
      case 'quadBezTo': return `Q${list}`
      case 'close': return 'Z'
      case 'arcTo': {
        const rx = Number(step.getAttribute('wR')) * sx, ry = Number(step.getAttribute('hR')) * sy
        const start = Number(step.getAttribute('stAng')) / 60000 * Math.PI / 180, sweep = Number(step.getAttribute('swAng')) / 60000 * Math.PI / 180
        // Two halves: a single arc cannot say a full turn.
        return [start + sweep / 2, start + sweep].map((end, i) => {
          const from = i ? start + sweep / 2 : start
          x += rx * (Math.cos(end) - Math.cos(from)); y += ry * (Math.sin(end) - Math.sin(from))
          return `A${rx},${ry} 0 0 ${sweep > 0 ? 1 : 0} ${x},${y}`
        }).join('')
      }
      default: return ''
    }
  }).join('')
}

// ---- Text ----
const roman = (n: number) => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
  .reduce((out, [value, sign]) => { while (n >= Number(value)) { out += sign; n -= Number(value) } return out }, '')
export function autoNumber(type: string, at: number): string {
  // The format's own range for a list number; a letter repeats at most 30 times.
  const n = Math.min(32767, Math.max(1, Math.trunc(at) || 1))
  let text = type.startsWith('alpha') ? String.fromCharCode(97 + (n - 1) % 26).repeat(Math.min(30, Math.ceil(n / 26))) : type.startsWith('roman') ? roman(n) : String(n)
  if (/^(alpha|roman)Uc/.test(type)) text = text.toUpperCase()
  return type.endsWith('ParenBoth') ? `(${text})` : type.endsWith('ParenR') ? `${text})` : type.endsWith('Plain') ? text : `${text}.`
}
// Where a text's properties come from, nearest first: list styles of the shape and of its placeholders, then (after
// the shape style's own color) the master's text styles and the presentation's defaults.
type Sources = { near: (Element | undefined)[]; far: (Element | undefined)[]; color?: string; bold?: boolean }
function textOf(body: Element | undefined, bodies: (Element | undefined)[], sources: Sources, { theme, budget }: Context): Text | undefined {
  const written = body && elementsOf(body).filter(el => el.localName === 'p' && spend(budget, 1 + el.childNodes.length, el.textContent?.length))
  if (!written?.some(p => paragraphText(p).trim())) return undefined
  const props = [body, ...bodies].map(item => child(item, 'bodyPr'))
  const setting = (name: string) => props.map(el => attr(el, name)).find(Boolean)
  const shrink = child(props[0], 'normAutofit'), scale = number(shrink, 'fontScale', 100000) / 100000
  const fontOf = (el: Element | undefined) => { const face = attr(child(el, 'latin'), 'typeface'); return face === '+mj-lt' ? theme.fonts.major : face === '+mn-lt' ? theme.fonts.minor : face }
  const counts: number[] = []
  const paragraphs = written.map((p): Paragraph => {
    const own = child(p, 'pPr'), level = Math.min(8, Math.max(0, number(own, 'lvl')))
    const levels = (list: (Element | undefined)[]) => list.map(el => child(el, `lvl${level + 1}pPr`) ?? child(el, 'defPPr'))
    const near = levels(sources.near), far = levels(sources.far), chain = [own, ...near, ...far]
    const first = <T>(pick: (el: Element) => T | undefined): T | undefined => { for (const el of chain) { const found = el && pick(el); if (found) return found } return undefined }
    const runOf = (rPr: Element | undefined, text: string): Run => {
      const nearRuns = [rPr, ...near.map(el => child(el, 'defRPr'))], farRuns = far.map(el => child(el, 'defRPr')), runs = [...nearRuns, ...farRuns]
      const value = (name: string) => runs.map(el => attr(el, name)).find(Boolean)
      const color = (list: (Element | undefined)[]) => list.map(el => colorOf(child(el, 'solidFill'), theme) ?? colorOf(child(el, 'gradFill', 'gsLst', 'gs'), theme)).find(Boolean)
      const bold = nearRuns.map(el => attr(el, 'b')).find(Boolean)
      return {
        text: value('cap') === 'all' ? text.toUpperCase() : text, size: Math.round(Number(value('sz') ?? 1800) / 75 * scale * 100) / 100,
        color: color(nearRuns) ?? sources.color ?? color(farRuns) ?? `#${theme.colors.get(theme.map.get('tx1') ?? 'dk1') ?? '000000'}`,
        font: runs.map(fontOf).find(Boolean) ?? theme.fonts.minor,
        bold: bold !== undefined ? on(bold) : sources.bold ?? on(value('b')), italic: on(value('i')), underline: !['none', undefined].includes(value('u')),
        strike: !['noStrike', undefined].includes(value('strike')), shift: Number(value('baseline') ?? 0) / 100000
      }
    }
    const runs = elementsOf(p).flatMap(el => el.localName === 'br' ? [runOf(child(el, 'rPr'), '\n')]
      : el.localName === 'r' || el.localName === 'fld' ? [runOf(child(el, 'rPr'), child(el, 't')?.textContent ?? '')]
      // An equation: its characters, without its layout.
      : descendants(el, 'oMath').length ? [runOf(undefined, descendants(el, 't').map(t => t.textContent).join(''))] : [])
    if (!runs.length) runs.push(runOf(child(p, 'endParaRPr'), ''))
    const size = runs[0].size
    const space = (name: string) => first(el => child(el, name))
    const gap = (name: string) => { const el = space(name); return child(el, 'spcPts') ? number(child(el, 'spcPts'), 'val') / 75 : number(child(el, 'spcPct'), 'val') / 100000 * size }
    const line = space('lnSpc'), points = child(line, 'spcPts')
    const bullet = first(el => elementsOf(el).find(item => /^bu(None|Char|AutoNum|Blip)$/.test(item.localName)))
    counts.length = Math.min(counts.length, level + 1)
    let sign: string | undefined
    if (bullet?.localName === 'buAutoNum') { counts[level] = (counts[level] ?? Math.min(32767, Math.max(1, number(bullet, 'startAt', 1))) - 1) + 1; sign = autoNumber(bullet.getAttribute('type') ?? '', counts[level]) }
    else { counts.length = Math.min(counts.length, level); sign = bullet?.localName === 'buChar' ? attr(bullet, 'char') ?? '•' : bullet?.localName === 'buBlip' ? '•' : undefined }
    return {
      align: ({ ctr: 'center', r: 'right', just: 'justify', dist: 'justify' } as Record<string, string>)[first(el => attr(el, 'algn')) ?? ''] ?? 'left',
      level, left: px(Number(first(el => attr(el, 'marL')) ?? 0)), indent: px(Number(first(el => attr(el, 'indent')) ?? 0)),
      before: gap('spcBef'), after: gap('spcAft'),
      line: points ? `${number(points, 'val') / 75}px` : String(Math.round(120 * (number(child(line, 'spcPct'), 'val', 100000) - number(shrink, 'lnSpcReduction')) / 100000) / 100),
      bullet: sign && runs.some(run => run.text.trim()) ? { text: sign, font: bullet?.localName === 'buChar' ? attr(first(el => child(el, 'buFont')), 'typeface') : undefined, color: colorOf(first(el => child(el, 'buClr')), theme) } : undefined,
      runs
    }
  })
  const vertical = setting('vert')
  return {
    paragraphs, anchor: ({ ctr: 'center', b: 'flex-end' } as Record<string, string>)[setting('anchor') ?? ''] ?? 'flex-start',
    insets: ([['tIns', 45720], ['rIns', 91440], ['bIns', 45720], ['lIns', 91440]] as const).map(([name, usual]) => px(Number(setting(name) ?? usual))),
    nowrap: setting('wrap') === 'none', ...(vertical && vertical !== 'horz' ? { vertical } : {})
  }
}

// ---- Shapes ----
const nonVisual = (el: Element) => elementsOf(el).find(item => /^nv.*Pr$/.test(item.localName))
const placeholder = (el: Element) => child(nonVisual(el), 'nvPr', 'ph')
const nameOf = (el: Element) => child(nonVisual(el), 'cNvPr')?.getAttribute('name') ?? ''
const treeOf = (root: Element) => child(root, 'cSld', 'spTree')
const isTitle = (type: string | null | undefined) => type === 'title' || type === 'ctrTitle'
// The layout's and the master's version of a slide's placeholder: by index, then by type (body stands for the others).
function inheritedFrom(ph: Element, layers: Layer[]): Element[] {
  const type = attr(ph, 'type') ?? 'body', index = ph.getAttribute('idx')
  const same = (a: string, b: string) => a === b || isTitle(a) && isTitle(b)
  return layers.slice(1).flatMap((layer, depth) => {
    const all = layer.placeholders, typeOf = (item: Element) => attr(item, 'type') ?? 'body'
    const found = (!depth && index ? all.find(item => item.getAttribute('idx') === index) : undefined) ?? all.find(item => same(typeOf(item), type))
      ?? (['subTitle', 'obj', 'chart', 'tbl', 'pic', 'dgm', 'media'].includes(type) ? all.find(item => typeOf(item) === 'body') : undefined)
    const shape = found?.parentNode?.parentNode?.parentNode
    return shape ? [shape as Element] : []
  })
}
function boxOf(xfrm: Element | undefined): Box | undefined {
  const off = child(xfrm, 'off'), ext = child(xfrm, 'ext')
  return off && ext ? { x: px(number(off, 'x')), y: px(number(off, 'y')), width: px(number(ext, 'cx')), height: px(number(ext, 'cy')), rotate: number(xfrm, 'rot') / 60000, flipX: on(xfrm?.getAttribute('flipH')), flipY: on(xfrm?.getAttribute('flipV')) } : undefined
}

async function tableOf(tbl: Element, layer: Layer, context: Context): Promise<Shape['table']> {
  const { theme } = context, props = child(tbl, 'tblPr'), id = child(props, 'tableStyleId')?.textContent
  const style = context.tables.get(id ?? '')
  const headed = on(props?.getAttribute('firstRow')), banded = on(props?.getAttribute('bandRow'))
  return {
    columns: elementsOf(child(tbl, 'tblGrid') ?? tbl).filter(el => el.localName === 'gridCol').map(el => px(number(el, 'w'))),
    rows: elementsOf(tbl).filter(el => el.localName === 'tr' && spend(context.budget, 1)).map((tr, r) => ({
      height: px(number(tr, 'h')),
      cells: elementsOf(tr).filter(el => el.localName === 'tc' && !on(el.getAttribute('hMerge')) && !on(el.getAttribute('vMerge')) && spend(context.budget, 1)).map(tc => {
        const parts = [headed && !r ? 'firstRow' : null, banded && (r - (headed ? 1 : 0)) % 2 === 0 ? 'band1H' : null, 'wholeTbl'].flatMap(name => (name && child(style, name)) || [])
        const own = child(tc, 'tcPr'), fill = fillOf(own, layer, theme), words = parts.map(part => child(part, 'tcTxStyle'))
        const color = words.map(el => colorOf(el, theme) ?? colorOf(child(el, 'fontRef'), theme)).find(Boolean), bold = words.some(el => el?.getAttribute('b') === 'on')
        const text = textOf(child(tc, 'txBody'), [], { near: [], far: [context.defaults], color, ...(bold ? { bold } : {}) }, context) ?? { paragraphs: [], anchor: 'flex-start', insets: [], nowrap: false }
        const anchor = own?.getAttribute('anchor')
        return {
          text: { ...text, anchor: anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : 'top', insets: ([['marT', 45720], ['marR', 91440], ['marB', 45720], ['marL', 91440]] as const).map(([name, usual]) => px(number(own, name, usual))) },
          fill: (fill === undefined ? parts.map(part => fillOf(child(part, 'tcStyle', 'fill'), layer, theme)).find(Boolean) : fill) ?? undefined,
          lines: ['lnT', 'lnR', 'lnB', 'lnL'].map(side => child(own, side) ? lineOf(child(own, side), theme) ?? null : style ? { color: 'rgb(255 255 255 / .6)', width: 1, dash: false } : null),
          columns: number(tc, 'gridSpan', 1), rows: number(tc, 'rowSpan', 1)
        }
      })
    }))
  }
}

async function shapeOf(el: Element, layer: Layer, context: Context): Promise<Shape | null> {
  const { theme, slide } = context
  if (on(child(nonVisual(el), 'cNvPr')?.getAttribute('hidden'))) return null
  if (el.localName === 'grpSp') {
    const xfrm = child(el, 'grpSpPr', 'xfrm'), start = child(xfrm, 'chOff'), span = child(xfrm, 'chExt')
    const box = boxOf(xfrm) ?? { x: 0, y: 0, ...context.size, rotate: 0, flipX: false, flipY: false }
    const x = px(number(start, 'x')), y = px(number(start, 'y')), sx = box.width / (px(number(span, 'cx')) || box.width || 1), sy = box.height / (px(number(span, 'cy')) || box.height || 1)
    const children = (await shapesOf(el, layer, context)).map(shape => scaled(shape, x, y, sx || 1, sy || 1))
    return { box, outline: 'rect', children }
  }
  const ph = placeholder(el), type = attr(ph, 'type'), inherited = ph && layer === context.layers[0] ? inheritedFrom(ph, context.layers) : []
  const box = [el, ...inherited].map(item => boxOf(child(item, 'spPr', 'xfrm') ?? child(item, 'xfrm'))).find(Boolean) ?? { x: 0, y: 0, ...context.size, rotate: 0, flipX: false, flipY: false }
  if (el.localName === 'graphicFrame') {
    const table = child(el, 'graphic', 'graphicData', 'tbl')
    if (table) return { box, outline: 'rect', table: await tableOf(table, layer, context) }
    const drawing = await diagramOf(el, layer, context)
    if (drawing) return { box, outline: 'rect', children: drawing }
    const lines = await graphicLines(context.parts, context.parse, layer.rels, layer.path, el)
    if (lines) { slide.graphics++; spend(context.budget, lines.length, lines.join('').length); return { box, outline: 'rect', label: lines } }
    // An embedded object shows the picture saved for it.
    const picture = descendants(el, 'pic')[0]
    if (picture) return await shapeOf(picture, layer, context).then(shape => shape && { ...shape, box })
    slide.graphics++
    return { box, outline: 'rect', label: ['Objeto não desenhado na prévia'] }
  }
  const props = child(el, 'spPr'), style = child(el, 'style'), reference = (name: string) => number(child(style, name), 'idx') ? colorOf(child(style, name), theme) : undefined
  // Long custom paths and gradients weigh as many pieces.
  spend(context.budget, Math.floor(descendants(props, '*').length / 10))
  const line = [props, ...inherited.map(item => child(item, 'spPr'))].map(item => child(item, 'ln')).find(Boolean)
  const base = { box, outline: outlineOf(props, box.width, box.height), line: lineOf(line, theme, reference('lnRef')) }
  if (el.localName === 'pic') {
    const picture = pictureOf(child(el, 'blipFill'), layer)
    if (!picture.part) slide.pictures++
    return { ...base, picture }
  }
  const fills = [props, ...inherited.map(item => child(item, 'spPr'))].map(item => fillOf(item, layer, theme)), styled = reference('fillRef')
  const fill = fills.find(item => item !== undefined) ?? (fills.every(item => item === undefined) && styled ? { css: styled } : undefined)
  // A ring or an arc as a round outline: its box filled would cover what is inside.
  const ring = fill && 'css' in fill && /^(donut|blockArc|circularArrow|leftCircularArrow)$/.test(attr(child(props, 'prstGeom'), 'prst') ?? '')
    ? { outline: 'ellipse' as const, line: { color: fill.css, width: Math.min(box.width, box.height) / 20, dash: false }, fill: undefined } : null
  const kind = !ph ? 'otherStyle' : isTitle(type) ? 'titleStyle' : ['dt', 'ftr', 'sldNum'].includes(type ?? '') ? 'otherStyle' : 'bodyStyle'
  const bodies = inherited.map(item => child(item, 'txBody')), body = child(el, 'txBody')
  const text = textOf(body, bodies, { near: [body, ...bodies].map(item => child(item, 'lstStyle')), far: [child(context.styles, kind), context.defaults], color: colorOf(child(style, 'fontRef'), theme) }, context)
  if (text && layer === context.layers[0] && slide.title === null && (isTitle(type) || /^(t[ií]tulo|title)\b/i.test(nameOf(el))))
    slide.title = text.paragraphs.map(p => p.runs.map(run => run.text).join('')).join(' ').replace(/\s+/g, ' ').trim()
  return text || fill || base.line ? { ...base, fill, ...ring, text } : null
}
// A shape of a group, from the group's coordinates to pixels inside its box.
function scaled(shape: Shape, x: number, y: number, sx: number, sy: number): Shape {
  const { box, outline } = shape, width = box.width * sx, height = box.height * sy
  const within = shape.children?.map(item => scaled(item, 0, 0, sx, sy))
  const path = typeof outline === 'object' ? { path: scalePath(outline.path, sx, sy) } : outline
  return { ...shape, outline: path, box: { ...box, x: (box.x - x) * sx, y: (box.y - y) * sy, width, height }, ...(within ? { children: within } : {}) }
}
// The paths above use only absolute commands: x,y pairs, H, V and arcs (radii, flags, end).
export const scalePath = (path: string, sx: number, sy: number) => path.replace(/([HV])(-?[\d.e-]+)|(-?[\d.e-]+),(-?[\d.e-]+)/g, (_, single, value, x, y) => single ? `${single}${value * (single === 'H' ? sx : sy)}` : `${x * sx},${y * sy}`)

// SmartArt: PowerPoint saves the diagram also as plain shapes, in a part its data points to.
async function diagramOf(frame: Element, layer: Layer, context: Context): Promise<Shape[] | null> {
  const { parts, layerOf } = context, ids = descendants(frame, 'relIds')[0]
  const data = ids && relTarget(layer.rels, layer.path, { id: relId(ids, 'dm') })
  if (!data || !parts.has(data)) return null
  const id = descendants((await layerOf(data)).root, 'dataModelExt')[0]?.getAttribute('relId')
  const path = id && relTarget(layer.rels, layer.path, { id })
  if (!path || !parts.has(path)) return null
  const drawing = await layerOf(path), tree = child(drawing.root, 'spTree')
  return tree ? shapesOf(tree, drawing, context) : null
}
async function shapesOf(tree: Element, layer: Layer, context: Context, decoration = false): Promise<Shape[]> {
  const shapes: Shape[] = []
  for (const item of elementsOf(tree)) {
    // Newer content comes with a version for older readers, which is the one that can be drawn here.
    const saved = child(item, 'Fallback'), list = item.localName !== 'AlternateContent' ? [item] : elementsOf(saved && elementsOf(saved).length ? saved : child(item, 'Choice') ?? item)
    for (const el of list) if (['sp', 'pic', 'cxnSp', 'graphicFrame', 'grpSp'].includes(el.localName) && !(decoration && placeholder(el)) && spend(context.budget, 1)) {
      const shape = await shapeOf(el, layer, context)
      if (shape) shapes.push(shape)
    }
  }
  return shapes
}

const notesOf = (root: Element) => descendants(treeOf(root), 'sp').filter(shape => (attr(placeholder(shape), 'type') ?? 'body') === 'body').flatMap(shape => elementsOf(child(shape, 'txBody') ?? shape).filter(el => el.localName === 'p').map(paragraphText)).filter(text => text.trim())

export async function readDeck(parts: Parts, parse: ParseXml): Promise<Deck> {
  const invalid = () => new Error('invalid_document')
  const cache = new Map<string, Promise<Layer>>(), notesRead = new Map<string, string[]>()
  const layerOf = (path: string | null): Promise<Layer> => {
    if (!path || !parts.has(path)) return Promise.reject(invalid())
    if (!cache.has(path)) cache.set(path, Promise.all([parts.text(path), readRels(parts, parse, path)]).then(([text, rels]) => { const root = parse(text).documentElement; return { path, root, rels, placeholders: descendants(treeOf(root), 'ph').slice(0, 1000) } }))
    return cache.get(path)!
  }
  const related = async (layer: Layer | undefined, type: string) => { const path = layer && relTarget(layer.rels, layer.path, { type }); return path && parts.has(path) ? layerOf(path) : undefined }
  const main = await layerOf(relTarget(await readRels(parts, parse, ''), '', { type: 'officeDocument' }))
  if (main.root.localName !== 'presentation') throw invalid()
  const paper = child(main.root, 'sldSz'), size = { width: px(number(paper, 'cx', 12192000)), height: px(number(paper, 'cy', 6858000)) }
  const tables = new Map(elementsOf((await related(main, 'tableStyles'))?.root ?? main.root).map(el => [el.getAttribute('styleId') ?? '', el]))
  const targets = new Map(main.rels.filter(rel => !rel.external).map(rel => [rel.id, resolvePart(rel.target, main.path)]))
  const paths = elementsOf(child(main.root, 'sldIdLst') ?? main.root).filter(el => el.localName === 'sldId').map(el => targets.get(relId(el) ?? '') ?? null)
  // As the extractor: a slide is in the deck once.
  if (new Set(paths).size !== paths.length) throw invalid()
  const slides: Slide[] = [], budget: Budget = { pieces: MAX_PIECES, chars: MAX_CHARS }
  for (const path of paths.slice(0, MAX_SLIDES)) {
    if (spent(budget)) break
    const own = await layerOf(path), layout = await related(own, 'slideLayout'), master = await related(layout, 'slideMaster')
    const themed = (await related(master, 'theme'))?.root, scheme = child(themed, 'themeElements', 'clrScheme'), fonts = child(themed, 'themeElements', 'fontScheme')
    const override = child(own.root, 'clrMapOvr', 'overrideClrMapping') ?? child(layout?.root, 'clrMapOvr', 'overrideClrMapping') ?? child(master?.root, 'clrMap')
    const theme: Theme = {
      colors: new Map(elementsOf(scheme ?? own.root).flatMap(el => { const color = elementsOf(el)[0], hex = attr(color, 'lastClr') ?? attr(color, 'val'); return hex && scheme ? [[el.localName, hex] as const] : [] })),
      map: new Map(Array.from(override?.attributes ?? []).map(attr => [attr.localName, attr.value])),
      fonts: { major: attr(child(fonts, 'majorFont', 'latin'), 'typeface'), minor: attr(child(fonts, 'minorFont', 'latin'), 'typeface') }
    }
    const layers = [own, ...(layout ? [layout] : []), ...(master ? [master] : [])]
    const slide: Slide = { number: slides.length + 1, hidden: ['0', 'false'].includes(own.root.getAttribute('show') ?? ''), title: null, background: { css: '#ffffff' }, decoration: [], shapes: [], notes: [], pictures: 0, graphics: 0 }
    const context: Context = { parts, parse, theme, layers, styles: child(master?.root, 'txStyles'), defaults: child(main.root, 'defaultTextStyle'), tables, size, slide, budget, layerOf }
    for (const layer of layers) {
      const background = child(layer.root, 'cSld', 'bg'), color = colorOf(child(background, 'bgRef'), theme)
      const fill = fillOf(child(background, 'bgPr'), layer, theme) ?? (color ? { css: color } : undefined)
      if (fill) { slide.background = fill; break }
    }
    const shows = (layer: Layer | undefined) => layer && !['0', 'false'].includes(layer.root.getAttribute('showMasterSp') ?? '')
    if (shows(own)) for (const layer of [shows(layout) ? master : undefined, layout]) if (layer) slide.decoration.push(...await shapesOf(treeOf(layer.root) ?? layer.root, layer, context, true))
    slide.shapes = await shapesOf(treeOf(own.root) ?? own.root, own, context)
    const notes = relTarget(own.rels, own.path, { type: 'notesSlide' })
    if (notes && parts.has(notes)) {
      if (!notesRead.has(notes)) notesRead.set(notes, notesOf((await layerOf(notes)).root))
      slide.notes = notesRead.get(notes)!.filter(text => spend(budget, 1, text.length))
      cache.delete(notes)
    }
    // Only what slides share stays in memory.
    cache.delete(own.path)
    slides.push(slide)
  }
  return { ...size, slides, total: paths.length, cut: spent(budget) || slides.length < paths.length }
}
