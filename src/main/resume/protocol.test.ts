import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AutoResumeProgress, AutoResumeCancelInput, AutoResumeReason, AutoResumeDetailCode } from '../../../packages/protocol/auto-resume'

it('accepts launched without an alarm and rejects free-form reasons or credential fields', () => {
  const progress = { bootId: randomUUID(), workspaceId: randomUUID(), nodeId: randomUUID(), operationId: randomUUID(), cardId: null, generation: null, seq: 0, state: 'launched', resume: 'none', association: 'absent', reason: null, warnings: [], detailCode: null, fallbackUsed: false, at: 0, deadlineAt: null }
  expect(AutoResumeProgress.safeParse(progress).success).toBe(true)
  expect(AutoResumeProgress.safeParse({ ...progress, reason: 'texto PT' }).success).toBe(false)
  expect(AutoResumeProgress.safeParse({ ...progress, token: 'secret' }).success).toBe(false)
  expect(AutoResumeCancelInput.safeParse({ workspaceId: randomUUID(), nodeId: randomUUID() }).success).toBe(true)
  expect(AutoResumeReason.options).toContain('generation_changed')
  expect(AutoResumeDetailCode.options).toContain('pty_limit')
})
