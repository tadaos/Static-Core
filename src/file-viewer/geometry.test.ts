import { describe, expect, it } from 'vitest'
import { decode, evaluate, shaded, type Definition, type Encoded, type Guide, type LineEnd } from './geometry'
import shapes from './preset-shapes.json'

const all = shapes as Record<string, Encoded>
const draw = (name: string, w = 400, h = 300, adjust: Guide[] = []) => evaluate(decode(all[name]), w, h, adjust)
const first = (name: string, w?: number, h?: number, adjust?: Guide[]) => draw(name, w, h, adjust).paths[0].d
// The points a path passes by, without the curves' control points.
const points = (d: string) => d.split(/(?=[MLQCZ])/).filter(part => part !== 'Z').map(part => part.slice(1).split(' ').at(-1)!.split(',').map(Number))
const FINITE = /^(?:[MLQC]-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?(?: -?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?)*|Z)*$/
const custom = (part: Partial<Definition>, ...steps: string[]): Definition => ({ adjust: [], guides: [], rect: null, paths: [{ w: 0, h: 0, fill: 'norm', stroke: true, steps: steps.map(step => step.split(' ')) }], ...part })

describe('preset shape geometry', () => {
  it('draws straight shapes at their known points, with default and given adjusts', () => {
    expect(first('rect')).toBe('M0,0L400,0L400,300L0,300Z')
    expect(first('triangle')).toBe('M0,300L200,0L400,300Z')
    expect(first('triangle', 400, 300, [['adj', 'val 25000']])).toBe('M0,300L100,0L400,300Z')
    expect(first('rightArrow')).toBe('M0,75L250,75L250,0L400,150L250,300L250,225L0,225Z')
    expect(first('chevron')).toBe('M0,0L250,0L400,150L250,300L0,300L150,150Z')
    expect(first('flowChartDecision')).toBe('M0,150L200,0L400,150L200,300Z')
    const star = points(first('star5', 200, 200))
    expect(star).toHaveLength(10)
    expect(star).toContainEqual([100, 0])
    // An adjust the shape does not have changes nothing, not even a built-in name.
    expect(first('triangle', 400, 300, [['w', 'val 1'], ['x', 'val 9']])).toBe('M0,300L200,0L400,300Z')
  })
  it('draws arcs from the current point, by the angle of the ray on an ellipse', () => {
    expect(points(first('ellipse'))).toEqual([[0, 150], [200, 0], [400, 150], [200, 300], [0, 150]])
    expect(points(first('roundRect', 400, 300, [['adj', 'val 10000']]))).toEqual([[0, 30], [30, 0], [370, 0], [400, 30], [400, 270], [370, 300], [30, 300], [0, 270]])
    const donut = first('donut', 200, 200)
    expect(donut.match(/Z/g)).toHaveLength(2)
    expect(points(donut)).toContainEqual([50, 100])
    // From 0 to 45 degrees on a box twice as wide: the end is on the diagonal ray, where the ellipse meets it.
    const pie = points(first('pie', 400, 200, [['adj1', 'val 0'], ['adj2', 'val 2700000']])), at = 200 * 100 / Math.hypot(200, 100)
    expect(pie[0]).toEqual([400, 100])
    expect(pie.at(-2)![0]).toBeCloseTo(200 + at, 1)
    expect(pie.at(-2)![1]).toBeCloseTo(100 + at, 1)
    expect(pie.at(-1)).toEqual([200, 100])
    // The cloud's eleven arcs come back to where they started but for the rounding of its data (1.4; 21 if the angles
    // were the ellipse's parameter).
    const cloud = points(first('cloud', 432, 432))
    expect(Math.hypot(cloud[0][0] - cloud.at(-1)![0], cloud[0][1] - cloud.at(-1)![1])).toBeLessThan(2)
  })
  it('gives the text rectangle, the fills and the strokes', () => {
    const { rect } = draw('ellipse')
    expect(rect!.left).toBeCloseTo(200 - 200 * Math.SQRT1_2)
    expect(rect!.bottom).toBeCloseTo(150 + 150 * Math.SQRT1_2)
    expect(draw('cube').paths.map(path => [path.fill, path.stroke])).toEqual([['norm', false], ['darkenLess', false], ['lightenLess', false], ['none', true]])
    expect([shaded('rgb(100 0 200)', 'darkenLess'), shaded('rgb(100 0 200 / 0.5)', 'lighten'), shaded('rgb(1 2 3)', 'norm')]).toEqual(['rgb(80 0 160)', 'rgb(162 102 222 / 0.5)', 'rgb(1 2 3)'])
  })
  it('draws every preset alike at any size, the long formulas of the circular arrows included', () => {
    for (const name of Object.keys(all)) {
      const small = draw(name, 40, 30).paths, large = draw(name, 4000, 3000).paths
      small.forEach(({ d }, i) => { const other = points(large[i].d); points(d).forEach(([x, y], at) => expect(Math.hypot(other[at][0] / 100 - x, other[at][1] / 100 - y), `${name} ${at}`).toBeLessThan(0.05)) })
    }
    // The arrow's outer arc stays on the circle it starts on.
    const [start, ...rest] = points(first('circularArrow', 130, 130)), far = (at: number[]) => Math.hypot(at[0] - 65, at[1] - 65)
    expect(rest.filter(at => Math.abs(far(at) - far(start)) < 0.05).length).toBeGreaterThan(1)
    expect(draw('chartPlus').paths.map(path => path.fill)).toEqual(['norm', 'none'])
  })
  it('evaluates every preset to finite paths, also without a size', () => {
    expect(Object.keys(all)).toHaveLength(187)
    for (const name of Object.keys(all)) for (const [w, h] of [[400, 300], [0, 0], [300, 0], [NaN, Infinity]]) {
      const { paths, rect } = draw(name, w, h)
      expect(paths.length, name).toBeGreaterThan(0)
      for (const { d } of paths) expect(FINITE.test(d), `${name} ${w}x${h}`).toBe(true)
      if (rect) expect(Object.values(rect).every(Number.isFinite), name).toBe(true)
      // Everything a shape draws at its default adjusts stays near its box (callouts point out of it).
      if (w === 400 && h) for (const { d } of paths) for (const [x, y] of points(d)) expect(x > -400 && x < 800 && y > -300 && y < 600, `${name} ${x},${y}`).toBe(true)
    }
  })
})

describe('custom geometry', () => {
  it('runs guides in EMU and scales a path of its own space', () => {
    const guided = custom({ adjust: [['adj', 'val 20000']], guides: [['x1', '*/ w adj 100000'], ['y1', '+- b 0 95250']], rect: ['x1', 't', 'r', 'y1'] }, 'M x1 t', 'L r y1', 'Z')
    expect(evaluate(guided, 100, 50)).toEqual({ paths: [{ d: 'M20,0L100,40Z', fill: 'norm', stroke: true }], rect: { left: 20, top: 0, right: 100, bottom: 40 } })
    const own = custom({}, 'M 0 0', 'Q 5 0 10 10', 'C 0 0 5 5 0 10')
    own.paths[0] = { ...own.paths[0], w: 10, h: 10 }
    expect(evaluate(own, 100, 50).paths[0].d).toBe('M0,0Q50,0 100,50C0,0 50,25 0,50')
  })
  it('ends bounded and finite on hostile input', () => {
    const cyclic = custom({ guides: [['a', '+- b2 1 0'], ['b2', '+- a 1 0'], ['a', '*/ a a 0'], ['self', '*/ self 2 1'], ['big', '*/ 1e308 1e308 1'], ['root', 'sqrt -4'], ['odd', 'nada 1 2'], ['', '']] },
      'M a b2', 'L self big', 'L nada NaN', 'L root odd', 'L 1', 'A big big big big', 'A 0 0 0 5400000', 'A 9525 0 1 -99999999999999', 'X 1 2', 'Z')
    for (const [w, h] of [[100, 100], [0, 0], [-5, 1e300]]) for (const { d } of evaluate(cyclic, w, h).paths) { expect(d).toMatch(FINITE); expect(d.length).toBeLessThan(5000) }
    const arcs = custom({})
    arcs.paths[0].steps = [['M', '0', '0'], ...Array.from({ length: 300_000 }, () => ['A', '9525', '9525', '0', '1e15'])]
    expect(evaluate(arcs, 100, 100).paths[0].d.length).toBeLessThan(8_000_000)
    const guides = custom({ guides: Array.from({ length: 200_000 }, (_, i): Guide => [`g${i}`, `+- g${i - 1} 9525 0`]) }, 'M 0 0', 'L g199999 g10')
    expect(evaluate(guides, 100, 100).paths[0].d).toBe('M0,0L0,11')
  })
})

describe('line ends', () => {
  const end = (kind: LineEnd['kind']): LineEnd => ({ kind, width: 3, length: 3 }), line = decode(all.line)
  it('puts each end at its point and shortens the line under it', () => {
    expect(evaluate(line, 100, 0, [], { head: end('oval'), tail: end('triangle'), width: 4 }).paths[0]).toMatchObject({ d: 'M0,0L100,0', line: 'M0,0L90.4,0', heads: expect.stringMatching(/^M100,0L88,6L88,-6ZM6,0C.*Z$/) })
    expect(evaluate(line, 0, 100, [], { head: end('arrow'), width: 4 }).paths[0]).toMatchObject({ line: 'M0,2L0,100', arrows: 'M6,12L0,2L-6,12' })
    expect(evaluate(line, 100, 0, [], { tail: end('stealth'), width: 1 }).paths[0].heads).toBe('M100,0L92,4L95.2,0L92,-4Z')
  })
  it('follows a curve, keeps closed shapes whole and survives a line without length', () => {
    const curved = evaluate(decode(all.curvedConnector3), 100, 50, [], { tail: end('triangle'), width: 4 }).paths[0]
    expect(curved.heads).toBe('M100,50L88,56L88,44Z')
    expect(curved.line).toMatch(/90\.4,50$/)
    expect(evaluate(decode(all.rect), 100, 50, [], { tail: end('triangle'), width: 4 }).paths[0].heads).toBeUndefined()
    expect(evaluate(line, 0, 0, [], { head: end('triangle'), tail: end('oval'), width: 4 }).paths[0]).toEqual({ d: 'M0,0L0,0', fill: 'norm', stroke: true })
  })
})
