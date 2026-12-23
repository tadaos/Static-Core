import type { StartupResult, TerminalOpened } from '../../packages/protocol'
import type { Reopen } from './reopen'

export type BootCard = { workspaceId: string; nodeId: string }
export type BootTerminalsDeps = {
  // The card as saved now; undefined when it is gone or already has a running shell.
  card(workspaceId: string, nodeId: string): { autoRun: boolean } | undefined
  reopen: Reopen
  opened(event: TerminalOpened): void
}
// The Terminal cards of the open projects get their shells back when the app opens, one at a time, in the saved order:
// each through Reabrir's path, its startup command run only when the card says so (autoRun), else typed without Enter.
// A card the user reopens, closes or removes meanwhile leaves the queue (cancel). One that fails stays ended, with its
// Reabrir button.
export class BootTerminals {
  private queue: BootCard[] = []
  private current?: BootCard & { abort: AbortController; done: Promise<void> }
  private closed = false
  constructor(private deps: BootTerminalsDeps) {}
  async start(cards: BootCard[]) {
    this.queue = [...cards]
    for (let next = this.queue.shift(); next && !this.closed; next = this.queue.shift()) {
      const abort = new AbortController(), done = this.open(next, abort.signal)
      this.current = { ...next, abort, done }
      await done
      this.current = undefined
    }
  }
  private async open({ workspaceId, nodeId }: BootCard, signal: AbortSignal) {
    try {
      const card = this.deps.card(workspaceId, nodeId)
      if (!card) return
      const { sessionId, startup } = await this.deps.reopen(workspaceId, nodeId, { enter: card.autoRun, signal })
      this.deps.opened({ workspaceId, nodeId, sessionId, startup: startup as StartupResult })
    } catch (error) { if (!signal.aborted) console.warn('staticCore: terminal not reopened at boot', nodeId, error instanceof Error ? error.message : error) }
  }
  // Takes the card out of the queue; one being opened is stopped (a shell already started stays) and waited for.
  async cancel(workspaceId: string, nodeId: string) {
    const same = (card: BootCard) => card.workspaceId === workspaceId && card.nodeId === nodeId
    this.queue = this.queue.filter(card => !same(card))
    const current = this.current
    if (current && same(current)) { current.abort.abort(); await current.done }
  }
  async close() { this.closed = true; this.queue = []; this.current?.abort.abort(); await this.current?.done }
}
