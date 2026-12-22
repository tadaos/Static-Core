// The cards whose page the renderer unloaded (F1), as the agents connected to them see it: using one loads it again.
type Kind = 'portal' | 'component'
const LISTS: Record<string, Kind> = { 'portal.list': 'portal', 'component.list': 'component' }
const USES = new Set(['portal.command', 'component.read', 'component.send', 'component.act'])
export class UnloadedCards {
  private ids = new Set<string>()
  constructor(private deps: {
    kind(workspaceId: string, nodeId: string): string | undefined
    connected(agentId: string, nodeId: string): boolean
    reload(nodeIds: string[]): void
    ready(workspaceId: string, nodeId: string): boolean
  }, private wait = 2000) {}
  set(ids: Iterable<string>) { this.ids = new Set(ids) }
  has(nodeId: string) { return this.ids.has(nodeId) }
  // Before a connected agent's request runs. A list gives the new bindings, so it waits for the pages, less than the
  // CLI's 3 s; a request with a binding cannot go on (the instance it names is gone) and says what to do.
  async wake(agent: { id: string; workspaceId: string }, method: string, input: unknown): Promise<void> {
    if (!this.ids.size) return
    const usable = (nodeId: string) => this.ids.has(nodeId) && this.deps.connected(agent.id, nodeId)
    if (USES.has(method)) {
      const { portalId, nodeId } = (input ?? {}) as { portalId?: unknown; nodeId?: unknown }, target = String(portalId ?? nodeId)
      if (!usable(target)) return
      this.deps.reload([target])
      throw new Error('card_unloaded: the card was unloaded to save memory and is loading again; list it again and use its new binding. Nothing was done')
    }
    const kind = LISTS[method]
    if (!kind) return
    const targets = [...this.ids].filter(nodeId => this.deps.kind(agent.workspaceId, nodeId) === kind && usable(nodeId))
    if (!targets.length) return
    this.deps.reload(targets)
    for (const end = Date.now() + this.wait; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50)))
      if (targets.every(nodeId => this.deps.ready(agent.workspaceId, nodeId))) return
    throw new Error('card_unloaded: a connected card was unloaded to save memory and is still loading again; try again in a few seconds (if it goes on, ask the user to reload the card)')
  }
}
