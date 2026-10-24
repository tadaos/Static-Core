// The user's theme (design spec §2): accent, accent2 and bg, the corner radius and the scanlines; tokens.css derives
// the rest by color-mix, and hot stays fixed. Per user, so kept in this renderer's localStorage (no IPC).
export type Theme = { name: string; accent: string; accent2: string; bg: string; r: number; scan: number }
// Sinal is the C1 look as it was: no scanlines.
export const PRESETS: readonly Theme[] = [
  { name: 'Sinal', accent: '#e6d94c', accent2: '#4fd1c5', bg: '#090c10', r: 3, scan: 0 },
  { name: 'Matrix', accent: '#3ddc84', accent2: '#8affc1', bg: '#060b08', r: 3, scan: 0.06 },
  { name: 'Neon chuva', accent: '#ff3e9d', accent2: '#38e1ff', bg: '#0b0914', r: 3, scan: 0.06 },
  { name: 'Âmbar CRT', accent: '#ffb000', accent2: '#ff7a2f', bg: '#0d0905', r: 3, scan: 0.06 }
]
const KEY = 'stcore.theme'
const HEX = /^#[0-9a-f]{6}$/i
const clamp = (value: unknown, min: number, max: number, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
// Whatever was stored, a valid theme: a bad color or number falls back to Sinal's.
export function parseTheme(value: unknown): Theme {
  const base = PRESETS[0], row = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const color = (key: 'accent' | 'accent2' | 'bg') => typeof row[key] === 'string' && HEX.test(row[key] as string) ? row[key] as string : base[key]
  return { name: typeof row.name === 'string' ? row.name.slice(0, 40) : base.name, accent: color('accent'), accent2: color('accent2'), bg: color('bg'), r: Math.round(clamp(row.r, 0, 12, base.r)), scan: clamp(row.scan, 0, 0.4, base.scan) }
}
export function loadTheme(): Theme {
  try { const text = localStorage.getItem(KEY); return text ? parseTheme(JSON.parse(text)) : PRESETS[0] } catch { return PRESETS[0] }
}
export function applyTheme(theme: Theme, save = true) {
  const root = document.documentElement.style
  root.setProperty('--sc-accent', theme.accent); root.setProperty('--sc-accent2', theme.accent2); root.setProperty('--sc-bg', theme.bg)
  root.setProperty('--sc-r', `${theme.r}px`); root.setProperty('--sc-scan', String(theme.scan))
  if (save) try { localStorage.setItem(KEY, JSON.stringify(theme)) } catch { /* the theme still applies */ }
  pushTheme(theme)
}
// WCAG contrast (§11) of the derived text (tokens.css: white 86% + accent2 14%, in sRGB) and of accent, on bg.
const rgb = (hex: string) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16))
const luminance = (channels: number[]) => {
  const [r, g, b] = channels.map(value => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: number[], b: number[]) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
export function contrast({ accent, accent2, bg }: Pick<Theme, 'accent' | 'accent2' | 'bg'>) {
  const text = rgb(accent2).map(value => 255 * 0.86 + value * 0.14)
  return { text: ratio(text, rgb(bg)), accent: ratio(rgb(accent), rgb(bg)) }
}
// Custom components follow the theme through main (5.19): its five fields, never the name; a range being dragged
// sends only its last value (main debounces too). A failure is only logged.
type Send = (theme: Omit<Theme, 'name'>) => Promise<void>
let timer: ReturnType<typeof setTimeout> | undefined
const ipc: Send = theme => (globalThis as { stcore?: { componentThemeSet(theme: Omit<Theme, 'name'>): Promise<void> } }).stcore?.componentThemeSet(theme) ?? Promise.resolve()
export function pushTheme({ accent, accent2, bg, r, scan }: Theme, send: Send = ipc, delay = 50) {
  clearTimeout(timer)
  timer = setTimeout(() => { void send({ accent, accent2, bg, r, scan }).catch(error => console.error('component theme', error)) }, delay)
}
