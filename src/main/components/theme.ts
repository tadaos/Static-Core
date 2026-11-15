import { ComponentThemeInput } from '../../../packages/protocol/components'

type Color = number[]
const rgb = (hex: string): Color => [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16))
const mix = (a: Color, amount: number, b: Color): Color => a.map((value, i) => value * amount + b[i] * (1 - amount))
const hex = (color: Color) => '#' + color.map(value => Math.round(value).toString(16).padStart(2, '0')).join('')

// Process-local, never persisted: renderer sends its saved theme at startup.
// Resolve the same sRGB mixes as renderer/tokens.css; iframe cannot read :root.
export class ComponentTheme {
  private current: ComponentThemeInput = { accent: '#e6d94c', accent2: '#4fd1c5', bg: '#090c10', r: 3, scan: 0 }
  private listeners = new Set<() => void>()
  readonly tokens = (): Record<string, string> => {
    const value = this.current, bg = rgb(value.bg), accent = rgb(value.accent), white = rgb('#ffffff')
    const text = mix(white, 0.86, rgb(value.accent2))
    return {
      '--stcore-bg': value.bg, '--stcore-surface': hex(mix(bg, 0.92, white)),
      '--stcore-border': hex(mix(accent, 0.2, bg)), '--stcore-fg': hex(text),
      '--stcore-muted': hex(mix(text, 0.5, bg)), '--stcore-accent': value.accent,
      '--stcore-accent2': value.accent2, '--stcore-warn': value.accent,
      '--stcore-danger': '#ff4d6d', '--stcore-radius': `${value.r}px`, '--stcore-scan': String(value.scan),
      '--stcore-font': 'IBM Plex Sans, Segoe UI, system-ui, sans-serif',
      '--stcore-mono': 'JetBrains Mono, Cascadia Mono, Consolas, monospace'
    }
  }
  set(input: unknown): void {
    this.current = ComponentThemeInput.parse(input)
    for (const listener of this.listeners) listener()
  }
  onChange(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}
export const componentTheme = new ComponentTheme()

// The app's scrollbar (renderer/style.css), served after the tokens in /__sdk/theme.css so a component that links the
// theme scrolls like the rest of the app. Fixed text on the tokens above: nothing of a component's reaches it.
export const COMPONENT_SCROLLBAR_CSS = [
  '::-webkit-scrollbar{width:12px;height:12px}',
  '::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}',
  '::-webkit-scrollbar-button{display:none}',
  '::-webkit-scrollbar-thumb{background-color:color-mix(in srgb,var(--stcore-accent) 55%,var(--stcore-bg));background-clip:content-box;border:4px solid transparent;border-radius:999px}',
  '::-webkit-scrollbar-thumb:hover,::-webkit-scrollbar-thumb:active{background-color:var(--stcore-accent);border-width:3px}'
].join('')
