import type { Deliver } from './dispatcher'
export type ClaudeDeliveryInput = Parameters<Deliver>[0]
export type ClaudeDeliveryResult = Awaited<ReturnType<Deliver>>

// All paste/Enter transactions live in DeliveryHost. Unwired main fails closed.
export function createClaudeDelivery(_options: {terminals:unknown;version:(id:string)=>string|null}): Deliver {
  return async () => ({ state: 'not_ready', reason: 'delivery_host_required' })
}
