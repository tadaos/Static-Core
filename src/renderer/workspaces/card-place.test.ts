import { describe, expect, it } from 'vitest'
import type { CanvasNode } from '../../../packages/protocol'
import { besideCard, besideCards } from './card-place'

const node = (id: string, x: number, y: number, width?: number, height?: number) => ({ id, type: 'file', schemaVersion: 1, position: { x, y }, width, height, data: { title: id } }) as CanvasNode
const size = { width: 440, height: 480 }

describe('where a card nobody drew goes', () => {
  it('starts at the origin of an empty canvas, else right of every card', () => {
    expect(besideCards({ nodes: [] }, size)).toEqual({ x: 0, y: 0, ...size })
    expect(besideCards({ nodes: [node('a', 0, 50, 100, 100), node('b', 500, 90, 100, 100)] }, size)).toEqual({ x: 624, y: 50, ...size })
  })
  it('goes right beside the card asked for', () => {
    expect(besideCard({ nodes: [node('a', 10, 20, 300, 400), node('b', 10, 900, 2000, 100)] }, 'a', size)).toEqual({ x: 334, y: 20, ...size })
  })
  it('uses the kind\'s own size when the card has none saved', () => {
    expect(besideCard({ nodes: [node('a', 0, 0)] }, 'a', size).x).toBe(484)
  })
  it('goes past every card when that place is taken or the card is gone', () => {
    const nodes = [node('a', 0, 0, 300, 400), node('b', 350, 100, 300, 100)]
    expect(besideCard({ nodes }, 'a', size)).toEqual({ x: 674, y: 0, ...size })
    expect(besideCard({ nodes }, 'x', size)).toEqual({ x: 674, y: 0, ...size })
  })
})
