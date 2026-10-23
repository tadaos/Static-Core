import { randomUUID } from 'node:crypto'
import { PortalBinding, PortalNode, PortalProgress, type PortalErrorCode } from '../../../packages/protocol/portal'

const key = (node: PortalNode) => `${node.workspaceId}:${node.portalId}`
export type PortalInvalidation = { cause: 'navigation' | 'target' | 'destroy'; owner?: object }
export class PortalLifecycle {
  private states = new Map<string, PortalProgress>()
  private listeners = new Set<(event: PortalProgress) => void>()
  private progressQueue: PortalProgress[] = []
  private emitting = false
  private invalidations = new Set<(binding: PortalBinding, context: PortalInvalidation) => void>()
  onProgress(listener: (event: PortalProgress) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  onInvalidate(listener: (binding: PortalBinding, context: PortalInvalidation) => void) {
    this.invalidations.add(listener)
    return () => { this.invalidations.delete(listener) }
  }
  private emit(state: PortalProgress): void {
    state = this.states.get(key(state.binding)) ?? state
    state.seq++
    this.progressQueue.push(structuredClone(state))
    if (this.emitting) return
    this.emitting = true
    try {
      while (this.progressQueue.length) {
        const progress = this.progressQueue.shift()!
        for (const listener of this.listeners) {
          try { listener(structuredClone(progress)) } catch { /* UI failure cannot escape a guest event. */ }
        }
      }
    } finally {
      this.emitting = false
    }
  }
  private invalidate(state: PortalProgress, context: PortalInvalidation): void {
    const old = { ...state.binding }
    state.binding.generation++
    state.driver = null
    state.hasGrant = false
    state.driving = false
    for (const listener of this.invalidations) {
      try { listener(old, context) } catch { /* Cleanup failure must not resurrect the old generation. */ }
    }
  }
  create(input: PortalNode): PortalBinding {
    const node = PortalNode.parse(input)
    const previous = this.states.get(key(node))
    if (previous && !previous.destroyed) throw new Error('portal_busy')
    const binding = { ...node, instance: randomUUID(), generation: 1 }
    const state: PortalProgress = { binding, epoch: (previous?.epoch ?? 0) + 1, seq: previous?.seq ?? 0, url: '', title: '', loading: false, attached: false, destroyed: false, canGoBack: false, canGoForward: false, driver: null, hasGrant: false, driving: false, error: null }
    this.states.set(key(node), state)
    this.emit(state)
    return { ...binding }
  }
  snapshot(node: PortalNode): PortalProgress {
    const state = this.states.get(key(PortalNode.parse(node)))
    if (!state) throw new Error('portal_not_found')
    return structuredClone(state)
  }
  require(binding: PortalBinding): PortalProgress {
    PortalBinding.parse(binding)
    const state = this.snapshot({ workspaceId: binding.workspaceId, portalId: binding.portalId })
    if (state.binding.instance !== binding.instance || state.binding.generation !== binding.generation) throw new Error('portal_generation_changed')
    if (state.destroyed) throw new Error('portal_destroyed')
    return state
  }
  update(binding: PortalBinding, patch: Partial<Pick<PortalProgress, 'url' | 'title' | 'loading' | 'attached' | 'canGoBack' | 'canGoForward' | 'driver' | 'hasGrant' | 'driving' | 'error'>>): void {
    this.require(binding)
    const state = this.states.get(key(binding))!
    const next = PortalProgress.parse({ ...state, ...patch })
    if (JSON.stringify(next) === JSON.stringify(state)) return
    this.states.set(key(binding), next)
    this.emit(next)
  }
  changeGeneration(binding: PortalBinding, context: PortalInvalidation = { cause: 'target' }): PortalBinding {
    this.require(binding)
    const state = this.states.get(key(binding))!
    this.invalidate(state, context)
    this.emit(state)
    return { ...state.binding }
  }
  error(binding: PortalBinding, code: PortalErrorCode): void {
    this.update(binding, { error: { code, mayHaveActed: false } })
  }
  destroy(binding: PortalBinding): void {
    const state = this.states.get(key(binding))
    if (!state || state.destroyed || state.binding.instance !== binding.instance || state.binding.generation !== binding.generation) return
    state.destroyed = true
    state.attached = false
    state.loading = false
    this.invalidate(state, { cause: 'destroy' })
    this.emit(state)
  }
}
