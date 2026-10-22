import { createDiscovery, type DiscoveryStorage } from './discovery'
export { classifyResumeFailure } from './discovery'
export function createClaudeDiscovery(storage?: DiscoveryStorage) {
  return createDiscovery('claude', storage)
}
