import type { DeliveryState } from '../../../packages/protocol/delivery'

export type DeliveryEvent =
  | 'prepare' | 'defer' | 'reject' | 'write' | 'confirm' | 'ambiguous' | 'restart'
export type DeliveryStatus = { state: DeliveryState; reason: string | null }
const transitions: Record<DeliveryState, Partial<Record<DeliveryEvent, DeliveryState>>> = {
  queued: { prepare: 'attempting', defer: 'queued', reject: 'failed' },
  attempting: { defer: 'queued', reject: 'failed', write: 'attempted', ambiguous: 'unknown', restart: 'unknown' },
  attempted: { confirm: 'confirmed', ambiguous: 'unknown', restart: 'unknown' },
  confirmed: {}, unknown: { confirm: 'confirmed' }, failed: {}
}
// defer/reject require proof that no write call was made; a crash is never such proof.
export function transitionDelivery(current: DeliveryState, event: DeliveryEvent, reason: string | null = null): DeliveryStatus {
  const state = transitions[current][event]
  if (!state) throw new Error(`delivery_transition_forbidden: ${current}/${event}`)
  return { state, reason: event === 'restart' ? 'app_restarted' : reason }
}
export function migrateDelivery(state: string, outcome: string): DeliveryState {
  if (state === 'submitted' || state === 'confirmed') return 'confirmed'
  if (state === 'injected_unconfirmed' || outcome === 'unknown') return 'unknown'
  if (state === 'queued' && outcome === 'failed') return 'failed'
  if (['queued', 'attempting', 'attempted', 'unknown', 'failed'].includes(state)) return state as DeliveryState
  throw new Error('unknown_delivery_state')
}
