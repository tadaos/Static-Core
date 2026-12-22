import { useContext, useEffect, useState } from 'react'
import type { NodeProps } from '@xyflow/react'
import type { RoleInfo } from '../../../packages/protocol'
import { api } from '../api'
import { AgentStatus, agentLabel, cardStatus, deliveryNotice, unconfirmed } from '../queue'
import { Notices, type Notice } from './Notices'
import { CardTitle } from '../card-title'
import { AgentChips, prefillAgent, type Agent } from '../agent-chips'
import { autoResumeStatus } from '../auto-resume'
import { CardToolbar, useCardMenu } from '../menus/CardToolbar'
import type { MenuEntry } from '../menus/ContextMenu'
import { CaptureDialog } from '../menus/CaptureDialog'
import { CardHeader, Context, Ports, Shield, useDropTarget, useVisible, type CardBodyProps } from './context'
import { QueueContainer, useCardQueue } from './use-card-queue'
import { WorktreeBadge } from '../worktrees'
import { useTerminalView } from './use-terminal-view'
import { ActivityContext } from '../canvas/CapabilityEdge'
import { reportAgent, reportRequests } from '../agent-count'
import { queueWaitAt } from '../inbox/model'
import { reportQueueWait } from '../inbox/store'

export function TerminalBody({ id, data, dropTarget, ports, active = true }: CardBodyProps) {
  const [showQueue, setShowQueue] = useState(false)
  const context = useContext(Context)
  const [working, setWorking] = useState(false)
  const sessionId = String(data.sessionId)
  // A hidden workspace's canvas keeps its selection (A4), and a card off the grid stays mounted (B1): it takes no keys
  // there (an IME or paste still pending when the user switched never reaches the PTY); focus reports still pass.
  const visible = useVisible(id)
  const { container, xterm, state, ended, reported, onEnter, onMenu, clipboard } = useTerminalView(sessionId, context.error, active && visible)
  const role = data.role as RoleInfo | undefined
  // Cards from before titles were editable carry the program only in the title.
  const program = String(data.program ?? data.title)
  const act = async (action: () => Promise<void>) => { setWorking(true); try { await action() } finally { setWorking(false) } }
  const [renaming, setRenaming] = useState(false)
  // The agent holding the card (an invocation typed in its shell, or a legacy agent card): badge, Fila and delivery
  // badge follow it; without one, a shell shows the chips. No agent is a shell's normal state, not an error.
  const queue = useCardQueue(context.workspace, id, sessionId, visible)
  // An Enter typed in the card reads its agent soon (useCardQueue).
  onEnter.current = queue.nudge
  const agent = queue.snapshot?.agent ?? null
  // The topbar counts the cards an agent holds.
  const holding = Boolean(agent) && !ended
  useEffect(() => { reportAgent(context.workspace, sessionId, holding); return () => reportAgent(context.workspace, sessionId, false) }, [context.workspace, sessionId, holding])
  // And whether a request to its agent waits or a reply came (the sidebar's attention dot, §8).
  const requestKey = (queue.snapshot?.requests ?? []).map(request => `${request.id}:${request.outcome}`).join()
  useEffect(() => { reportRequests(context.workspace, sessionId, queue.snapshot?.requests ?? []) }, [context.workspace, sessionId, requestKey])
  useEffect(() => () => reportRequests(context.workspace, sessionId, null), [context.workspace, sessionId])
  // Its pending requests light the connection they travel on (CapabilityEdge).
  const { report } = useContext(ActivityContext)
  const pairs = (queue.snapshot?.requests ?? []).filter(request => request.outcome === 'pending').map(request => `${request.origin}>${request.target}`).join()
  const agentId = agent?.binding.agentId ?? null
  useEffect(() => { report(sessionId, agentId, pairs ? pairs.split(',') : []); return () => report(sessionId, null, []) }, [report, sessionId, agentId, pairs])
  // The Fila also shows with no agent while the card has an unconfirmed request to resolve (6.2 §5).
  const blocked = unconfirmed(queue.snapshot?.requests ?? []) > 0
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
  // The boot's auto-resume of this card (§6.5): while it runs (Parar cancels it, the process stays), "aguardando você"
  // and a resume left out; only for the card's session that the boot opened, not after Fechar or a later Reabrir.
  const resumed = context.autoResume(id)
  const resumeStatus = resumed && (resumed.cardId === null || (resumed.cardId === sessionId && !ended)) ? autoResumeStatus(resumed) : null
  // Dev only: a real delivery fixture from the agent's screen as it is now (the binding the user sees).
  const [capturing, setCapturing] = useState<false | 'ready' | 'diagnostic'>(false)
  const dev = context.capture && agent && !ended ? [{ label: 'Capturar fixture de entrega', onSelect: () => setCapturing('ready') }, { label: 'Captura diagnóstica (mesmo não pronto)', onSelect: () => setCapturing('diagnostic') }] : []
  const actions = ended
    ? <><button className="nodrag" disabled={working} title="Abre o terminal de novo e roda o seu comando de inicialização" onClick={() => void act(() => context.reopen(id, false))}>Reabrir</button>
      {resumable && <button className="nodrag" disabled={working || resumable === 'no_startup'} title={resumable === 'no_startup' ? 'Defina o comando de inicialização em Opções' : 'Abre o terminal de novo e roda o comando de inicialização retomando a conversa anterior'} onClick={() => void act(() => context.reopen(id, true))}>Continuar conversa</button>}</>
    : <>{!agent && program === 'pwsh' && <AgentChips onPick={pick}/>}
      {agent && <small className="agent-badge" title={`Agente ativo neste terminal\nInvocação ${agent.binding.agentId}`}>{agentLabel(agent)}</small>}
      {agent && <AgentStatus status={cardStatus(agent, queue.snapshot!.delivery, queue.snapshot!.requests)}/>}</>
  // D33: what the card has to say once it settled goes to its Avisos button; a running auto-resume keeps its strip (it
  // has Parar and ends by itself).
  const delivery = agent && !ended ? deliveryNotice(queue.snapshot!.requests, queue.snapshot!.delivery) : null
  const waitAt = queueWaitAt(queue.snapshot?.requests ?? [])
  useEffect(() => { reportQueueWait(id, delivery, waitAt); return () => reportQueueWait(id, null) }, [id, delivery, waitAt])
  const notices: Notice[] = [
    ...(resumeStatus && !resumeStatus.running ? [{ key: 'resume', text: resumeStatus.text, tone: resumeStatus.alert ? 'warn' as const : 'info' as const }] : []),
    ...(delivery ? [{ key: 'delivery', text: delivery, tone: 'warn' as const, action: { label: 'Abrir Fila', run: () => setShowQueue(true) } }] : [])
  ]
  const fila = (agent || blocked) && <button className="nodrag" aria-expanded={showQueue} onClick={() => setShowQueue(open => !open)}>Fila</button>
  // A running terminal closes (its session ends, the card stays); an ended one is removed with its connections.
  // The header's dot (prototype §4): the agent's status while one holds the card, else the process (exit 0 is neutral).
  const exit = /\((-?\d+)\)/.exec(state)?.[1]
  const stateTone = ended ? (exit && exit !== '0' ? 'error' : 'muted') : agent ? cardStatus(agent, queue.snapshot!.delivery, queue.snapshot!.requests).tone : state === 'Ativo' ? 'ok' : 'neutral'
  // The footer: the card's own cwd (else its last agent's, else the workspace's folder) and the agent or preset.
  const saved = data.agent as { cwd?: string } | undefined
  const cwd = typeof data.cwd === 'string' && data.cwd ? data.cwd : saved?.cwd
  const preset = typeof data.preset === 'string' ? data.preset : program
  const end = ended
    ? { label: 'Remover' as const, run: () => void act(() => context.remove(id)) }
    : { label: 'Fechar' as const, run: () => void api.stop(sessionId).catch(error => context.error(String(error))) }
  const own = ended ? [] : [{ label: 'Limpar', title: 'Limpa a tela deste terminal (o histórico do shell fica)', run: () => { xterm.current?.clear(); xterm.current?.focus() } }]
  // The right-click menu: the clipboard first (Copiar with the selection the right press found), as in the Maestri.
  const menu = useCardMenu({ id, title: String(data.title), end, onRename: () => setRenaming(true), actions: own })
  const reclaim = () => requestAnimationFrame(() => xterm.current?.focus())
  const clipboardEntries = (selection: string | null): MenuEntry[] => ended ? [
    { label: 'Reabrir', disabled: working, onSelect: () => void act(() => context.reopen(id, false)) },
    ...(resumable ? [{ label: 'Continuar conversa', disabled: working || resumable === 'no_startup', onSelect: () => void act(() => context.reopen(id, true)) }] : [])
  ] : [
    { label: 'Copiar', disabled: !selection, onSelect: () => { clipboard.current?.copy(selection!); reclaim() } },
    { label: 'Colar', onSelect: () => { clipboard.current?.paste(); reclaim() } },
    { label: 'Selecionar tudo', onSelect: () => { xterm.current?.selectAll(); reclaim() } },
    ...(agent || blocked ? ['separator' as const, { label: showQueue ? 'Ocultar Fila' : 'Fila', onSelect: () => setShowQueue(open => !open) }] : [])
  ]
  onMenu.current = (event, selection) => menu.show(event, clipboardEntries(selection))
  return <article className={`card terminal${dropTarget ? ' drop-target' : ''}`} onContextMenu={event => menu.show(event, clipboardEntries(null))}>
    {menu.element}
    <CardToolbar id={id} title={String(data.title)} active={active} end={end} onRename={() => setRenaming(true)} dev={dev} actions={own}/>
    {capturing && agent && <CaptureDialog binding={agent.binding} diagnostic={capturing === 'diagnostic'} onClose={() => setCapturing(false)}/>}
    <CardHeader id={id} title={String(data.title)}><span className="card-icon" aria-hidden>{preset === 'shell' ? '$_' : '>_'}</span><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/>
      <WorktreeBadge workspace={context.workspace} cwd={data.cwd}/>{role && <small title={`${role.path}\nSHA256 ${role.hash}\nRole congelada no início desta sessão`}>{role.name} · {role.hash.slice(0, 8)}</small>}
      <small className="card-state"><i className={`state-dot tone-${stateTone}`} aria-hidden/>{state}</small>{reported && !ended && <small className="card-reported" title={`O programa declara (OSC 7501): ${reported.state}${reported.kind ? ' / ' + reported.kind : ''}${reported.message ? ' — ' + reported.message : ''}`}>{reported.state}{reported.kind ? `:${reported.kind}` : ''}</small>}{actions}{(queue.snapshot?.inFlight??0)>0 && <small className="agent-badge">{queue.snapshot!.inFlight} em voo</small>}<Notices notices={notices}/>{fila}</CardHeader>
    {hint && !ended && !agent && <p className="card-hint" role="status">{hint}</p>}
    {resumeStatus?.running && <p className="card-hint auto-resume" role="status">{resumeStatus.text}<button className="nodrag" onClick={() => void context.cancelAutoResume(id)}>Parar</button></p>}
    {ports}<div className="card-body"><div className="terminal-body nodrag nowheel" ref={container}/><Shield active={active}/></div>
    {showQueue && (agent || blocked) && <QueueContainer key={agent?.binding.agentId ?? 'no-agent'} cardId={sessionId} snapshot={queue.snapshot!} error={queue.error} refresh={queue.refresh}/>}
    <footer className="card-foot" title={cwd ?? 'Pasta do workspace'}><span>⌂ {cwd ?? 'pasta do workspace'}</span><span>{agent ? agentLabel(agent) : preset}</span></footer>
  </article>
}
export function TerminalNode({ id, data, selected }: NodeProps) {
  return <TerminalBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected}/>
}
