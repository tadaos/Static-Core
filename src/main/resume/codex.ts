import { createDiscovery, type DiscoveryStorage } from './discovery'
export { classifyResumeFailure } from './discovery'
export function createCodexDiscovery(storage?: DiscoveryStorage) {
  return createDiscovery('codex', storage)
}
