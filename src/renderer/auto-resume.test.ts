import { describe, expect, it } from 'vitest'
import { AUTO_RESUME_DETAIL_CODES, AUTO_RESUME_REASONS, type AutoResumeProgress } from '../../packages/protocol'
import { DETAILS, REASONS, autoResumeStatus } from './auto-resume'

const progress = (change: Partial<AutoResumeProgress>): AutoResumeProgress => ({ bootId: 'b', workspaceId: 'w', nodeId: 'n', operationId: 'o', cardId: null, generation: null, seq: 0, state: 'queued', resume: 'none', association: 'absent', reason: null, warnings: [], detailCode: null, fallbackUsed: false, at: 0, deadlineAt: null, ...change })

describe('the boot auto-resume on the card (§6.5 §5)', () => {
  it('words every closed code', () => {
    expect(Object.keys(REASONS).sort()).toEqual([...AUTO_RESUME_REASONS].sort())
    expect(Object.keys(DETAILS).sort()).toEqual([...AUTO_RESUME_DETAIL_CODES].sort())
  })
  it('a status while it runs; at the end only "aguardando você" or a resume left out; no alarm otherwise', () => {
    expect(autoResumeStatus(progress({ state: 'waiting_ready' }))).toEqual({ text: 'Aguardando o agente ficar pronto…', running: true, alert: false })
    for (const state of ['ready', 'launched', 'prefilled', 'skipped', 'cancelled'] as const) expect(autoResumeStatus(progress({ state })), state).toBe(null)
    expect(autoResumeStatus(progress({ state: 'ready', warnings: ['indeterminate'], detailCode: 'no_saved_agent' }))).toEqual({ text: 'Retomada indeterminada: sem conversa registrada.', running: false, alert: false })
    expect(autoResumeStatus(progress({ state: 'waiting_user', reason: 'timeout', warnings: ['indeterminate'], detailCode: 'no_saved_agent' }))?.text).toBe('Aguardando você: o agente não ficou pronto em 60 s. Retomada indeterminada: sem conversa registrada.')
    expect(autoResumeStatus(progress({ state: 'waiting_user', reason: 'launch_failed', detailCode: 'pty_limit' }))).toEqual({ text: 'Aguardando você: limite de terminais abertos atingido.', running: false, alert: true })
  })
})
