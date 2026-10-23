import { useCallback, useEffect, useRef, useState } from 'react'
import type { DeliveryQueueSnapshot, ResolveDelivery } from '../../../packages/protocol'
import { api } from '../api'
import { AGENT_CHANGED, QueuePanel, agentChanged, shortId, type QueueRequest, type QueueState, type Resolution } from '../queue'

// The card's agent, Fila and delivery state (L4.4 F3, 6.2 §5), by its stable node: one snapshot drives the chips or
// the agent badge, the Fila and the delivery badge, also while the card has no agent (an uncertain request may still
// block it). Every 3 s with an agent; otherwise every 15 s and soon after an Enter typed in it (nudge), which is how
// an agent starts there. A reply that lands after a newer request was made is dropped. A card of a hidden workspace
// is not polled (A4); it is read again as soon as its workspace is back on screen.
export function useCardQueue(workspaceId: string, nodeId: string, sessionId: string, visible = true) {
  const [snapshot, setSnapshot] = useState<DeliveryQueueSnapshot | null>(null)
  const [error, setError] = useState('')
  const latest = useRef(0), nudged = useRef<ReturnType<typeof setTimeout>[]>([])
  const refresh = useCallback(async () => {
    const request = ++latest.current
    try { const next = await api.queue(workspaceId, nodeId); if (request === latest.current) { setSnapshot(next); setError('') } }
    catch (error) { if (request === latest.current) setError(String(error)) }
  }, [workspaceId, nodeId])
  const withAgent = Boolean(snapshot?.agent)
  useEffect(() => { setSnapshot(null); setError('') }, [workspaceId, nodeId, sessionId])
  useEffect(() => {
    if (!visible) return
    void refresh(); const timer = setInterval(() => void refresh(), withAgent ? 3000 : 15000)
    return () => { clearInterval(timer); latest.current++ }
  }, [refresh, withAgent, sessionId, visible])
  // The agent takes a moment to reserve its invocation after the Enter; two reads cover it without a fast poll. Hidden
  // (A4), the card is not read: pending reads are dropped and none is scheduled.
  const visibleRef = useRef(visible); visibleRef.current = visible
  const nudge = useCallback(() => {
    for (const timer of nudged.current) clearTimeout(timer)
    nudged.current = visibleRef.current ? [1000, 4000].map(delay => setTimeout(() => { if (visibleRef.current) void refresh() }, delay)) : []
  }, [refresh])
  useEffect(() => () => { for (const timer of nudged.current) clearTimeout(timer); nudged.current = [] }, [refresh, visible])
  return { snapshot, error, refresh, nudge }
}

// Keyed by the agent, so another agent in the card starts with a clean panel. Pause, cancel and trust name the agent
// shown; once another one holds the card they are refused (agent_changed) and the panel refreshes instead. Resolving an
// uncertain request names the row's original binding; resend goes to the agent shown (expectedTarget). Each action
// keeps its ids (resolutionId, newRequestId) so that repeating it after an error is the same action, never a second.
export function QueueContainer({ cardId, snapshot, error, refresh }: { cardId: string; snapshot: DeliveryQueueSnapshot; error: string; refresh(): Promise<void> }) {
  const agent = snapshot.agent, agentId = agent?.binding.agentId
  const ids = useRef(new Map<string, { resolutionId: string; newRequestId: string }>())
  const state: QueueState = { agent, paused: snapshot.paused, requests: snapshot.requests, loading: false, ...(error ? { error } : {}), notice: snapshot.delivery.reason, trust: snapshot.delivery.trust, codexVersion: snapshot.delivery.codexVersion, hooks: snapshot.delivery.hooks }
  const act = async (action: () => Promise<unknown>) => {
    try { await action() } catch (error) { await refresh(); throw agentChanged(error) ? new Error(AGENT_CHANGED) : error }
    await refresh()
  }
  const resolve = (request: QueueRequest, action: Resolution) => {
    const key = `${request.id}/${action}`
    const own = ids.current.get(key) ?? { resolutionId: crypto.randomUUID(), newRequestId: crypto.randomUUID() }
    ids.current.set(key, own)
    const base = { binding: request.binding!, requestId: request.id, resolutionId: own.resolutionId }
    const input: ResolveDelivery = action === 'mark_delivered' ? { ...base, action }
      : action === 'cancel' ? { ...base, action, acknowledgeMayHaveBeenDelivered: true }
      : { ...base, action, acknowledgeDuplicateRisk: true, newRequestId: own.newRequestId, expectedTarget: agent!.binding }
    return act(() => api.resolveDelivery(input))
  }
  return <QueuePanel name={agentId ? shortId(agentId) : 'este card'} state={state} onRefresh={refresh}
    onPause={agentId ? paused => act(() => api.pauseQueue(cardId, agentId, paused)) : undefined}
    onCancel={requestId => act(() => agentId ? api.cancelRequest(cardId, agentId, requestId) : Promise.reject(new Error('Sem agente no card.')))}
    onResolve={resolve}
    onTrust={agentId ? trusted => act(() => api.trustClaude(cardId, agentId, trusted)) : undefined}/>
}
