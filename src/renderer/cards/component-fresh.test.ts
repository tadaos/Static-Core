import { describe, expect, it } from 'vitest'
import { markFreshComponent, missingSummary, takeFreshComponent } from './component-fresh'

describe('T1: Falta configurar', () => {
  it('says nothing when nothing is missing, names the labels and picks the tab', () => {
    expect(missingSummary(null)).toBeNull()
    expect(missingSummary({ settings: [], secrets: [] })).toBeNull()
    expect(missingSummary({ settings: [{ key: 'board', label: 'Quadro' }], secrets: [{ key: 'trello', label: 'Trello' }] })).toEqual({ text: 'Falta configurar: Quadro, Trello.', tab: 'settings' })
    expect(missingSummary({ settings: [], secrets: [{ key: 'trello', label: 'Trello' }] })?.tab).toBe('secrets')
  })
  it('a fresh mark is taken once', () => {
    markFreshComponent('n1')
    expect(takeFreshComponent('n1')).toBe(true)
    expect(takeFreshComponent('n1')).toBe(false)
    expect(takeFreshComponent('n2')).toBe(false)
  })
})
