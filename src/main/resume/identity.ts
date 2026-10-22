import { z } from 'zod'

export type CardAssociation = { provider: string; providerId: string; cwd: string }
export type Association = { state: 'unchanged' } | { state: 'confirmed'; agent: CardAssociation } | { state: 'invalidated'; reason: 'invalid_id' | 'provider_changed' | 'revoked' }
export function validConversationId(provider: string, id: string): boolean {
  if (provider === 'claude' || provider === 'codex') return z.string().uuid().safeParse(id).success
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(id)
}
export function validCwd(cwd: string | undefined): cwd is string {
  return !!cwd && cwd.length <= 1024 && !/[\p{Cc}\p{Cf}]/u.test(cwd)
}
export function associate(input: {
  previous?: CardAssociation
  provider: string
  providerId?: string | null
  cwd?: string
  authenticatedRoot: boolean
  current: boolean
  launched?: boolean
  revoked?: boolean
}): Association {
  if (!input.current) return { state: 'unchanged' }
  if (input.revoked) return { state: 'invalidated', reason: 'revoked' }
  if (input.launched && input.previous && input.previous.provider !== input.provider) return { state: 'invalidated', reason: 'provider_changed' }
  if (!input.authenticatedRoot || !input.providerId) {
    if (input.previous && !validConversationId(input.previous.provider, input.previous.providerId)) return { state: 'invalidated', reason: 'invalid_id' }
    return { state: 'unchanged' }
  }
  if (!validConversationId(input.provider, input.providerId)) return { state: 'invalidated', reason: 'invalid_id' }
  if (!validCwd(input.cwd)) return { state: 'unchanged' }
  return { state: 'confirmed', agent: { provider: input.provider, providerId: input.providerId, cwd: input.cwd } }
}
