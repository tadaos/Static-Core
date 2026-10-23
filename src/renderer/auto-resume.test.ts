import { describe, expect, it } from 'vitest'
import { AUTO_RESUME_DETAIL_CODES, AUTO_RESUME_REASONS, AutoResumeReadinessReason, type AutoResumeProgress } from '../../packages/protocol'
import { DETAILS, READINESS, REASONS, autoResumeStatus } from './auto-resume'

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
  it('words every readiness code; a hooks review asks the user, a timeout keeps the last code with its warnings', () => {
    expect(Object.keys(READINESS).sort()).toEqual([...AutoResumeReadinessReason.options].sort())
    expect(autoResumeStatus(progress({ state: 'waiting_user', reason: null, readinessReason: 'hooks_review' }))).toEqual({ text: 'Aguardando você: o agente pede que você revise os hooks no terminal; nada é aprovado automaticamente.', running: false, alert: true })
    expect(autoResumeStatus(progress({ state: 'waiting_user', reason: 'timeout', readinessReason: 'modal_or_busy', warnings: ['indeterminate'], detailCode: 'no_saved_agent' }))?.text).toBe('Aguardando você: o agente não ficou pronto em 60 s (último sinal: o agente está ocupado ou com um diálogo aberto). Retomada indeterminada: sem conversa registrada.')
    expect(autoResumeStatus(progress({ state: 'waiting_ready', readinessReason: 'not_started' }))?.text).toBe('Aguardando o agente ficar pronto… (o agente ainda não começou)')
  })
})
