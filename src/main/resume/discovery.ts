import { win32, posix } from 'node:path'
import type { AutoResumeReason } from '../../../packages/protocol/auto-resume'
import { validConversationId, validCwd } from './identity'

export type DiscoveryScope = {
  operationId: string
  workspaceId: string
  nodeId: string
  cardId: string
  agentId: string | null
  generation: number
  provider: string
  cwd: string
}
export type InventoryEntry = { id: string; cwd: string; revision: string; evidenceKey: string }
export type DiscoveryResult = { kind: 'confirmed'; providerId: string; evidenceKey: string } | { kind: 'indeterminate'; reason: AutoResumeReason }
export interface ConversationDiscovery {
  inventory(scope: DiscoveryScope, signal: AbortSignal): Promise<InventoryEntry[]>
  identify(scope: DiscoveryScope, before: InventoryEntry[], after: InventoryEntry[]): DiscoveryResult
}
export type DiscoveryStorage = {
  read(scope: DiscoveryScope, signal: AbortSignal): Promise<InventoryEntry[]>
  // Provider-validated metadata must tie the candidate to this operation, agent and generation.
  belongs(scope: DiscoveryScope, entry: InventoryEntry): boolean
}
function sameCwd(a: string, b: string): boolean {
  if (/^(?:[A-Za-z]:[\\/]|\\\\)/.test(a) && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(b)) return win32.resolve(a).toLowerCase() === win32.resolve(b).toLowerCase()
  return posix.isAbsolute(a) && posix.isAbsolute(b) && posix.normalize(a) === posix.normalize(b)
}
export function createDiscovery(provider: string, storage?: DiscoveryStorage): ConversationDiscovery {
  return {
    async inventory(scope, signal) {
      if (signal.aborted) throw new Error('superseded')
      if (!storage || scope.provider !== provider) return []
      const entries = await storage.read({ ...scope }, signal)
      if (signal.aborted) throw new Error('superseded')
      if (entries.length > 1000) throw new Error('discovery_limit')
      return entries.map(entry => {
        if (!validConversationId(provider, entry.id) || !validCwd(entry.cwd) || !/^[A-Za-z0-9_.:-]{1,256}$/.test(entry.revision) || !/^[A-Za-z0-9_.:-]{1,256}$/.test(entry.evidenceKey)) throw new Error('discovery_invalid')
        return { ...entry }
      })
    },
    identify(scope, before, after) {
      if (!storage || scope.provider !== provider || !scope.agentId || !validCwd(scope.cwd)) return { kind: 'indeterminate', reason: 'indeterminate' }
      if (before.length > 1000 || after.length > 1000) return { kind: 'indeterminate', reason: 'discovery_ambiguous' }
      const changed = after.filter(entry => validConversationId(provider, entry.id) && validCwd(entry.cwd) && /^[A-Za-z0-9_.:-]{1,256}$/.test(entry.revision) && /^[A-Za-z0-9_.:-]{1,256}$/.test(entry.evidenceKey) && sameCwd(scope.cwd, entry.cwd) &&
        !before.some(old => old.id === entry.id && old.revision === entry.revision && old.evidenceKey === entry.evidenceKey))
      let candidates: InventoryEntry[]
      try {
        candidates = changed.filter(entry => storage.belongs({ ...scope }, { ...entry }))
      } catch {
        return { kind: 'indeterminate', reason: 'discovery_ambiguous' }
      }
      if (candidates.length !== 1) return { kind: 'indeterminate', reason: 'discovery_ambiguous' }
      return { kind: 'confirmed', providerId: candidates[0].id, evidenceKey: candidates[0].evidenceKey }
    }
  }
}
export function classifyResumeFailure(_provider: string, _binding: unknown, _screen: unknown): { kind: 'unproven' } {
  return { kind: 'unproven' }
}
