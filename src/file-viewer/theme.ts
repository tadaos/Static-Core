// The colors and lines of DrawingML, shared by the slides (pptx.ts) and the charts (chart.ts): a theme's palette and the
// map from the names a file uses to it, a color with its changes, a line. Pure over parsed elements; lengths are CSS
// pixels.
import { child, elementsOf, readRels, relTarget, type ParseXml, type Parts } from './ooxml'

export type Theme = { colors: Map<string, string>; map: Map<string, string>; fonts: { major?: string; minor?: string } }
export type Line = { color: string; width: number; dash: boolean }

// A number attribute; strict files write a percentage as "90%" where the others write 90000.
export const number = (el: Element | undefined, name: string, fallback = 0) => { const text = el?.getAttribute(name) ?? '', value = Number.parseFloat(text) * (text.endsWith('%') ? 1000 : 1); return Number.isFinite(value) ? value : fallback }
// An attribute with a value; an absent or empty one is undefined.
export const attr = (el: Element | undefined, name: string) => el?.getAttribute(name) || undefined
export const px = (emu: number) => Math.round(emu / 95.25) / 100

const PRESET: Record<string, string> = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080', grey: '808080', orange: 'FFA500', purple: '800080' }
// Lightness changed in HSL, as lumMod and lumOff ask.
export function lightness([r, g, b]: number[], change: (l: number) => number): number[] {
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255, l = (max + min) / 2, d = max - min
  const next = Math.min(1, Math.max(0, change(l)))
  if (!d) return [next * 255, next * 255, next * 255]
  const s = d / (1 - Math.abs(2 * l - 1)), spread = s * (1 - Math.abs(2 * next - 1))
  return [r, g, b].map(value => ((value / 255 - min) / d * spread + next - spread / 2) * 255)
}
export const channels = (hex: string | undefined) => /^[0-9a-f]{6}$/i.test(hex ?? '') ? [0, 2, 4].map(at => Number.parseInt(hex!.slice(at, at + 2), 16)) : null
export const css = (rgb: number[], alpha = 1) => `rgb(${rgb.map(part => Math.round(Math.min(255, Math.max(0, part)))).join(' ')}${alpha < 1 ? ` / ${alpha}` : ''})`
export const schemeColor = (theme: Theme, name: string) => theme.colors.get(theme.map.get(name) ?? name)
// The color held by an element (solidFill, a gradient stop, fontRef...).
export function colorOf(holder: Element | undefined, theme: Theme): string | undefined {
  const el = holder && elementsOf(holder).find(item => /^(srgb|scheme|sys|prst|scrgb)Clr$/.test(item.localName))
  if (!el) return undefined
  const value = el.getAttribute('val') ?? ''
  const hex = el.localName === 'schemeClr' ? schemeColor(theme, value) : el.localName === 'sysClr' ? attr(el, 'lastClr') : el.localName === 'prstClr' ? PRESET[value] ?? '808080' : value
  let rgb = el.localName === 'scrgbClr' ? ['r', 'g', 'b'].map(name => number(el, name) / 100000 * 255) : channels(hex)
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
  return css(rgb, alpha)
}
export function lineOf(ln: Element | undefined, theme: Theme, styled?: string): Line | undefined {
  if (child(ln, 'noFill')) return undefined
  const color = colorOf(child(ln, 'solidFill'), theme) ?? colorOf(child(ln, 'gradFill', 'gsLst', 'gs'), theme) ?? styled
  return color ? { color, width: Math.max(0.75, px(number(ln, 'w', 9525))), dash: (attr(child(ln, 'prstDash'), 'val') ?? 'solid') !== 'solid' } : undefined
}

// The map a file has when it writes none (Word, Excel).
const USUAL = new Map([['bg1', 'lt1'], ['tx1', 'dk1'], ['bg2', 'lt2'], ['tx2', 'dk2']])
export const mapOf = (el: Element | undefined) => el ? new Map(Array.from(el.attributes).map(item => [item.localName, item.value])) : new Map(USUAL)
// A theme part (or a themeOverride, whose palette is not inside themeElements) with the map that names its colors.
export function themeOf(root: Element | undefined, map: Map<string, string>): Theme {
  const holder = child(root, 'themeElements') ?? root, scheme = child(holder, 'clrScheme'), fonts = child(holder, 'fontScheme')
  return {
    colors: new Map(scheme ? elementsOf(scheme).flatMap(el => { const color = elementsOf(el)[0], hex = attr(color, 'lastClr') ?? attr(color, 'val'); return hex ? [[el.localName, hex] as const] : [] }) : []),
    map, fonts: { major: attr(child(fonts, 'majorFont', 'latin'), 'typeface'), minor: attr(child(fonts, 'minorFont', 'latin'), 'typeface') }
  }
}
// The theme of a document or a workbook, from the relationships of its main part; an empty one when there is none.
export async function readTheme(parts: Parts, parse: ParseXml, main: string): Promise<Theme> {
  const path = relTarget(await readRels(parts, parse, main), main, { type: 'theme' })
  return themeOf(path && parts.has(path) ? parse(await parts.text(path)).documentElement : undefined, mapOf(undefined))
}
