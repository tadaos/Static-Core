// The Fila by card (L4.4 F3, contract in progress/m2/terminal-primeiro.md): a card's queue is its current agent's, the
// invocation typed in its shell or a legacy agent card itself, captured once per snapshot. The actions name the agent
// the user saw and are refused (agent_changed) once another one, or none, holds the card.
import type { QueueSnapshot } from '../../packages/protocol'
import type { Request, Requests, TargetState } from './requests'
import type { ManagedSession, SessionRegistry } from './session-registry'
import type { Inspection, Terminals } from './terminals'
import type { DeliveryBinding, DeliveryQueueSnapshot } from '../../packages/protocol/delivery'
import { performance } from 'node:perf_hooks'
import { sessionIdentity } from './identity'
import { settled, AGENT_SETTLE, SHELL_SETTLE } from './delivery/settle'
import { ScreenReplyObserver } from './delivery/screen-reply'
import { abortableResumeStep } from './resume/abortable'

// S.3: the label an OSC 7501 report gives, only for the invocation it arrived under. Never a delivery input (S.5).
const BLOCKED_KIND={permission:'user_permission',question:'user_choice',auth:'user_auth'} as const
export function declaredState(screen:Pick<Inspection,'reported'|'reportedInvocation'>, invocation:string|null):{state:TargetState,waiting?:string}|null {
  const reported=screen.reported
  if(!reported || (screen.reportedInvocation??null)!==invocation) return null
  if(reported.state==='idle'||reported.state==='done') return {state:'idle'}
  if(reported.state==='working') return {state:'working'}
  if(reported.state==='blocked') return {state:'waiting',...(reported.kind?{waiting:BLOCKED_KIND[reported.kind]}:{})}
  return null
}
// Read-only projection shared by CLI list/send/status; it never changes the delivery queue or terminal.
export function targetVisibility(registry: SessionRegistry, inspect: (id:string)=>Promise<Inspection>, now=()=>performance.now()) {
  return async (id: string, waiting?: string) => {
    const session=registry.get(id), identity=sessionIdentity(session)
    let state:TargetState=session.active?'working':'exited', choice=waiting
    if(session.active && registry.invocationEligible(session.id)) {
      try {
        const screen=await abortableResumeStep(AbortSignal.timeout(1000),()=>inspect(id))
        if(!screen.exited && screen.generation===session.generation && session.active) {
          const observer=new ScreenReplyObserver()
          observer.observe(identity.preset??'codex',{...screen,parsedAt:now(),lastTypedAt:null,styled:(screen.styled??[]).map(row=>({row:row.row,cells:row.runs}))})
          // S (D70): a report of the current invocation (a legacy card's own, null) gives the label; a menu seen on
          // screen still wins over it. error, no report or another invocation's report: the screen's hash, as before.
          const declared=declaredState(screen,session.shellId?session.id:null)
          if(observer.waiting) { choice=observer.waiting; state='waiting' }
          else if(declared) { choice=declared.waiting??(declared.state==='waiting'?waiting:undefined); state=declared.state }
          else { choice=observer.waiting??waiting; state=choice?'waiting':settled(screen,now(),identity.isAgent?AGENT_SETTLE:SHELL_SETTLE)?'idle':'working' }
        } else state='exited'
      } catch { /* A live terminal with an unavailable inspection is never declared idle. */ }
    }
    if (!session.active) state='exited'
    return { state, deliveryReason:session.deliveryReason??null, identity, ...(state==='waiting'&&choice?{waiting:choice}:{}) }
  }
}
export function cliVisibility(registry:SessionRegistry, requests:Requests, inspect:(id:string)=>Promise<Inspection>) {
  const visibility=targetVisibility(registry,inspect)
  return async (method:string,result:unknown):Promise<unknown> => {
    if(method==='list' && Array.isArray(result)) return Promise.all(result.map(async row=>{
      if(row.type!=='terminal')return row
      const card=registry.get(row.id), agent=registry.activeInvocation(card.id)??card
      const status=await visibility(agent.id)
      const queued=requests.pendingTarget(agent.id).some(request=>request.outcome==='pending'&&request.delivery_phase==='queued')
      const actors=registry.list(card.workspaceId).filter(session=>session.id===card.id||session.shellId===card.id).map(session=>session.id)
      // D73: what the card's program declares by OSC 7501, shown beside the state the screen gives; never decides.
      const reported=card.active?await abortableResumeStep(AbortSignal.timeout(1000),()=>inspect(card.id)).then(screen=>screen.reported??null,()=>null):null
      return {...row,...status,...(reported?{reported}:{}),inFlight:requests.inFlight(actors),...(queued&&status.deliveryReason?{deferred:`adiado: ${status.deliveryReason}`}:{})}
    }))
    if(['send','status','expire'].includes(method) && result && typeof result==='object' && 'target' in result) {
      const row=result as Request & {waiting?:string}
      const status=await visibility(row.target,row.outcome==='pending'?row.waiting:undefined)
      return {...row,...status,...(row.outcome==='pending' && row.delivery_phase==='queued' && status.deliveryReason?{deferred:`adiado: ${status.deliveryReason}`}:{})}
    }
    return result
  }
}

// Both projections require the child to have started. Raw presets have no SessionStart hook.
const queueAgentActive = (agent: ManagedSession) => agent.active && (!agent.shellId || agent.invocationState === 'running')

// v5 stable-card endpoint; the v4 snapshot below remains for the current renderer until A5(b) wiring.
export function deliveryQueueState(requests: Requests, workspaceId:string,nodeId:string,
  current?:{agent:ManagedSession;binding:DeliveryBinding}): DeliveryQueueSnapshot {
  const blockedBy:string[]=[],agent=current?.agent,recognized=agent?sessionIdentity(agent).isAgent:false
  return {workspaceId,nodeId,agent:current?{binding:current.binding,preset:current.agent.rawPreset ?? current.agent.provider,
    state:queueAgentActive(current.agent) ? 'active':'starting',version:current.agent.version}:null,
    paused:agent?.paused??false,requests:requests.delivery.list(workspaceId,nodeId).map(row=>requests.delivery.snapshot(row)),
    delivery:{enabled:!!agent && queueAgentActive(agent) && !agent.paused && recognized,reason:!agent?NO_AGENT:!queueAgentActive(agent)?'awaiting_invocation_start':agent.paused?'paused':!recognized?'detector_unavailable':null,blockedBy}}
}

export const NO_AGENT = 'Nenhum agente ativo neste terminal.'
export type AgentQueueDeps = {
  registry: SessionRegistry
  requests: Pick<Requests, 'list' | 'get'> & Partial<Pick<Requests, 'delivery'>>
  // Why delivery to this agent is off, if it is; pipe, provider and trust gates (index.ts).
  delivery(agent: ManagedSession): QueueSnapshot['delivery']
}
export function agentQueue({ registry, requests, delivery }: AgentQueueDeps) {
  // The layout owns the stable node id across replacement PTYs. Only unresolved blockers are added to v4 history.
  const blockers = (cardId:string) => {
    const card = registry.get(cardId)
    const records = requests.delivery
    const nodeId = records?.cardNode(card.workspaceId,cardId)
    return records && nodeId ? records.blockedBy(card.workspaceId,nodeId).map(id => requests.get(id)) : []
  }
  const view = (row:Request) => ({ id: row.id, origin: row.origin, target: row.target, deliveryState: row.delivery_state, outcome: row.outcome, reason: row.reason, createdAt: row.created_at, result: row.result, lateResult: row.late_result, candidate: row.candidate, operatorResolvedAt: row.operator_resolved_at ?? null })
  return {
    snapshot(cardId: string): QueueSnapshot {
      const agent = registry.agentForCard(cardId)
      const historical = blockers(cardId)
      if (!agent || agent.provider === 'pwsh' || agent.provider === 'engine') return { agent: null, paused: false, requests: historical.map(view), delivery: { enabled: false, reason: historical.length ? 'delivery_unknown' : registry.get(cardId).active ? NO_AGENT : 'Sessão encerrada.' } }
      const provider = agent.provider
      // Identity confirmed: started (an invocation) and its SessionStart; delivery has gates of its own.
      const confirmed = queueAgentActive(agent)
      let status = delivery(agent)
      if (status.enabled && !registry.invocationEligible(agent.id)) status = { ...status, enabled: false, reason: 'awaiting_invocation_start' }
      if (status.enabled && agent.paused) status = { ...status, enabled: false, reason: 'Entregas pausadas.' }
      const rows = new Map(requests.list(agent.id).filter(row => row.target === agent.id).map(row => [row.id,row]))
      for (const row of historical) rows.set(row.id,row)
      return {
        agent: { invocationId: agent.id, generation: agent.generation, provider, state: confirmed ? 'active' : 'starting', version: agent.version },
        paused: agent.paused,
        delivery: status,
        requests: [...rows.values()].map(view)
      }
    },
    agent: (cardId: string, expectedAgentId: string) => registry.requireAgent(cardId, expectedAgentId),
    // A request of the expected agent's Fila.
    row(cardId: string, expectedAgentId: string, requestId: string): Request {
      const agent = registry.requireAgent(cardId, expectedAgentId), row = requests.get(requestId)
      if (row.target !== agent.id && !blockers(cardId).some(blocker => blocker.id === row.id)) throw new Error('Pedido não pertence a esta fila')
      return row
    }
  }
}

// The screen of an agent for delivery and `stcore check`. A legacy agent card is its own PTY. An invocation is shown in
// its shell's PTY only while it is the shell's current one, with its own generation in place of the PTY's, so the
// adapters' generation guard sees an ended or replaced invocation, also across the await.
export function agentTerminal(registry: SessionRegistry, terminals: Pick<Terminals, 'inspect' | 'write'>): Pick<Terminals, 'inspect' | 'write'> {
  const current = (agent: ManagedSession) => agent.active && registry.activeInvocation(agent.shellId!) === agent
  const pty = (agentId: string) => {
    const agent = registry.get(agentId)
    if (agent.shellId && !current(agent)) throw new Error('agent_changed')
    return { agent, pty: agent.shellId ?? agentId }
  }
  return {
    async inspect(agentId: string, options?: { styled?: number[]; history?: number }): Promise<Inspection> {
      const { agent, pty: shellId } = pty(agentId)
      const screen = await terminals.inspect(shellId, options)
      if (!agent.shellId) return screen
      const live = current(agent) && screen.generation === registry.get(shellId).generation
      return { ...screen, sessionId: agent.id, generation: live ? agent.generation : -1, exited: screen.exited || !live }
    },
    write(agentId: string, data: string) { terminals.write(pty(agentId).pty, data) }
  }
}
