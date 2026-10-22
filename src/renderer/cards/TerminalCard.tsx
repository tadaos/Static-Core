import { useContext, useEffect, useState } from 'react'
import type { NodeProps } from '@xyflow/react'
import type { RoleInfo } from '../../../packages/protocol'
import { api } from '../api'
import { AGENT_CHANGED, DeliveryBadge, agentChanged, agentLabel } from '../queue'
import { CardTitle } from '../card-title'
import { AgentChips, prefillAgent, type Agent } from '../agent-chips'
import { CardToolbar } from '../menus/CardToolbar'
import { Context, Ports, Shield, useDropTarget, type CardBodyProps } from './context'
import { QueueContainer, useCardQueue } from './use-card-queue'
import { useTerminalView } from './use-terminal-view'

export function TerminalBody({ id, data, dropTarget, ports, active = true }: CardBodyProps) {
  const [showQueue, setShowQueue] = useState(false)
  const context = useContext(Context)
  const [working, setWorking] = useState(false)
  const sessionId = String(data.sessionId)
  const { container, xterm, state, ended, onEnter } = useTerminalView(sessionId, context.error, active)
  const role = data.role as RoleInfo | undefined
  // Cards from before titles were editable carry the program only in the title.
  const program = String(data.program ?? data.title)
  const act = async (action: () => Promise<void>) => { setWorking(true); try { await action() } finally { setWorking(false) } }
  const [renaming, setRenaming] = useState(false)
  // The agent holding the card (an invocation typed in its shell, or a legacy agent card): badge, Fila and delivery
  // badge follow it; without one, a shell shows the chips. No agent is a shell's normal state, not an error.
  const queue = useCardQueue(sessionId, !ended)
  // An Enter typed in the card reads its agent soon (useCardQueue).
  onEnter.current = queue.nudge
  const agent = queue.snapshot?.agent ?? null
  // "Continuar conversa" needs a conversation main saved for the card (data.agent of a Terminal, data.providerId of a
  // legacy agent card); it is main's data, read from the saved layout once the card ended. A Shell card (no startup
  // command) has nothing to resume with: the button stays, disabled, saying why (§6.1 §6).
  const [resumable, setResumable] = useState<'yes' | 'no_startup' | false>(false)
  useEffect(() => {
    setResumable(false)
    if (!ended) return
    let cancelled = false
    void api.workspaces().then(rows => {
      const saved = rows.find(w => w.id === context.workspace)?.layout.nodes.find(node => node.id === id)?.data
      const conversation = program === 'pwsh' ? Boolean(saved?.agent) : typeof saved?.providerId === 'string'
      const startup = program !== 'pwsh' || (saved?.preset !== 'shell' && Boolean(saved?.startup))
      if (!cancelled) setResumable(conversation && (startup ? 'yes' : 'no_startup'))
    }).catch(() => {})
    return () => { cancelled = true }
  }, [ended, id, context.workspace, program])
  // The xterm takes the focus first: the user's next keys follow the pre-typed text, and a key before it lands cancels it.
  const [hint, setHint] = useState('')
  const pick = (choice: Agent) => { setHint(''); xterm.current?.focus(); void prefillAgent(api, sessionId, choice).then(message => setHint(message ?? ''), error => context.error(String(error))) }
  const trust = async (trusted: boolean) => { await api.trustClaude(sessionId, agent!.invocationId, trusted).catch(error => context.error(agentChanged(error) ? AGENT_CHANGED : String(error))); await queue.refresh() }
  const actions = ended
    ? <><button className="nodrag" disabled={working} title="Abre o terminal de novo e roda o seu comando de inicialização" onClick={() => void act(() => context.reopen(id, false))}>Reabrir</button>
      {resumable && <button className="nodrag" disabled={working || resumable === 'no_startup'} title={resumable === 'no_startup' ? 'Defina o comando de inicialização em Opções' : 'Abre o terminal de novo e roda o comando de inicialização retomando a conversa anterior'} onClick={() => void act(() => context.reopen(id, true))}>Continuar conversa</button>}</>
    : <>{!agent && program === 'pwsh' && <AgentChips onPick={pick}/>}
      {agent && <small className="agent-badge" title={`Agente ativo neste terminal\nInvocação ${agent.invocationId}`}>{agentLabel(agent)}</small>}
      {agent && <button className="nodrag" aria-expanded={showQueue} onClick={() => setShowQueue(open => !open)}>Fila</button>}</>
  // A running terminal closes (its session ends, the card stays); an ended one is removed with its connections.
  const end = ended
    ? { label: 'Remover' as const, run: () => void act(() => context.remove(id)) }
    : { label: 'Fechar' as const, run: () => void api.stop(sessionId).catch(error => context.error(String(error))) }
  return <article className={`card terminal${dropTarget ? ' drop-target' : ''}`}>
    <CardToolbar id={id} title={String(data.title)} active={active} end={end} onRename={() => setRenaming(true)}/>
    <header><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/>
      {role && <small title={`${role.path}\nSHA256 ${role.hash}\nRole congelada no início desta sessão`}>{role.name} · {role.hash.slice(0, 8)}</small>}
      <small>{state}</small>{actions}</header>
    {hint && !ended && !agent && <p className="card-hint" role="status">{hint}</p>}
    {agent && !ended && <DeliveryBadge delivery={queue.snapshot!.delivery} onTrust={trust}/>}
    {ports}<div className="card-body"><div className="terminal-body nodrag nowheel" ref={container}/><Shield active={active}/></div>
    {showQueue && !ended && agent && <QueueContainer key={agent.invocationId} cardId={sessionId} agent={agent} snapshot={queue.snapshot!} error={queue.error} refresh={queue.refresh}/>}
  </article>
}
export function TerminalNode({ id, data, selected }: NodeProps) {
  return <TerminalBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected}/>
}
