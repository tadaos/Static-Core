// One cell of the XLSX grid as elements (F6): its text in the file's font and alignment, and the data bar behind it.
// Styles go through the style API with values xlsx-styles.ts computed; the file's text is only ever text.
import type { GridCell } from './xlsx-cells'
import type { Bar } from './xlsx-conditional'
import { mix, type Font, type Format, type Run, type Styles } from './xlsx-styles'

export const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) => {
  const element = document.createElement(tag); element.className = className
  if (text !== undefined) element.textContent = text
  return element
}
export const place = (element: HTMLElement, left: number, top: number, width: number, height: number) => {
  element.style.left = `${left}px`; element.style.top = `${top}px`; element.style.width = `${Math.max(0, width)}px`; element.style.height = `${Math.max(0, height)}px`
  return element
}

// The font of the file with what stands in for it when the machine does not have it.
const SERIF = /times|georgia|garamond|cambria|book antiqua|palatino|century|serif|roman/i, MONO = /courier|consolas|mono|menlo|lucida console/i
const LIKE = new Map([['calibri', 'Carlito, "Segoe UI", Arial, sans-serif'], ['cambria', 'Caladea, Georgia, serif'], ['arial', '"Liberation Sans", Helvetica, sans-serif']])
export const family = (name: string) => `"${name}", ${LIKE.get(name.toLowerCase()) ?? (MONO.test(name) ? 'Consolas, "Courier New", monospace' : SERIF.test(name) && !/sans/i.test(name) ? '"Times New Roman", serif' : 'Calibri, Carlito, "Segoe UI", Arial, sans-serif')}`
export const fontPx = (points: number, scale: number) => points * 96 / 72 * scale

function dress(element: HTMLElement, font: Font, scale: number, ink?: string) {
  const { style } = element, color = ink ?? font.color
  if (font.font) style.fontFamily = family(font.font)
  if (font.size) style.fontSize = `${fontPx(font.size, scale) * (font.script ? 0.65 : 1)}px`
  if (font.bold !== undefined) style.fontWeight = font.bold ? '700' : '400'
  if (font.italic !== undefined) style.fontStyle = font.italic ? 'italic' : 'normal'
  if (color) style.color = color
  const under = font.underline && font.underline !== 'none'
  if (under || font.strike) { style.textDecorationLine = `${under ? 'underline' : ''} ${font.strike ? 'line-through' : ''}`.trim(); if (font.underline === 'double') style.textDecorationStyle = 'double' }
  if (font.script) { style.position = 'relative'; style.top = font.script === 'super' ? '-.45em' : '.2em' }
}

const pen = () => document.createElement('canvas').getContext('2d')!
let canvas: CanvasRenderingContext2D | undefined
export function textWidth(text: string, font: Font, normal: Styles['normal'], scale: number): number {
  canvas ??= pen()
  canvas.font = `${font.italic ? 'italic ' : ''}${font.bold ? '700 ' : ''}${fontPx(font.size ?? normal.size, scale)}px ${family(font.font ?? normal.font)}`
  return canvas.measureText(text).width
}

export type Side = 'left' | 'center' | 'right'
// Where the text goes: as the format says, or by its kind (texts at the left, numbers at the right, the rest centered).
export const sideOf = (cell: GridCell, format: Format): Side => {
  const said = format.horizontal
  return said === 'left' || said === 'fill' || said === 'justify' ? 'left' : said === 'right' ? 'right' : said ? 'center' : cell.kind === 's' ? 'left' : cell.kind === 'b' || cell.kind === 'e' ? 'center' : 'right'
}
export const wraps = (cell: GridCell, format: Format) => cell.kind === 's' && !!(format.wrap || format.horizontal === 'justify' || format.vertical === 'justify')
const FLEX = { left: 'flex-start', center: 'center', right: 'flex-end' } as const
export const PADDING = 3
// Excel's indent: about three spaces of the normal font.
export const indentOf = (format: Format) => (format.indent ?? 0) * 9

// The text of a cell inside its box (`own`: the cell's width; `before` and `after`: the room it runs over at each side).
export function cellText(cell: GridCell, format: Format, styles: Styles, scale: number, box: { own: number; before: number; after: number; most: number; hidden: boolean }): HTMLElement {
  const element = make('div', `xl-cell k-${cell.kind}`), side = sideOf(cell, format), wrap = wraps(cell, format), { style } = element
  const pad = PADDING * scale, indent = indentOf(format) * scale, turned = format.rotation !== undefined
  // The number format's color ([Red]) wins over the font's, as in Excel.
  dress(element, { ...format, script: undefined, underline: undefined, strike: undefined }, scale, cell.ink)
  style.justifyContent = FLEX[side]
  style.alignItems = format.vertical === 'top' || format.vertical === 'justify' ? 'flex-start' : format.vertical === 'center' ? 'center' : 'flex-end'
  style.paddingLeft = `${box.before + pad + (side === 'left' ? indent : 0)}px`; style.paddingRight = `${box.after + pad + (side === 'right' ? indent : 0)}px`
  if (box.before || box.after) element.classList.add('runs')
  let said = cell.missing || box.hidden ? '' : cell.text.length > box.most ? `${cell.text.slice(0, box.most)}…` : cell.text
  // Without wrapping, Excel shows the text's lines as one.
  if (!wrap && !turned) said = said.replace(/\n/g, ' ')
  const text = make('span', 'xl-text')
  if (format.underline || format.strike || format.script) dress(text, { underline: format.underline, strike: format.strike, script: format.script, size: format.script ? format.size ?? styles.normal.size : undefined }, scale)
  if (wrap) { element.classList.add('wrap'); text.style.textAlign = format.horizontal === 'justify' ? 'justify' : side }
  const runs: Run[] | null = cell.rich && said ? styles.runs(cell.rich) : null
  if (runs && runs.map(run => run.text).join('') === cell.text && said.length === cell.text.length) {
    for (const run of runs) { const part = make('span', '', wrap ? run.text : run.text.replace(/\n/g, ' ')); dress(part, run.font, scale, cell.ink); text.append(part) }
  } else if (cell.split && said && !turned) {
    text.classList.add('split')
    text.append(make('span', '', said.slice(0, cell.split)), make('span', '', said.slice(cell.split)))
  } else if (format.horizontal === 'fill' && said) {
    text.textContent = said.repeat(Math.min(200, Math.max(1, Math.floor((box.own - 2 * pad) / Math.max(1, textWidth(said, format, styles.normal, scale))))))
  } else text.textContent = said
  if (format.shrink && !wrap && said && !turned) {
    const wide = textWidth(said, format, styles.normal, scale), room = box.own - 2 * pad - indent
    if (wide > room) style.fontSize = `${fontPx(format.size ?? styles.normal.size, scale) * Math.max(0.1, room / wide)}px`
  }
  if (format.rotation === 'stacked') text.classList.add('stacked')
  else if (format.rotation === 90 || format.rotation === -90) text.classList.add(format.rotation > 0 ? 'up' : 'down')
  else if (format.rotation) { text.classList.add('turned'); text.style.transform = `rotate(${-format.rotation}deg)`; style.justifyContent = 'center'; style.alignItems = 'center'; style.overflow = 'visible' }
  element.append(text)
  return element
}

// A data bar inside a cell's box.
export function barBox(bar: Bar, width: number, height: number): HTMLElement {
  const holder = make('div', 'xl-databar'), fill = make('div', ''), flip = (at: number) => bar.reversed ? 1 - at : at
  const from = Math.min(flip(bar.from), flip(bar.to)), to = Math.max(flip(bar.from), flip(bar.to)), room = Math.max(0, width - 4)
  // Toward the end of the bar, away from the axis when it is negative.
  const back = (bar.axis !== undefined && bar.to === bar.axis) !== bar.reversed
  place(fill, 2 + from * room, 1, (to - from) * room, height - 3)
  fill.style.background = bar.solid ? bar.color : `linear-gradient(${back ? 270 : 90}deg, ${bar.color}, ${mix(bar.color, '#FFFFFF', 0.8)})`
  holder.append(fill)
  if (bar.axis !== undefined) { const axis = make('div', 'xl-axis'); place(axis, 2 + flip(bar.axis) * room, 0, 1, height - 1); holder.append(axis) }
  return holder
}
