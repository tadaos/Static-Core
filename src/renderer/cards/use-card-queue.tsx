import { useCallback, useEffect, useRef, useState } from 'react'
import type { QueueAgent, QueueSnapshot } from '../../../packages/protocol'
import { api } from '../api'
import { AGENT_CHANGED, QueuePanel, agentChanged, type QueueState } from '../queue'

// The card's agent, Fila and delivery state (L4.4 F3), polled while the card is live: one snapshot drives the chips or
// the agent badge, the Fila and the delivery badge. Every 3 s with an agent; an idle shell is read every 15 s and soon
// after an Enter typed in it (nudge), which is how an agent starts there. A reply that lands after a newer request was
// made is dropped.
export function useCardQueue(cardId: string, live: boolean) {
  const [snapshot, setSnapshot] = useState<QueueSnapshot | null>(null)
  const [error, setError] = useState('')
  const latest = useRef(0), nudged = useRef<ReturnType<typeof setTimeout>[]>([])
  const refresh = useCallback(async () => {
    const request = ++latest.current
    try { const next = await api.queue(cardId); if (request === latest.current) { setSnapshot(next); setError('') } }
    catch (error) { if (request === latest.current) setError(String(error)) }
  }, [cardId])
  const withAgent = Boolean(snapshot?.agent)
  useEffect(() => { setSnapshot(null); setError('') }, [cardId, live])
  useEffect(() => {
    if (!live) return
    void refresh(); const timer = setInterval(() => void refresh(), withAgent ? 3000 : 15000)
    return () => { clearInterval(timer); latest.current++ }
  }, [refresh, live, withAgent])
  // The agent takes a moment to reserve its invocation after the Enter; two reads cover it without a fast poll.
  const nudge = useCallback(() => {
    for (const timer of nudged.current) clearTimeout(timer)
    nudged.current = [1000, 4000].map(delay => setTimeout(() => void refresh(), delay))
  }, [refresh])
  useEffect(() => () => { for (const timer of nudged.current) clearTimeout(timer) }, [refresh])
  return { snapshot, error, refresh, nudge }
}
// Keyed by the agent, so another agent in the card starts with a clean panel. The actions name the agent shown; once
// another one holds the card they are refused (agent_changed) and the panel refreshes instead.
export function QueueContainer({ cardId, agent, snapshot, error, refresh }: { cardId: string; agent: QueueAgent; snapshot: QueueSnapshot; error: string; refresh(): Promise<void> }) {
  const state: QueueState = { paused: snapshot.paused, requests: snapshot.requests, loading: false, ...(error ? { error } : {}), notice: snapshot.delivery.reason, trust: snapshot.delivery.trust, codexVersion: snapshot.delivery.codexVersion }
  const act = async (action: () => Promise<void>) => {
    try { await action() } catch (error) { await refresh(); throw agentChanged(error) ? new Error(AGENT_CHANGED) : error }
    await refresh()
  }
  return <QueuePanel sessionId={agent.invocationId} state={state} onRefresh={refresh}
    onPause={paused => act(() => api.pauseQueue(cardId, agent.invocationId, paused))}
    onCancel={requestId => act(() => api.cancelRequest(cardId, agent.invocationId, requestId))}
    onResolve={requestId => act(() => api.resolveRequest(cardId, agent.invocationId, requestId))}
    onTrust={trusted => act(() => api.trustClaude(cardId, agent.invocationId, trusted))}/>
}
