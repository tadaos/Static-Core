import type { Deliver } from './dispatcher'

// Compatibility until main injects TuiDelivery. No queue subprocess transport remains.
export function createCodexDelivery(_options: {registry:unknown;inspect:(id:string)=>Promise<unknown>}): Deliver {
  return async () => ({ state: 'not_ready', reason: 'delivery_host_required' })
}
