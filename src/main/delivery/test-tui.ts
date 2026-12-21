import type { TuiDelivery } from '../dispatcher'
import type { Verdict } from './adapter'
import { createCodexAdapter } from './codex'
import { codexInspection } from './codex.test-screens'

// A TUI for dispatcher tests, in place of a real terminal: a Codex-shaped composer on a fake clock. What is pasted
// shows in the composer and an Enter clears it (the host then confirms the request by screen), unless `clears` is off.
export function fakeTui(registry: { get(id: string): { generation: number } }, options: {
  hooks?: boolean
  // A verdict to give in place of the composer's own (null: the composer's).
  ready?: () => Verdict | null
  // Called at each wait of the host, after the clock advanced.
  sleep?: (ms: number) => void | Promise<void>
  // Called before each write reaches the screen; a throw is the PTY refusing it.
  write?: (text: string) => void
} = {}) {
  let clock = 100000, seq = 1, content: string | undefined
  const writes: string[] = [], codex = createCodexAdapter()
  const screen = { clears: true, clear() { content = undefined; seq++ } }
  const tui: TuiDelivery = {
    deliveryLaunchBaseline: () => ({ promptRevision: 1, promptSeq: 1 }),
    preset: () => ({ delivery: 'tui', detector: 'codex', hooks: options.hooks ?? false }),
    adapters: { codex: { ...codex, ready: shown => options.ready?.() ?? codex.ready(shown) } },
    terminal: {
      now: () => clock,
      sleep: async ms => { clock += ms; await options.sleep?.(ms) },
      pasteTimeoutMs: 300,
      inspect: async id => codexInspection(content, { seq, generation: registry.get(id).generation }),
      write: (_id, text) => {
        options.write?.(text)
        writes.push(text); seq++
        if (text !== '\r') content = text.slice(6, -6)
        else if (screen.clears) content = undefined
      }
    }
  }
  // pastes: the texts written between the paste markers, in order (an Enter is not one).
  return { tui, writes, screen, pastes: () => writes.filter(text => text !== '\r').map(text => text.slice(6, -6)) }
}
