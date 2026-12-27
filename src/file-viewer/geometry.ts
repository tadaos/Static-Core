// DrawingML shape geometry (ECMA-376, 20.1.9): the guide formulas of a preset or custom shape evaluated for a size, as
// SVG path data in the shape's box, with the text rectangle and the line ends. Formulas run in EMU, the unit of their
// constants, and only the result is in pixels. Pure and bounded: a guide sees only those before it (an unknown name is
// 0), every number is finite, and guides and steps have a cap.

export type FillMode = 'norm' | 'none' | 'lighten' | 'lightenLess' | 'darken' | 'darkenLess'
export type Guide = [name: string, formula: string]
// steps: a letter (M, L, Q, C, A, Z) and its arguments, each a number or a guide's name. w and h are the path's own
// coordinate space, 0 when it is the shape's.
export type Definition = { adjust: Guide[]; guides: Guide[]; rect: string[] | null; paths: { w: number; h: number; fill: FillMode; stroke: boolean; steps: string[][] }[] }
// d is filled as fill says. When stroke, it is also stroked, or line is in its place if it was shortened for its ends;
// heads are ends to fill with the line's color, arrows open ones to stroke with it.
export type DrawnPath = { d: string; fill: FillMode; stroke: boolean; line?: string; heads?: string; arrows?: string }
export type Rect = { left: number; top: number; right: number; bottom: number }
export type Geometry = { paths: DrawnPath[]; rect: Rect | null }
// An end of a line; width and length are in widths of the line.
export type LineEnd = { kind: 'triangle' | 'stealth' | 'arrow' | 'diamond' | 'oval'; width: number; length: number }
export type LineEnds = { head?: LineEnd; tail?: LineEnd; width: number }

// A step is a segment of the output (an arc has several), at most some 70 characters of it.
const MAX_GUIDES = 20_000, MAX_STEPS = 100_000, MAX_ENDED = 1000
// The largest value of a guide: the circular arrows multiply four lengths in EMU, and two of these still make a number.
const VAST = 1e100
const EMU = 9525, TURN = 21_600_000, FULL = Math.PI * 2
const FILLS = new Set<string>(['norm', 'none', 'lighten', 'lightenLess', 'darken', 'darkenLess'])
export const fillMode = (text: string | null | undefined): FillMode => FILLS.has(text ?? '') ? text as FillMode : 'norm'
const within = (value: number, limit: number) => Number.isFinite(value) ? Math.min(limit, Math.max(-limit, value)) : 0

// ---- Preset definitions, as scripts/preset-shapes.mjs writes them ----
export type Encoded = { a: string; g: string; r: string; p: { d: string; f?: string; s?: number; w?: number; h?: number }[] }
const ARGS: Record<string, number> = { M: 2, L: 2, Q: 4, C: 6, A: 4, Z: 0 }
export function decode(shape: Encoded): Definition {
  const guides = (text: string) => text ? text.split(';').map((item): Guide => { const at = item.indexOf(' '); return [item.slice(0, at), item.slice(at + 1)] }) : []
  return {
    adjust: guides(shape.a), guides: guides(shape.g), rect: shape.r ? shape.r.split(' ') : null,
    paths: shape.p.map(path => {
      const tokens = path.d.split(' '), steps: string[][] = []
      for (let at = 0; at < tokens.length;) { const size = 1 + (ARGS[tokens[at]] ?? 0); steps.push(tokens.slice(at, at + size)); at += size }
      return { w: path.w ?? 0, h: path.h ?? 0, fill: fillMode(path.f), stroke: path.s !== 0, steps }
    // The chart shapes list their lines before the box they are on, which would cover them.
    }).sort((a, b) => Number(a.fill === 'none') - Number(b.fill === 'none'))
  }
}

// ---- Guides ----
const rad = (angle: number) => angle / TURN * FULL
function builtIn(w: number, h: number): Map<string, number> {
  const ss = Math.min(w, h), names: [string, number][] = [['w', w], ['h', h], ['l', 0], ['t', 0], ['r', w], ['b', h], ['hc', w / 2], ['vc', h / 2], ['ss', ss], ['ls', Math.max(w, h)],
    ['cd2', TURN / 2], ['cd4', TURN / 4], ['cd8', TURN / 8], ['3cd4', TURN * 3 / 4], ['3cd8', TURN * 3 / 8], ['5cd8', TURN * 5 / 8], ['7cd8', TURN * 7 / 8]]
  for (const by of [2, 3, 4, 5, 6, 8, 10, 12, 16, 32]) names.push([`wd${by}`, w / by], [`hd${by}`, h / by], [`ssd${by}`, ss / by])
  return new Map(names)
}
function formula(text: string, value: (token: string | undefined) => number): number {
  const [operator, ...args] = text.trim().split(/\s+/, 4), [x, y, z] = [value(args[0]), value(args[1]), value(args[2])]
  switch (operator) {
    case '*/': return z ? x * y / z : 0
    case '+-': return x + y - z
    case '+/': return z ? (x + y) / z : 0
    case '?:': return x > 0 ? y : z
    case 'abs': return Math.abs(x)
    case 'at2': return Math.atan2(y, x) / FULL * TURN
    case 'cat2': return x * Math.cos(Math.atan2(z, y))
    case 'sat2': return x * Math.sin(Math.atan2(z, y))
    case 'cos': return x * Math.cos(rad(y))
    case 'sin': return x * Math.sin(rad(y))
    case 'tan': return x * Math.tan(rad(y))
    case 'max': return Math.max(x, y)
    case 'min': return Math.min(x, y)
    case 'mod': return Math.hypot(x, y, z)
    case 'pin': return y < x ? x : y > z ? z : y
    case 'sqrt': return Math.sqrt(Math.max(0, x))
    case 'val': return x
    default: return 0
  }
}

// ---- Paths ----
// A subpath in pixels: every segment holds its points from its start on (2 for a line, 3 for a quadratic, 4 for a cubic).
type Segment = number[]
type Subpath = { segments: Segment[]; closed: boolean; moved: boolean }
const text = (value: number) => String(Math.round(within(value, 1e6) * 100) / 100 || 0)
const pairs = (points: number[]) => { let out = ''; for (let i = 0; i < points.length; i += 2) out += `${i ? ' ' : ''}${text(points[i])},${text(points[i + 1])}`; return out }
const print = ({ segments, closed }: Pick<Subpath, 'segments' | 'closed'>) => segments.length ? `M${pairs(segments[0].slice(0, 2))}${segments.map(points => `${points.length === 4 ? 'L' : points.length === 6 ? 'Q' : 'C'}${pairs(points.slice(2))}`).join('')}${closed ? 'Z' : ''}` : ''
// An elliptic arc as cubic curves of at most a quarter turn each; angles are the ellipse's parameter.
function arc(cx: number, cy: number, rx: number, ry: number, from: number, to: number): Segment[] {
  const count = Math.ceil(Math.abs(to - from) / (Math.PI / 2) - 1e-9), step = (to - from) / Math.max(1, count), pull = 4 / 3 * Math.tan(step / 4)
  return Array.from({ length: Math.max(0, count) }, (_, i) => {
    const a = from + i * step, b = a + step, [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)]
    return [cx + rx * ca, cy + ry * sa, cx + rx * (ca - pull * sa), cy + ry * (sa + pull * ca), cx + rx * (cb + pull * sb), cy + ry * (sb - pull * cb), cx + rx * cb, cy + ry * sb]
  })
}
// The angles of arcTo are those of the ray from the center, as the presets' own formulas take them (pie): on an
// ellipse the parameter of the point is another, the same at each quarter turn.
function parameter(angle: number, rx: number, ry: number): number {
  if (!rx || !ry) return angle
  const at = Math.atan2(rx * Math.sin(angle), ry * Math.cos(angle))
  return at + FULL * Math.round((angle - at) / FULL)
}
function subpaths(steps: string[][], value: (token: string | undefined) => number, sx: number, sy: number, left: { steps: number }): Subpath[] {
  const list: Subpath[] = []
  // The current point and the subpath's start, in the path's own space.
  let x = 0, y = 0, startX = 0, startY = 0, open: Subpath | null = null, moved = false
  const add = (...segments: Segment[]) => { if (!open) list.push(open = { segments: [], closed: false, moved }); for (const segment of segments) open.segments.push(segment.map((part, i) => part * (i % 2 ? sy : sx))) }
  for (const [letter, ...args] of steps) {
    if (left.steps-- <= 0) break
    if (args.length !== ARGS[letter]) continue
    const at = args.map(value)
    if (letter === 'Z') { if (open) (open as Subpath).closed = true; open = null; moved = false; x = startX; y = startY }
    else if (letter === 'M') { open = null; moved = true; [x, y] = [startX, startY] = at }
    else if (letter === 'A') {
      const rx = Math.abs(at[0]), ry = Math.abs(at[1]), start = rad(at[2] % TURN)
      // More than one turn draws over itself: one turn and what is left of the last.
      const sweep = rad(Math.abs(at[3]) > TURN ? Math.sign(at[3]) * TURN + at[3] % TURN : at[3])
      const from = parameter(start, rx, ry), segments = arc(x - rx * Math.cos(from), y - ry * Math.sin(from), rx, ry, from, parameter(start + sweep, rx, ry))
      left.steps -= segments.length
      if (segments.length) { add(...segments); [x, y] = segments.at(-1)!.slice(-2) }
    } else { add([x, y, ...at]); [x, y] = at.slice(-2) }
  }
  return list
}

// ---- Line ends ----
// Ends are at least as large as on a line of 2 pt.
const LEAST = 8 / 3
const reversed = (segments: Segment[]) => segments.map(points => { const out: number[] = []; for (let i = points.length - 2; i >= 0; i -= 2) out.push(points[i], points[i + 1]); return out }).reverse()
// The end drawn at the last point, and the line shortened so it does not show past the end's tip.
function endAt(segments: Segment[], end: LineEnd, width: number): { segments: Segment[]; heads: string; arrows: string } {
  const none = { segments, heads: '', arrows: '' }, rest = [...segments], tip = segments.at(-1)!.slice(-2)
  let direction: number[] | undefined
  while (rest.length && !direction) {
    const points = rest.at(-1)!
    for (let i = points.length - 4; i >= 0 && !direction; i -= 2) { const dx = tip[0] - points[i], dy = tip[1] - points[i + 1], far = Math.hypot(dx, dy); if (far > 0.001) direction = [dx / far, dy / far] }
    if (!direction) rest.pop()
  }
  if (!direction) return none
  const [ux, uy] = direction, base = Math.max(LEAST, width), length = end.length * base, half = end.width * base / 2
  const put = (along: number, across: number) => [tip[0] - ux * along - uy * across, tip[1] - uy * along + ux * across]
  const polygon = (...at: [number, number][]) => `M${at.map(([along, across]) => pairs(put(along, across))).join('L')}Z`
  const shorten = (by: number) => {
    const last = [...rest.at(-1)!], back = Math.min(by, Math.hypot(tip[0] - last[0], tip[1] - last[1]) * 0.9)
    // A curve keeps its direction: its last control point goes with the end.
    for (let i = last.length > 4 ? last.length - 4 : last.length - 2; i < last.length; i += 2) { last[i] -= ux * back; last[i + 1] -= uy * back }
    return [...rest.slice(0, -1), last]
  }
  switch (end.kind) {
    case 'triangle': return { segments: shorten(length * 0.8), heads: polygon([0, 0], [length, half], [length, -half]), arrows: '' }
    case 'stealth': return { segments: shorten(length * 0.55), heads: polygon([0, 0], [length, half], [length * 0.6, 0], [length, -half]), arrows: '' }
    case 'arrow': return { segments: shorten(width / 2), heads: '', arrows: `M${[put(length, half), put(width / 2, 0), put(length, -half)].map(pairs).join('L')}` }
    case 'diamond': return { segments, heads: polygon([length / 2, 0], [0, half], [-length / 2, 0], [0, -half]), arrows: '' }
    case 'oval': return { segments, heads: print({ segments: arc(0, 0, length / 2, half, 0, FULL).map(points => points.flatMap((_, i) => i % 2 ? [] : put(points[i], points[i + 1]))), closed: true }), arrows: '' }
  }
}
// The ends of every open subpath that starts at a point of its own (a bar drawn after a close is not a line with ends).
function withEnds(list: Subpath[], ends: LineEnds): Pick<DrawnPath, 'line' | 'heads' | 'arrows'> {
  let heads = '', arrows = '', line = '', left = MAX_ENDED
  for (const item of list) {
    let { segments } = item
    if (!item.closed && item.moved && segments.length && left-- > 0) {
      if (ends.tail) { const drawn = endAt(segments, ends.tail, ends.width); segments = drawn.segments; heads += drawn.heads; arrows += drawn.arrows }
      if (ends.head) { const drawn = endAt(reversed(segments), ends.head, ends.width); segments = reversed(drawn.segments); heads += drawn.heads; arrows += drawn.arrows }
    }
    line += print({ ...item, segments })
  }
  return heads || arrows ? { line, ...(heads ? { heads } : {}), ...(arrows ? { arrows } : {}) } : {}
}

// A definition drawn at a size in pixels. adjust replaces the definition's own adjust values, by name.
export function evaluate(definition: Definition, width: number, height: number, adjust: Guide[] = [], ends?: LineEnds): Geometry {
  const w = within(width, 1e6), h = within(height, 1e6), known = builtIn(w * EMU, h * EMU)
  const value = (token: string | undefined) => known.get(token ?? '') ?? within(Number(token), VAST)
  const given = new Map(adjust.slice(0, MAX_GUIDES))
  for (const [name, usual] of definition.adjust.slice(0, MAX_GUIDES)) known.set(name, within(formula(given.get(name) ?? usual, value), VAST))
  for (const [name, says] of definition.guides.slice(0, MAX_GUIDES)) known.set(name, within(formula(says, value), VAST))
  const paths: DrawnPath[] = [], left = { steps: MAX_STEPS }
  for (const path of definition.paths) {
    // A path of no steps still counts.
    if (left.steps-- <= 0) break
    const list = subpaths(path.steps, value, path.w > 0 ? w / path.w : 1 / EMU, path.h > 0 ? h / path.h : 1 / EMU, left), d = list.map(print).join('')
    if (d) paths.push({ d, fill: path.fill, stroke: path.stroke, ...(ends && path.stroke ? withEnds(list, ends) : {}) })
  }
  const [l, t, r, b] = (definition.rect ?? []).map(side => within(value(side) / EMU, 1e6))
  return { paths, rect: r - l > 0 && b - t > 0 ? { left: l, top: t, right: r, bottom: b } : null }
}

// The color of a path lighter or darker than the shape's fill: how much white or black goes over it.
const VEILS: Partial<Record<FillMode, [tone: number, amount: number]>> = { lighten: [255, 0.4], lightenLess: [255, 0.2], darken: [0, 0.4], darkenLess: [0, 0.2] }
export const veilOf = (mode: FillMode) => VEILS[mode]
export function shaded(color: string, mode: FillMode): string {
  const veil = VEILS[mode], found = /^rgb\((\d+) (\d+) (\d+)(.*)\)$/.exec(color)
  if (!veil || !found) return color
  return `rgb(${found.slice(1, 4).map(part => Math.round(Number(part) + (veil[0] - Number(part)) * veil[1])).join(' ')}${found[4]})`
}
