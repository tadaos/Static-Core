import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AutoResumeReadinessReason, AutoResumeProgress, AutoResumeCancelInput, AutoResumeReason, AutoResumeDetailCode } from '../../../packages/protocol/auto-resume'

it('accepts launched without an alarm and rejects free-form reasons or credential fields', () => {
  const progress = { bootId: randomUUID(), workspaceId: randomUUID(), nodeId: randomUUID(), operationId: randomUUID(), cardId: null, generation: null, seq: 0, state: 'launched', resume: 'none', association: 'absent', reason: null, warnings: [], detailCode: null, fallbackUsed: false, at: 0, deadlineAt: null }
  expect(AutoResumeProgress.safeParse(progress).success).toBe(true)
  expect(AutoResumeProgress.safeParse({ ...progress, reason: 'texto PT' }).success).toBe(false)
  expect(AutoResumeProgress.safeParse({ ...progress, token: 'secret' }).success).toBe(false)
  expect(AutoResumeCancelInput.safeParse({ workspaceId: randomUUID(), nodeId: randomUUID() }).success).toBe(true)
  expect(AutoResumeReason.options).toContain('generation_changed')
  expect(AutoResumeDetailCode.options).toContain('pty_limit')
})

it('allows only closed readiness codes in progress, never raw terminal text', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const progress = { bootId: id, workspaceId: id, nodeId: id, operationId: id, cardId: id, generation: 1, seq: 1,
    state: 'waiting_user', resume: 'exact', association: 'confirmed', reason: null, warnings: [], detailCode: null,
    fallbackUsed: false, at: 0, deadlineAt: 60000, readinessReason: 'hooks_review' }
  expect(AutoResumeProgress.parse(progress).readinessReason).toBe('hooks_review')
  for (const readinessReason of ['Review hooks at C:/private/project', 'unknown_custom_code']) {
    expect(AutoResumeReadinessReason.safeParse(readinessReason).success).toBe(false)
    expect(AutoResumeProgress.safeParse({ ...progress, readinessReason }).success).toBe(false)
  }
})
