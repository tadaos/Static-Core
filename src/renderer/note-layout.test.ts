import { describe, expect, it } from 'vitest'
import { LayoutSchema, type Layout } from '../../packages/protocol'
import { mergeNote, NOTE_LIMIT, noteChange, withoutNoteText } from './note-layout'

describe('noteChange', () => {
  const clean = { text: 'a', saved: 'a', revision: 2 }, dirty = { ...clean, text: 'a mine' }
  it('ignores a version already seen', () => {
    expect(noteChange(dirty, { content: 'b', revision: 2 })).toBe('ignore')
    expect(noteChange(clean, { content: 'b', revision: 1 })).toBe('ignore')
  })
  it('takes a newer version when nothing unsaved would be lost, and asks when something would', () => {
    expect(noteChange(clean, { content: 'b', revision: 3 })).toBe('adopt')
    expect(noteChange(dirty, { content: 'a mine', revision: 3 })).toBe('adopt')
    expect(noteChange(dirty, { content: 'b', revision: 3 })).toBe('ask')
  })
  it('knows the echo of its own save while the person keeps typing, but not another write in its place', () => {
    const typing = { text: 'a mine more', saved: 'a', revision: 2, sent: { content: 'a mine', revision: 2 } }
    expect(noteChange(typing, { content: 'a mine', revision: 3 })).toBe('ignore')
    expect(noteChange(typing, { content: 'b', revision: 3 })).toBe('ask')
    expect(noteChange(typing, { content: 'a mine', revision: 4 })).toBe('ask')
  })
})

describe('mergeNote', () => {
  it('gives exactly the version chosen', () => {
    expect(mergeNote('theirs', 'mine', 'theirs')).toBe('theirs')
    expect(mergeNote('mine', 'mine', 'theirs')).toBe('mine')
  })
  it('joins the new version and mine with one blank line, whatever the first ends with', () => {
    for (const end of ['', '\n', '\n\n']) expect(mergeNote('both', 'mine', `theirs${end}`)).toBe('theirs\n\nmine')
    expect(mergeNote('both', 'mine', '')).toBe('mine')
    expect(mergeNote('both', '', 'theirs')).toBe('theirs')
  })
  it('refuses to join past the limit, never cutting', () => {
    expect(mergeNote('both', 'b', 'a'.repeat(NOTE_LIMIT - 3))).toHaveLength(NOTE_LIMIT)
    expect(mergeNote('both', 'bb', 'a'.repeat(NOTE_LIMIT - 3))).toBeNull()
  })
})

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
