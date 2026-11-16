import { z } from 'zod'
import { ComponentId, type ComponentBinding, type ComponentDecisionKey, type ComponentManifest } from '../../../packages/protocol/components'
import type { ComponentGrant } from '../../../packages/protocol'

// What a component card's permissions dialog freezes when it opens (§6.4, B2 part 2), and what main checks every
// decision against: the card's live instance, with exactly this identity.
export const ComponentProofSchema = z.object({
  componentId: ComponentId,
  manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
  instance: z.string().uuid(),
  generation: z.number().int().positive()
}).strict()
export const proofOf = (binding: ComponentBinding) => ({ componentId: binding.componentId, manifestHash: binding.manifestHash, instance: binding.instance, generation: binding.generation })
// The capabilities a manifest asks for, in the dialog's order: the closed ones, each http origin on its own, then each
// declared secret (secret:<key>, §6.4 §10: the per-key decision that lets the host inject it).
export function asked(manifest: ComponentManifest) {
  return [...(['agents', 'context', 'git', 'storage', 'usage', 'dispatch', 'notes'] as const).filter(capability => manifest.requests[capability] === true), ...(manifest.requests.http ?? []).map(origin => `http:${origin}`),
    ...(manifest.requests.open ?? []).map(origin => `open:${origin}`),
    ...(manifest.secrets ?? []).map(secret => `secret:${secret.key}`),
    // v2 V2 (§21): one decision per declared action (lets agents propose it; each use still needs approval in V3).
    ...(manifest.actions ?? []).map(action => `action:${action.key}`)]
}
export function grants(manifest: ComponentManifest, saved: { capability: string; allowed: boolean }[]): ComponentGrant[] {
  const decided = new Map(saved.map(each => [each.capability, each.allowed]))
  return asked(manifest).map(capability => ({ capability, decision: !decided.has(capability) ? 'undecided' : decided.get(capability) ? 'allowed' : 'denied' }))
}
// The tuple a decision is saved under, projected field by field: never the binding spread (its instance, node and
// generation are not part of a decision).
export const decisionKey = (binding: Pick<ComponentBinding, 'componentId' | 'manifestHash' | 'workspaceId'>, capability: string): ComponentDecisionKey =>
  ({ componentId: binding.componentId, manifestHash: binding.manifestHash, workspaceId: binding.workspaceId, capability })
export const sameInstance = (a: ComponentBinding, b: ComponentBinding) =>
  a.instance === b.instance && a.workspaceId === b.workspaceId && a.nodeId === b.nodeId && a.componentId === b.componentId && a.manifestHash === b.manifestHash && a.generation === b.generation
// The card's live binding if it is the one the proof names; a changed instance (reloaded, another manifest, ended)
// refuses the decision.
export function proven(current: ComponentBinding | undefined, node: { workspaceId: string; nodeId: string }, input: unknown) {
  const proof = ComponentProofSchema.parse(input)
  if (!current || current.workspaceId !== node.workspaceId || current.nodeId !== node.nodeId || current.instance !== proof.instance || current.componentId !== proof.componentId || current.manifestHash !== proof.manifestHash || current.generation !== proof.generation) throw new Error('component_document_changed')
  return current
}
