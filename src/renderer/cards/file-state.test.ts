import { describe, expect, it } from 'vitest'
import { FileStatus } from '../../../packages/protocol/file'
import { STATUS, formatBytes, newerState, previewKey, previewProblem, revisionLabel, stepMatch, zoomLabel } from './file-state'

const state = (seq: number) => ({ workspaceId: '00000000-0000-4000-8000-000000000001', nodeId: '00000000-0000-4000-8000-000000000002', seq, name: 'a.pdf', format: 'pdf' as const, status: 'ready' as const, revision: null })

describe('file card state', () => {
  it('has a word, a tone and an action for every status of the contract', () => {
    for (const status of FileStatus.options) {
      expect(STATUS[status].word).toBeTruthy()
      if (status !== 'ready' && status !== 'capturing') { expect(STATUS[status].hint).toBeTruthy(); expect(STATUS[status].actions.length).toBeGreaterThan(0) }
    }
    expect(STATUS.missing.actions).toEqual(['locate'])
    expect(STATUS.changed.actions).toEqual(['refresh'])
  })
  it('keeps only newer events', () => {
    expect(newerState(state(2), null)).toBe(true)
    expect(newerState(state(2), state(1))).toBe(true)
    expect(newerState(state(2), state(2))).toBe(false)
    expect(newerState(state(1), state(2))).toBe(false)
  })
  it('says preview failures in Portuguese with their action', () => {
    expect(previewProblem('password_required', 'pdf').action).toBe('openExternal')
    expect(previewProblem('invalid_document', 'txt').text).toContain('texto')
    expect(previewProblem('renderer_gone', 'pdf').action).toBe('reload')
    expect(previewProblem('load_failed', 'pdf').action).toBe('reload')
  })
  it('formats sizes, revisions and zoom', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1,5 KB')
    expect(formatBytes(50 * 1024 * 1024)).toBe('50,0 MB')
    expect(revisionLabel({ hash: 'ab'.repeat(32), bytes: 2048, verified: true })).toBe('rev. abababab · 2,0 KB')
    expect(revisionLabel(null)).toBe('sem prévia')
    expect(zoomLabel(1.25)).toBe('125%')
  })
  it('a new format with the same hash takes a new preview (F1b)', () => {
    const hash = 'ab'.repeat(32)
    expect(previewKey(hash, 'pdf')).not.toBe(previewKey(hash, 'txt'))
    expect(previewKey(hash, 'pdf')).toBe(previewKey(hash, 'pdf'))
    expect(previewKey(null, 'pdf')).toBeNull()
  })
  it('steps through the hits with wrap-around', () => {
    expect(stepMatch(-1, 3, 1)).toBe(0)
    expect(stepMatch(-1, 3, -1)).toBe(2)
    expect(stepMatch(2, 3, 1)).toBe(0)
    expect(stepMatch(0, 3, -1)).toBe(2)
    expect(stepMatch(0, 0, 1)).toBe(-1)
  })
})
