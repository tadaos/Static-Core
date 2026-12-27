// The cell formats of an XLSX (F6): fonts, fills, borders and alignment of xl/styles.xml with the theme's colors, which
// SheetJS Community Edition does not read. Formats are resolved when a cell asks for one and kept by index. Every
// color here is one this file computed (#RRGGBB), never the file's text; an index out of range is the default. Pure over
// a DOM parser and a part reader, so it is tested in node with xmldom.
import { channels, lightness, themeOf, mapOf, type Theme } from './theme'
import { child, descendants, elementsOf, readRels, relTarget, type ParseXml, type Parts } from './ooxml'
import { PALETTE, type RawColor } from './xlsx-cells'

// A line between cells: `weight` says which of two neighbours' borders is drawn, `key` tells equal lines.
export type Edge = { width: 1 | 2 | 3; style: 'solid' | 'dashed' | 'dotted' | 'double'; color: string; weight: number; key: string }
export type Font = { font?: string; size?: number; bold?: boolean; italic?: boolean; strike?: boolean; underline?: 'single' | 'double' | 'none'; color?: string; script?: 'super' | 'sub' }
export type Align = 'left' | 'center' | 'right' | 'fill' | 'justify' | 'centerContinuous'
export type Format = Font & {
  // A CSS background: a color or a gradient.
  fill?: string
  left?: Edge; right?: Edge; top?: Edge; bottom?: Edge
  // The lines inside a region, of a table's style.
  innerH?: Edge; innerV?: Edge
  // Lines across the cell, as CSS backgrounds.
  diagonal?: string
  horizontal?: Align
  vertical?: 'top' | 'center' | 'bottom' | 'justify'
  wrap?: boolean; indent?: number; shrink?: boolean
  // Degrees counterclockwise (-90 to 90), or letters stacked.
  rotation?: number | 'stacked'
}
export type Run = { text: string; font: Font }
// The parts of a table's style, from the least to the most specific.
export const TABLE_PARTS = ['wholeTable', 'firstColumnStripe', 'secondColumnStripe', 'firstRowStripe', 'secondRowStripe', 'lastColumn', 'firstColumn', 'headerRow', 'totalRow'] as const
export type TableStyle = Partial<Record<typeof TABLE_PARTS[number], Format>>
export type Styles = {
  // The workbook's normal font, which a cell with no format of its own has.
  normal: Required<Pick<Font, 'font' | 'size' | 'color'>>
  cell(index: number): Format
  dxf(index: number): Format | undefined
  color(raw: RawColor | undefined): string | undefined
  // A table style by name, the workbook's or one of Excel's own; undefined for an unknown one.
  table(name: string): TableStyle | undefined
  runs(xml: string): Run[] | null
}

const STYLES_CHARS = 24_000_000, MAX_ITEMS = 65_535, MAX_STOPS = 10, RUNS_KEPT = 500, MAX_RUNS = 200
const OFFICE = { lt1: 'FFFFFF', dk1: '000000', lt2: 'E7E6E6', dk2: '44546A', accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5', accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47', hlink: '0563C1', folHlink: '954F72' }
// The order SpreadsheetML counts the theme's colors in.
const THEME = Object.keys(OFFICE) as (keyof typeof OFFICE)[]

const hex = (rgb: number[]) => `#${rgb.map(part => Math.round(Math.min(255, Math.max(0, part))).toString(16).padStart(2, '0')).join('').toUpperCase()}`
export const rgbOf = (color: string) => channels(color.slice(1)) ?? [0, 0, 0]
export const mix = (from: string, to: string, share: number) => { const a = rgbOf(from), b = rgbOf(to); return hex(a.map((part, i) => part + (b[i] - part) * share)) }
// Excel's tint: toward black below 0, toward white above it, in lightness.
export const tinted = (color: string, tint: number) => tint ? hex(lightness(rgbOf(color), l => tint < 0 ? l * (1 + Math.max(-1, tint)) : l + (1 - l) * Math.min(1, tint))) : color

export function colorsOf(theme: Theme, custom: readonly string[] = []) {
  const indexed = (at: number) => { const own = custom[at] ?? PALETTE[at]; return at === 64 ? '000000' : at === 65 ? 'FFFFFF' : own }
  return (raw: RawColor | undefined): string | undefined => {
    if (!raw) return undefined
    const name = THEME[Number(raw.theme ?? -1)]
    // ARGB: Excel ignores the alpha.
    const value = raw.rgb !== undefined ? raw.rgb.slice(-6) : raw.theme !== undefined ? name && (channels(theme.colors.get(name)) ? theme.colors.get(name) : OFFICE[name]) : raw.indexed !== undefined ? indexed(Number(raw.indexed)) : undefined
    const rgb = channels(value), tint = Number(raw.tint ?? 0)
    return rgb ? tinted(hex(rgb), Number.isFinite(tint) ? tint : 0) : undefined
  }
}

const EDGES: Record<string, [Edge['width'], Edge['style'], number]> = {
  hair: [1, 'dotted', 1], dotted: [1, 'dotted', 2], dashDotDot: [1, 'dashed', 3], dashDot: [1, 'dashed', 4], dashed: [1, 'dashed', 5], thin: [1, 'solid', 6],
  mediumDashDotDot: [2, 'dashed', 7], slantDashDot: [2, 'dashed', 8], mediumDashDot: [2, 'dashed', 9], mediumDashed: [2, 'dashed', 10], medium: [2, 'solid', 11], double: [3, 'double', 12], thick: [3, 'solid', 13]
}
export function edge(name: string, color: string): Edge | undefined {
  const known = Object.hasOwn(EDGES, name) ? EDGES[name] : undefined
  return known && { width: known[0], style: known[1], weight: known[2], color, key: `${name} ${color}` }
}
// The share of the foreground in each pattern, drawn as an even color.
const PATTERNS: Record<string, number> = {
  gray125: 0.125, gray0625: 0.0625, lightGray: 0.25, mediumGray: 0.5, darkGray: 0.75, lightHorizontal: 0.25, lightVertical: 0.25, lightDown: 0.25, lightUp: 0.25, lightGrid: 0.44, lightTrellis: 0.6,
  darkHorizontal: 0.5, darkVertical: 0.5, darkDown: 0.5, darkUp: 0.5, darkGrid: 0.5, darkTrellis: 0.75
}
const HORIZONTAL = new Map<string | null, Align>([['left', 'left'], ['center', 'center'], ['right', 'right'], ['fill', 'fill'], ['justify', 'justify'], ['distributed', 'justify'], ['centerContinuous', 'centerContinuous']])
const VERTICAL = new Map<string | null, NonNullable<Format['vertical']>>([['top', 'top'], ['center', 'center'], ['bottom', 'bottom'], ['justify', 'justify'], ['distributed', 'justify']])
const flag = (el: Element, name: string) => { const value = el.getAttribute(name); return value ? value !== '0' && value !== 'false' : undefined }
const number = (el: Element | undefined, name: string) => { const text = el?.getAttribute(name), value = Number(text); return text && Number.isFinite(value) ? value : undefined }
// Only what is set, so one format can be written over another.
export function only<T extends object>(value: T): T { for (const key of Object.keys(value) as (keyof T)[]) if (value[key] === undefined) delete value[key]; return value }
// A font's name as CSS can take it: a name, never a list or a function.
export const fontName = (name: string) => name.replace(/["'\\;{}()<>,\p{Cc}]/gu, '').trim().slice(0, 64)

export function reader(root: Element | undefined, theme: Theme, parse: ParseXml): Styles {
  const list = (holder: string, item: string) => { const el = child(root, holder); return el ? elementsOf(el).filter(found => found.localName === item).slice(0, MAX_ITEMS) : [] }
  const custom = descendants(child(root, 'colors', 'indexedColors'), 'rgbColor').slice(0, 64).map(el => (el.getAttribute('rgb') ?? '').slice(-6))
  const color = colorsOf(theme, custom)
  const colorAt = (el: Element | undefined) => {
    if (!el) return undefined
    const raw: RawColor = {}
    for (const name of ['rgb', 'theme', 'indexed', 'tint'] as const) { const value = el.getAttribute(name); if (value) raw[name] = value }
    return color(raw)
  }
  // A font (or the properties of a run, whose name is rFont).
  const fontAt = (el: Element | undefined): Font => {
    if (!el) return {}
    const on = (name: string) => { const found = child(el, name); return found && (flag(found, 'val') ?? true) }
    const line = child(el, 'u'), kind = line && (line.getAttribute('val') || 'single'), size = number(child(el, 'sz'), 'val'), script = child(el, 'vertAlign')?.getAttribute('val')
    return only<Font>({
      font: fontName((child(el, 'name') ?? child(el, 'rFont'))?.getAttribute('val') ?? '') || undefined, size: size && size > 0 ? Math.min(409, size) : undefined,
      bold: on('b'), italic: on('i'), strike: on('strike'), underline: kind === undefined ? undefined : kind.startsWith('double') ? 'double' : kind === 'none' ? 'none' : 'single',
      color: colorAt(child(el, 'color')), script: script === 'superscript' ? 'super' : script === 'subscript' ? 'sub' : undefined
    })
  }
  const fillAt = (el: Element | undefined, differential = false): string | undefined => {
    const gradient = child(el, 'gradientFill')
    if (gradient) {
      const stops = elementsOf(gradient).filter(stop => stop.localName === 'stop').slice(0, MAX_STOPS).flatMap(stop => {
        const at = number(stop, 'position'), said = colorAt(child(stop, 'color'))
        return at !== undefined && said ? [`${said} ${Math.round(Math.min(1, Math.max(0, at)) * 100)}%`] : []
      })
      if (stops.length < 2) return undefined
      // From a point (type path): drawn from the middle of its inner box.
      const place = (from: string, to: string) => Math.round(Math.min(1, Math.max(0, ((number(gradient, from) ?? 0) + (number(gradient, to) ?? 0)) / 2)) * 100)
      return gradient.getAttribute('type') === 'path' ? `radial-gradient(farthest-corner at ${place('left', 'right')}% ${place('top', 'bottom')}%, ${stops.join(', ')})`
        : `linear-gradient(${Math.round((number(gradient, 'degree') ?? 0) + 90) % 360}deg, ${stops.join(', ')})`
    }
    const pattern = child(el, 'patternFill'), type = pattern?.getAttribute('patternType'), front = colorAt(child(pattern, 'fgColor')), back = colorAt(child(pattern, 'bgColor'))
    if (!pattern || type === 'none') return undefined
    // A differential format says a solid fill in bgColor, a cell's in fgColor.
    if (differential && (!type || type === 'solid')) return back ?? front
    if (!type) return undefined
    if (type === 'solid') return front ?? back
    return Object.hasOwn(PATTERNS, type) ? mix(back ?? '#FFFFFF', front ?? '#000000', PATTERNS[type]) : undefined
  }
  const bordersAt = (el: Element | undefined): Format => {
    if (!el) return {}
    const side = (...names: string[]) => { const found = elementsOf(el).find(item => names.includes(item.localName)); return found && edge(found.getAttribute('style') ?? 'none', colorAt(child(found, 'color')) ?? '#000000') }
    const across = side('diagonal')
    const line = (to: string) => `linear-gradient(to ${to}, transparent calc(50% - ${across!.width / 2}px), ${across!.color} calc(50% - ${across!.width / 2}px), ${across!.color} calc(50% + ${across!.width / 2}px), transparent calc(50% + ${across!.width / 2}px))`
    return only<Format>({
      left: side('left', 'start'), right: side('right', 'end'), top: side('top'), bottom: side('bottom'), innerH: side('horizontal'), innerV: side('vertical'),
      diagonal: across && [...(flag(el, 'diagonalUp') ? [line('bottom right')] : []), ...(flag(el, 'diagonalDown') ? [line('top right')] : [])].join(', ') || undefined
    })
  }
  const alignAt = (el: Element | undefined): Format => {
    if (!el) return {}
    const turn = number(el, 'textRotation') ?? 0, indent = number(el, 'indent') ?? 0
    return only<Format>({
      horizontal: HORIZONTAL.get(el.getAttribute('horizontal')), vertical: VERTICAL.get(el.getAttribute('vertical')), wrap: flag(el, 'wrapText') || undefined, shrink: flag(el, 'shrinkToFit') || undefined,
      indent: indent > 0 ? Math.min(250, indent) : undefined, rotation: turn === 255 ? 'stacked' : turn > 0 && turn <= 90 ? turn : turn > 90 && turn <= 180 ? 90 - turn : undefined
    })
  }

  const fonts = list('fonts', 'font'), fills = list('fills', 'fill'), borders = list('borders', 'border'), formats = list('cellXfs', 'xf'), named = list('cellStyleXfs', 'xf'), differential = list('dxfs', 'dxf')
  const normalFont = fontAt(fonts[number(formats[0], 'fontId') ?? 0] ?? fonts[0])
  const normal = { font: normalFont.font ?? 'Calibri', size: normalFont.size ?? 11, color: normalFont.color ?? '#000000' }
  const cells: Format[] = [], dxfs: Format[] = []
  // A cell's format says all of its own parts; what it does not say comes from the named style it was made from.
  const cellAt = (index: number): Format => {
    const own = formats[index]
    if (!own) return index ? cell(0) : {}
    const base = own.hasAttribute('xfId') ? named[number(own, 'xfId') ?? -1] : undefined
    const part = (items: Element[], name: string) => items[number(own, name) ?? number(base, name) ?? 0]
    const align = child(own, 'alignment') ?? (flag(own, 'applyAlignment') ? undefined : child(base, 'alignment'))
    return only<Format>({ ...fontAt(part(fonts, 'fontId')), fill: fillAt(part(fills, 'fillId')), ...bordersAt(part(borders, 'borderId')), ...alignAt(align) })
  }
  const cell = (index: number) => cells[index] ??= cellAt(index)
  const dxf = (index: number) => {
    const el = differential[index]
    return el && (dxfs[index] ??= only<Format>({ ...fontAt(child(el, 'font')), fill: fillAt(child(el, 'fill'), true), ...bordersAt(child(el, 'border')) }))
  }
  const runsOf = new Map<string, Run[] | null>(), tables = new Map<string, TableStyle | undefined>()
  return {
    normal, cell, dxf, color,
    table(name) {
      if (tables.has(name)) return tables.get(name)
      const own = elementsOf(child(root, 'tableStyles') ?? parse('<none/>').documentElement).slice(0, 1000).find(el => el.localName === 'tableStyle' && el.getAttribute('name') === name)
      let style: TableStyle | undefined
      if (own) {
        style = {}
        for (const el of elementsOf(own).slice(0, 50)) {
          const part = TABLE_PARTS.find(part => part === el.getAttribute('type')), format = dxf(number(el, 'dxfId') ?? -1)
          if (part && format) style[part] = format
        }
      } else style = builtInTable(name, (theme, tint = 0) => color({ theme: String(theme), tint: String(tint) })!)
      if (tables.size < 200) tables.set(name, style)
      return style
    },
    runs(xml) {
      let runs = runsOf.get(xml)
      if (runs !== undefined) return runs
      try {
        const found = elementsOf(parse(`<si>${xml}</si>`).documentElement).filter(el => el.localName === 'r')
        runs = found.length && found.length <= MAX_RUNS ? found.map(el => ({ text: (child(el, 't')?.textContent ?? '').replace(/_x000D_/g, '').replace(/\r\n?/g, '\n'), font: fontAt(child(el, 'rPr')) })) : null
      } catch { runs = null }
      if (runsOf.size >= RUNS_KEPT) runsOf.clear()
      runsOf.set(xml, runs)
      return runs
    }
  }
}

// Excel's own table styles (TableStyleLight1 to 21, Medium1 to 28, Dark1 to 11), which files name and never describe:
// an approximation of the families, each seven in the order neutral, accent 1 to 6 (theme colors 1 and 4 to 9).
export function builtInTable(name: string, color: (theme: number, tint?: number) => string): TableStyle | undefined {
  const [, family, digits] = /^TableStyle(Light|Medium|Dark)([1-9]\d?)$/.exec(name) ?? [], number = Number(digits)
  if (!family || number > { Light: 21, Medium: 28, Dark: 11 }[family]!) return undefined
  const group = Math.floor((number - 1) / 7), which = (number - 1) % 7, accent = which ? which + 3 : 1
  // The neutral of a family is black, and its tints are grays of white.
  const strong = color(accent), soft = (tint: number) => which ? color(accent, tint) : color(0, tint - 1), white = color(0), black = color(1)
  const thin = (said: string) => edge('thin', said), medium = (said: string) => edge('medium', said), twice = (said: string) => edge('double', said)
  const box = (line: Edge | undefined, inside = false): Format => ({ left: line, right: line, top: line, bottom: line, ...(inside ? { innerH: line, innerV: line } : {}) })
  const bold: Format = { bold: true }, ends = { firstColumn: bold, lastColumn: bold }, head: Format = { bold: true, color: white, fill: strong }
  if (family === 'Light') {
    if (group === 0) { const ink = which ? color(accent, -0.25) : black; return { ...ends, wholeTable: { color: ink, top: thin(strong), bottom: thin(strong) }, headerRow: { bold: true, bottom: thin(strong) }, totalRow: { bold: true, top: thin(strong) }, firstRowStripe: { fill: soft(0.8) }, firstColumnStripe: { fill: soft(0.8) } } }
    if (group === 1) return { ...ends, wholeTable: box(thin(strong)), headerRow: head, totalRow: { bold: true, top: twice(strong) }, firstRowStripe: { top: thin(strong), bottom: thin(strong) }, firstColumnStripe: { left: thin(strong), right: thin(strong) } }
    return { ...ends, wholeTable: box(thin(strong), true), headerRow: { bold: true, bottom: medium(strong) }, totalRow: { bold: true, top: twice(strong) }, firstRowStripe: { fill: soft(0.8) }, firstColumnStripe: { fill: soft(0.8) } }
  }
  if (family === 'Medium') {
    if (group === 0) return { ...ends, wholeTable: { ...box(thin(soft(0.4))), innerH: thin(soft(0.4)) }, headerRow: head, totalRow: { bold: true, top: twice(strong) }, firstRowStripe: { fill: soft(0.8) }, firstColumnStripe: { fill: soft(0.8) } }
    if (group === 1) return { wholeTable: { fill: soft(0.8), ...box(thin(white), true) }, headerRow: { ...head, bottom: edge('thick', white) }, totalRow: { ...head, top: edge('thick', white) }, firstColumn: head, lastColumn: head, firstRowStripe: { fill: soft(0.6) }, firstColumnStripe: { fill: soft(0.6) } }
    if (group === 2) return { wholeTable: { top: medium(black), bottom: medium(black) }, headerRow: { ...head, bottom: medium(black) }, totalRow: { top: twice(black) }, firstColumn: head, lastColumn: head, firstRowStripe: { fill: color(0, -0.15) }, firstColumnStripe: { fill: color(0, -0.15) } }
    return { ...ends, wholeTable: { fill: soft(0.8), ...box(thin(soft(0.4)), true) }, headerRow: bold, totalRow: { bold: true, top: medium(strong) }, firstRowStripe: { fill: soft(0.6) }, firstColumnStripe: { fill: soft(0.6) } }
  }
  if (group === 0) {
    const body = which ? strong : color(1, 0.45), dark = which ? color(accent, -0.25) : color(1, 0.25), end: Format = { bold: true, fill: dark }
    return { wholeTable: { color: white, fill: body }, headerRow: { bold: true, fill: black, bottom: medium(white) }, totalRow: { bold: true, fill: which ? color(accent, -0.5) : color(1, 0.15), top: medium(white) }, firstColumn: { ...end, right: medium(white) }, lastColumn: { ...end, left: medium(white) }, firstRowStripe: { fill: dark }, firstColumnStripe: { fill: dark } }
  }
  // Dark 8 to 11: black, then the header of one accent over the tints of the one before it.
  const pair = number - 8, base = pair ? pair * 2 + 2 : 1, tint = (by: number) => pair ? color(base, by) : color(0, by - 1)
  return { ...ends, wholeTable: { fill: tint(0.8) }, headerRow: { color: white, fill: pair ? color(base + 1) : black }, totalRow: { bold: true, top: twice(black) }, firstRowStripe: { fill: tint(0.6) }, firstColumnStripe: { fill: tint(0.6) } }
}

// The workbook's formats; Excel's defaults when a part is missing, too large or cannot be read.
export async function readStyles(parts: Parts, parse: ParseXml, workbook = 'xl/workbook.xml'): Promise<Styles> {
  const rootOf = async (path: string | null) => {
    if (!path || !parts.has(path)) return undefined
    const text = await parts.text(path)
    return text.length > STYLES_CHARS ? undefined : parse(text).documentElement
  }
  let theme = themeOf(undefined, mapOf(undefined)), root: Element | undefined
  try {
    const rels = await readRels(parts, parse, workbook)
    theme = themeOf(await rootOf(relTarget(rels, workbook, { type: 'theme' })), mapOf(undefined))
    root = await rootOf(relTarget(rels, workbook, { type: 'styles' }))
  } catch { /* the defaults */ }
  return reader(root, theme, parse)
}
