import { describe, expect, it } from 'vitest'
import type { Layout } from '../../packages/protocol'
import { forgetCard, keepCards, keepFiles, noteCardChange, pendingCards } from './keep-files'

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

describe('keepCards (F4: notes and Terminals main created or removed)', () => {
  const added = (id: string) => ({ added: { node: node(id) } })
  it('keeps a card main added that a write built before it lacks, with its edge, until a write has it', () => {
    const pending = pendingCards()
    noteCardChange(pending, added('n2'))
    const current = layout(['t', 'n2'], [{ id: 'e', source: 't', target: 'n2' }])
    const kept = keepCards(layout(['t']), current, pending)
    expect(ids(kept)).toEqual(['t', 'n2'])
    expect(kept.edges).toEqual([{ id: 'e', source: 't', target: 'n2' }])
    // A write of the view that has it settles it: the next one without it is a removal.
    keepCards(layout(['t', 'n2']), current, pending)
    expect(ids(keepCards(layout(['t']), current, pending))).toEqual(['t'])
  })
  it('respects the person removing it before any write had it', () => {
    const pending = pendingCards()
    noteCardChange(pending, added('n2'))
    forgetCard(pending, 'n2')
    expect(ids(keepCards(layout(['t']), layout(['t', 'n2']), pending))).toEqual(['t'])
  })
  it('keeps out a card main removed that a write built before still has, until a write lacks it', () => {
    const pending = pendingCards()
    noteCardChange(pending, added('n2'))
    noteCardChange(pending, { removed: 'n2' })
    const stale = layout(['t', 'n2'], [{ id: 'e', source: 't', target: 'n2' }])
    const kept = keepCards(stale, layout(['t']), pending)
    expect(ids(kept)).toEqual(['t'])
    expect(kept.edges).toEqual([])
    expect(pending.added.size).toBe(0)
    keepCards(layout(['t']), layout(['t']), pending)
    expect(pending.removed.size).toBe(0)
  })
  it('leaves File cards to keepFiles, added and removed', () => {
    const pending = pendingCards()
    noteCardChange(pending, added('f1'))
    expect(pending.added.size).toBe(0)
    expect(ids(keepCards(layout(['t']), layout(['t', 'f1']), pending))).toEqual(['t', 'f1'])
    noteCardChange(pending, { removed: 'f1' }, true)
    expect(pending.removed.size).toBe(0)
  })
  it('passes the write through without pending cards', () => {
    const sent = layout(['t'])
    expect(keepCards(sent, layout(['t', 'n']), pendingCards())).toBe(sent)
    expect(keepCards(sent, layout(['t', 'n']), undefined)).toBe(sent)
  })
})
