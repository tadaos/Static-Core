import { describe, expect, it } from 'vitest'
import { LayoutSchema, type Layout } from '../../packages/protocol'
import { withoutNoteText } from './note-layout'

describe('withoutNoteText', () => {
  it('drops a legacy note over the cap from the layout save, keeping its mode and color, and accepts it in the schema', () => {
    const layout = { nodes: [
      { id: '00000000-0000-4000-8000-000000000001', type: 'note', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 'Nota', content: 'a'.repeat(65_537), revision: 3, mode: 'read', color: 'blue' } },
      { id: '00000000-0000-4000-8000-000000000002', type: 'terminal', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 'T', content: 'kept' } }
    ], edges: [] } as unknown as Layout
    const sent = withoutNoteText(layout)
    expect(sent.nodes[0].data).toEqual({ title: 'Nota', mode: 'read', color: 'blue' })
    expect(sent.nodes[1].data).toEqual({ title: 'T', content: 'kept' })
    expect(layout.nodes[0].data.content).toHaveLength(65_537) // the local copy keeps the text
    expect(LayoutSchema.safeParse(layout).success).toBe(false) // the defect: the full copy is refused (too_big)
    expect(LayoutSchema.safeParse(sent).success).toBe(true)
  })
})
