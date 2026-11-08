import { describe, expect, it } from 'vitest'
import type { Layout } from '../../../packages/protocol'
import { cardsUsing, switchOptions } from './component-switch'

const listing = [
  { id: 'hello', name: 'Olá', icon: 'component', factory: true },
  { id: 'status', name: 'Status', icon: 'component', factory: true },
  { id: 'hello-copy', name: 'Olá (cópia)', icon: 'component', factory: false, origin: 'hello' },
  { id: 'hello-copy-2', name: 'Olá (cópia 2)', icon: 'component', factory: false, origin: 'hello' },
  { id: 'hello-copy-3', name: 'Olá sem origem', icon: 'component', factory: false },
  { id: 'broken', name: 'broken', icon: 'component', error: 'component_manifest_invalid' }
]

describe('component switch options (C1, decision 5)', () => {
  it('offers a factory card the copies whose origin is its id, never by suffix', () => {
    expect(switchOptions(listing, 'hello').copies.map(item => item.id)).toEqual(['hello-copy', 'hello-copy-2'])
    expect(switchOptions(listing, 'status')).toEqual({ copies: [], original: null })
  })
  it('offers a copy its factory original; a copy without origin nothing', () => {
    expect(switchOptions(listing, 'hello-copy')).toEqual({ copies: [], original: listing[0] })
    expect(switchOptions(listing, 'hello-copy-3')).toEqual({ copies: [], original: null })
    // The installed copy decides, not the card's record.
    expect(switchOptions(listing, 'hello-copy-3', 'hello').original).toBeNull()
  })
  it('offers Voltar ao original for a copy that is gone or refused only through the recorded origin', () => {
    expect(switchOptions(listing, 'gone-copy', 'hello').original?.id).toBe('hello')
    expect(switchOptions(listing, 'broken', 'status').original?.id).toBe('status')
    expect(switchOptions(listing, 'gone-copy').original).toBeNull()
    expect(switchOptions(listing, 'gone-copy', 'hello-copy').original).toBeNull()
  })
  it('counts the cards showing a component', () => {
    const node = (componentId: string, type = 'component') => ({ id: crypto.randomUUID(), type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 't', componentId } })
    const layout: Layout = { nodes: [node('hello'), node('hello'), node('hello-copy'), node('hello', 'note')], edges: [] }
    expect(cardsUsing(layout, 'hello')).toHaveLength(2)
    expect(cardsUsing(undefined, 'hello')).toEqual([])
  })
})
