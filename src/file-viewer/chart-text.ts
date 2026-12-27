// The text of a chart: a number or a date in the format the file gives it, said in pt-BR, and how much room a text takes
// (estimated, so the drawing needs no layout). The grid's own formatter is SheetJS, which lives only in its worker; a
// chart needs the common formats: General, digits and thousands, percent, currency and other literals, dates.
import { localFormat } from './xlsx-cells'

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const DAYS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado']
const general = (value: number) => value !== 0 && (Math.abs(value) >= 1e15 || Math.abs(value) < 1e-9) ? value.toExponential(2).replace('.', ',').replace('e', 'E') : value.toLocaleString('pt-BR', { maximumSignificantDigits: 10, useGrouping: false })

// The last serial date of a sheet (31/12/9999).
const LAST_DATE = 2_958_466
function dateText(serial: number, code: string): string {
  const at = new Date(Math.round((serial - 25569) * 86400) * 1000), two = (n: number) => String(n).padStart(2, '0')
  const half = /am\/pm|a\/p/i.test(code), hours = half ? at.getUTCHours() % 12 || 12 : at.getUTCHours()
  let last = ''
  return code.replace(/am\/pm|a\/p|y+|m+|d+|h+|s+(?:\.0+)?/gi, (token, index: number) => {
    const kind = token[0].toLowerCase(), size = token.length, before = last
    last = kind
    if (/\//.test(token)) return at.getUTCHours() < 12 ? 'AM' : 'PM'
    if (kind === 'y') return size > 2 ? String(at.getUTCFullYear()) : two(at.getUTCFullYear() % 100)
    if (kind === 'd') return size > 3 ? DAYS[at.getUTCDay()] : size > 2 ? DAYS[at.getUTCDay()].slice(0, 3) : size > 1 ? two(at.getUTCDate()) : String(at.getUTCDate())
    if (kind === 'h') return size > 1 ? two(hours) : String(hours)
    if (kind === 's') return two(at.getUTCSeconds())
    // Minutes are written as months: after the hours or before the seconds.
    if (size < 3 && (before === 'h' || /^[^a-z]*s/i.test(code.slice(index + size)))) return size > 1 ? two(at.getUTCMinutes()) : String(at.getUTCMinutes())
    const month = at.getUTCMonth()
    return size > 4 ? MONTHS[month][0] : size > 3 ? MONTHS[month] : size > 2 ? MONTHS[month].slice(0, 3) : size > 1 ? two(month + 1) : String(month + 1)
  })
}

// A literal of the format stays out of the way as one private character until the number is in place.
const HELD = 0xe000
export function formatValue(value: number, format?: string, date1904 = false): string {
  if (!Number.isFinite(value)) return ''
  const code = localFormat(format === 'm/d/yyyy' ? 'm/d/yy' : format || 'General'), held: string[] = []
  const hold = (text: string) => { held.push(text); return String.fromCharCode(HELD + held.length - 1) }
  const flat = code.replace(/[\ue000-\uf8ff]/g, '').replace(/"([^"]*)"|\\(.)|\[([^\]]*)\]|([_*])./g, (_, quoted?: string, escaped?: string, bracket?: string, room?: string) =>
    quoted !== undefined || escaped !== undefined ? hold(quoted ?? escaped!) : room ? (room === '_' ? hold(' ') : '') : /^[hms]+$/i.test(bracket ?? '') ? bracket! : hold(/^\$([^-]*)/.exec(bracket ?? '')?.[1] ?? ''))
  const sections = flat.split(';'), section = value < 0 && sections[1] !== undefined ? 1 : value === 0 && sections[2] !== undefined ? 2 : 0
  const said = (text: string) => text.replace(/[\ue000-\uf8ff]/g, char => held[char.charCodeAt(0) - HELD] ?? '').trim()
  const part = sections[section], minus = value < 0 && section === 0 ? '-' : ''
  if (/general/i.test(part)) return said(minus + part.replace(/general/i, () => general(Math.abs(value))))
  if (/[dmyhs]/i.test(part) && !/[#0?]/.test(part.replace(/s\.0+/gi, 's'))) {
    const serial = value + (date1904 ? 1462 : 0)
    return serial >= 0 && serial < LAST_DATE ? said(dateText(serial, part)) : general(value)
  }
  const digits = /([#0?][#0?,]*)?(\.[#0?]*)?(,*)(E[+-]?0+)?/gi.exec(part.slice(Math.max(0, part.search(/[#0?]|\.[#0?]/))))
  // A section of words only; a fraction is said as a plain number.
  if (!digits || !/[#0?]/.test(part)) return said(minus && section ? minus : part)
  if (/[#0?]\s*\/\s*[#0?\d]/.test(part)) return general(value)
  const [whole, integer = '', decimals = '', scale, exponent] = digits, percent = part.includes('%')
  const thousands = /,+$/.exec(integer)?.[0].length ?? 0, size = Math.abs(value) * (percent ? 100 : 1) / 1000 ** Math.min(5, thousands + scale.length)
  const least = (decimals.match(/0/g) ?? []).length, most = Math.min(20, Math.max(least, decimals.length - 1, 0))
  const text = exponent ? size.toExponential(Math.min(20, least)).replace('.', ',').replace('e', 'E')
    : size.toLocaleString('pt-BR', { minimumFractionDigits: Math.min(20, least), maximumFractionDigits: most, minimumIntegerDigits: Math.min(21, Math.max(1, (integer.match(/0/g) ?? []).length)), useGrouping: /,[#0?]/.test(integer) })
  return said((/[1-9]/.test(text) ? minus : '') + part.replace(whole, () => text))
}

// ---- Room ----
export const LINE = 1.25
const wide = (char: string) => /[ilj.,:;'|!()[\] tfrI-]/.test(char) ? 0.32 : /[mwMW@%…]/.test(char) ? 0.86 : /[A-Z]/.test(char) ? 0.64 : char > '\u2e80' ? 1 : 0.54
export const textWidth = (text: string, size: number) => { let sum = 0; for (const char of text.slice(0, 1000)) sum += wide(char); return sum * size }
// The text cut with an ellipsis to fit a width; empty when not even that fits.
export function fit(text: string, size: number, width: number): string {
  if (textWidth(text, size) <= width) return text
  let used = wide('…') * size, end = 0
  for (const char of text) { used += wide(char) * size; if (used > width) break; end += char.length }
  return end ? text.slice(0, end).trimEnd() + '…' : ''
}
// The text in at most `most` lines, broken at spaces; null when a word or the whole does not fit.
export function wrap(text: string, size: number, width: number, most: number): string[] | null {
  const lines: string[] = []
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = lines.length ? `${lines.at(-1)} ${word}` : word
    if (lines.length && textWidth(next, size) <= width) lines[lines.length - 1] = next
    else if (lines.length === most || textWidth(word, size) > width) return null
    else lines.push(word)
  }
  return lines
}
