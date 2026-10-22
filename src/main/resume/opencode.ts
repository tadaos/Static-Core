import { createDiscovery } from './discovery'
export { classifyResumeFailure } from './discovery'
// No installed binary/storage contract has been validated by the user.
export function createOpenCodeDiscovery() {
  return createDiscovery('opencode')
}
