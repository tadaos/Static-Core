import { performance } from 'node:perf_hooks'
import type { LinkActivity } from '../../packages/protocol'

export type ReportLinkActivity = (from: string, to: string) => void

export function coalesceLinkActivity(send: (event: LinkActivity) => void, now = () => performance.now()) {
  const pending = new Map<string, number>()
  return (event: LinkActivity) => {
    const time = now()
    // Entries are inserted in expiry order and each burst emits immediately on its first use.
    for (const [key, expires] of pending) {
      if (expires > time) break
      pending.delete(key)
    }
    const key = JSON.stringify([event.workspace, ...[event.from, event.to].sort()])
    if (pending.has(key)) return
    pending.set(key, time + 400)
    send(event)
  }
}
