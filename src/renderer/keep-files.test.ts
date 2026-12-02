import { describe, expect, it } from 'vitest'
import type { Layout } from '../../packages/protocol'
import { keepFiles } from './keep-files'

const node = (id: string) => ({ id, type: id.startsWith('f') ? 'file' : 'note', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: id } }) as Layout['nodes'][number]
const layout = (ids: string[], edges: Layout['edges'] = []): Layout => ({ nodes: ids.map(node), edges }) as Layout
const ids = (value: Layout) => value.nodes.map(item => item.id)

describe('keepFiles (F3 close)', () => {
  it('keeps the File cards a write built from an older render lacks, in place, with their edges', () => {
    const current = layout(['t', 'f1', 'f2', 'n'], [{ id: 'e', source: 't', target: 'f2' }])
    const kept = keepFiles(layout(['t', 'n']), current)
    expect(ids(kept)).toEqual(['t', 'f1', 'f2', 'n'])
    expect(kept.edges).toEqual([{ id: 'e', source: 't', target: 'f2' }])
  })
  it('lets a write drop any other card, and its edges', () => {
    const kept = keepFiles(layout(['t']), layout(['t', 'n'], [{ id: 'e', source: 't', target: 'n' }]))
    expect(ids(kept)).toEqual(['t'])
    expect(kept.edges).toEqual([])
  })
  it('returns the write itself when it lacks no File card', () => {
    const sent = layout(['t', 'f1'])
    expect(keepFiles(sent, layout(['t', 'f1', 'n']))).toBe(sent)
    expect(keepFiles(sent, undefined)).toBe(sent)
  })
})
