import { describe, expect, it } from 'vitest'
import { FileStatus } from '../../../packages/protocol/file'
import { STATUS, formatBytes, newerState, previewProblem, revisionLabel, zoomLabel } from './file-state'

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
})
