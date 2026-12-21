import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { NodeProps } from '@xyflow/react'
import { CardTitle } from '../card-title'
import { CardToolbar, useCardMenu } from '../menus/CardToolbar'
import type { MenuEntry } from '../menus/ContextMenu'
import { reportAgent } from '../agent-count'
import { engine } from '../engine/client'
import { ADAPTERS, DELEGATION_LABELS, FAILURES, OPTIONS, USER, agentCost, agentData, agentPhase, commandMatches, conversation, delegations, statusView, toolView, type Adapter, type AgentPhase, type Delegation, type DelegationState, type Entry, type Origin } from '../engine/model'
import type { AgentCommand, ApprovalDecision, Command, DeliveryMode, RequestRecord, UserAnswers } from '../engine/protocol'
import { CardHeader, Context, Ports, Shield, useDropTarget, useVisible, type CardBodyProps } from './context'
import { useOnScreen } from './on-screen'

const PHASES: Record<AgentPhase, [tone: string, label: string]> = { offline: ['error', 'sem motor'], starting: ['progress', 'preparando'], idle: ['ok', 'pronto'], working: ['progress', 'trabalhando'], waiting: ['warn', 'aguardando você'] }
const TONES: Record<DelegationState, string> = { queued: 'progress', working: 'progress', waiting: 'warn', completed: 'ok', failed: 'error', interrupted: 'error', cancelled: 'error' }
const DECISIONS: Record<ApprovalDecision['type'], string> = { accept: 'permitido', acceptForSession: 'permitido nesta sessão', decline: 'negado', cancel: 'negado, turno cancelado' }
const STATUS: Partial<Record<string, string>> = { queued: 'na fila', cancelled: 'cancelada' }
const oneLine = (value: unknown, max = 160) => { const text = (typeof value === 'string' ? value : JSON.stringify(value) ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max)}…` : text }
// What a tool call is about, for the person deciding on it: the command, the files and their changes, or its input.
function detail(input: unknown): string {
  const data = (input ?? {}) as { command?: unknown; changes?: { path?: string; diff?: string }[]; plan?: unknown }
  const text = typeof data.command === 'string' ? data.command
    : typeof data.plan === 'string' ? data.plan
    : Array.isArray(data.changes) ? data.changes.map(change => `${change.path ?? ''}\n${change.diff ?? ''}`).join('\n\n')
    : JSON.stringify(input, null, 2) ?? ''
  return text.length > 4000 ? `${text.slice(0, 4000)}\n…` : text
}

// The options of each CLI the card sets, in the CLI's own words. The first choice of each is the CLI's default, which
// asks before what needs permission; a mode that does not ask is only ever the person's own choice here.
const OPTION_LABELS: Record<string, string> = { effort: 'Esforço', permissionMode: 'Permissões', sandbox: 'Sandbox', approvalPolicy: 'Aprovações' }
const CHOICES: Record<Adapter, Record<string, [value: string, label: string][]>> = {
  claude: {
    effort: [['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh'], ['max', 'max']],
    permissionMode: [['acceptEdits', 'acceptEdits: edita sem perguntar'], ['plan', 'plan: só planeja'], ['auto', 'auto: um classificador decide'], ['bypassPermissions', 'bypassPermissions: nunca pergunta']]
  },
  codex: {
    effort: [['minimal', 'minimal'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh']],
    sandbox: [['read-only', 'read-only: só leitura'], ['workspace-write', 'workspace-write: escreve no projeto'], ['danger-full-access', 'danger-full-access: sem sandbox']],
    approvalPolicy: [['on-request', 'on-request: quando o agente pede'], ['untrusted', 'untrusted: para todo comando não confiável']]
  }
}

// An agent's question (its own tool, or an `ask` to the user): each one answered by its options or in the person's words.
function Question({ request, answer }: { request: Extract<RequestRecord, { kind: 'question' }>; answer(answers: UserAnswers | null): void }) {
  const [chosen, setChosen] = useState<Record<string, string[]>>({}), [typed, setTyped] = useState<Record<string, string>>({})
  const of = (id: string) => typed[id]?.trim() ? [typed[id].trim()] : chosen[id] ?? []
  const complete = request.questions.every(question => of(question.id).length)
  return <form className="agent-request nodrag nokey" onSubmit={event => { event.preventDefault(); if (complete) answer(Object.fromEntries(request.questions.map(question => [question.id, of(question.id)]))) }}>
    {request.questions.map(question => <fieldset key={question.id}>
      <legend>{question.header && <small>{question.header}</small>}{question.question}</legend>
      {question.options.map(option => {
        const on = !typed[question.id]?.trim() && (chosen[question.id] ?? []).includes(option.label)
        return <button type="button" key={option.label} aria-pressed={on} title={option.description} onClick={() => { setTyped(all => ({ ...all, [question.id]: '' })); setChosen(all => ({ ...all, [question.id]: question.multiSelect ? (on ? (all[question.id] ?? []).filter(label => label !== option.label) : [...(all[question.id] ?? []), option.label]) : [option.label] })) }}>{option.label}</button>
      })}
      <input aria-label="Outra resposta" placeholder={question.options.length ? 'Outra resposta' : 'Sua resposta'} value={typed[question.id] ?? ''} onChange={event => setTyped(all => ({ ...all, [question.id]: event.target.value }))}/>
    </fieldset>)}
    <div className="agent-request-actions"><button type="submit" disabled={!complete}>Responder</button><button type="button" onClick={() => answer(null)}>Não responder</button></div>
  </form>
}
// A tool the agent may not use by itself: the person allows it once or for the session, refuses it (with a reason the
// agent reads, where its CLI carries one), or refuses it and stops the turn.
function Approval({ request, decide }: { request: Extract<RequestRecord, { kind: 'approval' }>; decide(decision: ApprovalDecision): void }) {
  const [reason, setReason] = useState('')
  return <div className="agent-request nodrag nokey" role="group" aria-label={`Permissão para ${request.tool}`}>
    <p>Quer usar <strong>{request.tool}</strong></p>
    <pre className="nowheel">{detail(request.input)}</pre>
    <div className="agent-request-actions">
      <button onClick={() => decide({ type: 'accept' })}>Permitir</button>
      <button title="Não pergunta de novo pelo mesmo nesta conversa" onClick={() => decide({ type: 'acceptForSession' })}>Sempre nesta sessão</button>
      <button onClick={() => decide({ type: 'decline', ...(reason.trim() ? { message: reason.trim() } : {}) })}>Negar</button>
      <button title="Nega e interrompe o turno" onClick={() => decide({ type: 'cancel' })}>Cancelar turno</button>
    </div>
    <input aria-label="Motivo da recusa" placeholder="Motivo, se negar (opcional)" value={reason} onChange={event => setReason(event.target.value)}/>
  </div>
}
// A value only the person has (a token, a password): it goes to the engine, which hands the agent a file holding it and
// never keeps it in its state; the conversation only says it was given.
function Secret({ request, give, refuse }: { request: Extract<RequestRecord, { kind: 'secret' }>; give(value: string): void; refuse(): void }) {
  const [value, setValue] = useState('')
  return <form className="agent-request nodrag nokey" aria-label={`Segredo: ${request.label}`} onSubmit={event => { event.preventDefault(); if (value) { give(value); setValue('') } }}>
    <p>Pede um segredo: <strong>{request.label}</strong></p>
    {request.reason && <p>{request.reason}</p>}
    <input type="password" autoComplete="off" aria-label={request.label} placeholder="Valor (não fica na conversa)" value={value} onChange={event => setValue(event.target.value)}/>
    <div className="agent-request-actions"><button type="submit" disabled={!value}>Enviar</button><button type="button" onClick={refuse}>Recusar</button></div>
  </form>
}
// A message of the person still in the agent's queue: changed in place or taken out before the agent reads it.
function Queued({ text, edit, cancel }: { text: string; edit(text: string): void; cancel(): void }) {
  const [editing, setEditing] = useState<string | null>(null)
  if (editing === null) return <><p>{text}</p><span className="agent-row-actions"><button onClick={() => setEditing(text)}>Editar</button><button onClick={cancel}>Cancelar</button></span></>
  return <form className="agent-edit nokey" onSubmit={event => { event.preventDefault(); if (editing.trim()) edit(editing.trim()); setEditing(null) }}>
    <textarea aria-label="Mensagem na fila" rows={2} value={editing} autoFocus onChange={event => setEditing(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setEditing(null) } else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit() } }}/>
    <span className="agent-row-actions"><button type="submit">Salvar</button><button type="button" onClick={() => setEditing(null)}>Desfazer</button></span>
  </form>
}

// An agent card: one agent of the engine (staticRelay), driven through its CLI's own protocol instead of a terminal.
// The card shows the conversation and takes the person's messages, their answers to what the agent (or a child it
// created) asks and the interruption of its turn. The agents of the cards connected to this one are the ones its
// agent may contact. Which agent, of which CLI, with which model and role is the card's data (data.engineAgent is its
// name in the engine).
export function AgentBody({ id, data, dropTarget, ports, active = true }: CardBodyProps) {
  const context = useContext(Context)
  const view = useSyncExternalStore(engine.subscribe, engine.view)
  const config = agentData(data), name = config?.engineAgent ?? ''
  const entries = useMemo(() => conversation(view.state, name), [view.state, name])
  const work = useMemo(() => delegations(view.state, name), [view.state, name])
  const phase = agentPhase(view.state, name, view.phase === 'ready')
  const [draft, setDraft] = useState(''), [renaming, setRenaming] = useState(false), [settings, setSettings] = useState(false)
  // Whether the card is in front of the person (its project shown, inside the canvas's view, the window not hidden):
  // what its agent asks while it is not gives a system notification (engine/client).
  const card = useRef<HTMLElement>(null), onScreen = useOnScreen(card, useVisible(id))
  useEffect(() => { if (!name) return; engine.watch(name, onScreen); return () => engine.watch(name, false) }, [name, onScreen])
  // The topbar's and the sidebar's count of agents: a configured agent card is one, next to the Terminals with an agent.
  useEffect(() => { if (!name) return; reportAgent(context.workspace, id, true); return () => reportAgent(context.workspace, id, false) }, [context.workspace, id, name])
  // What the agent waits for is always brought into view: when it comes (wherever the person had scrolled to), and when
  // the card comes back on screen (a list that grew while its project was hidden could not follow its end).
  useEffect(() => {
    const element = list.current
    if (phase === 'waiting') following.current = true
    if (element && onScreen && following.current) element.scrollTop = element.scrollHeight
  }, [phase, onScreen])
  // The agent's own commands (its CLI's slash commands), offered while the field is one word that starts with a slash.
  // The engine runs a message that starts with one of them as that command; the card only helps to write it.
  const [pick, setPick] = useState(0), [closed, setClosed] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null), menuList = useRef<HTMLUListElement>(null)
  const matches = closed === draft ? null : commandMatches(view.state.commands.get(name), draft), picked = matches?.length ? Math.min(pick, matches.length - 1) : 0
  useEffect(() => { menuList.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [picked, matches?.length])
  const complete = (command: AgentCommand) => { setDraft(`/${command.name} `); setPick(0); field.current?.focus() }
  const record = view.state.agents.get(name)
  const status = statusView(record?.status, useMemo(() => agentCost(view.state, name), [view.state, name]))
  const hasStatus = !!(status.model || status.effort || status.permissionMode || status.context || status.limits.length || status.cost)
  // The list follows its end unless the person scrolled up to read.
  const list = useRef<HTMLDivElement>(null), following = useRef(true)
  useEffect(() => { const element = list.current; if (element && following.current) element.scrollTop = element.scrollHeight }, [entries])
  const run = (command: Command) => void engine.command(command).catch(error => context.error(`${String(data.title)}: ${error instanceof Error ? error.message : String(error)}`))
  const busy = phase === 'working' || (phase === 'waiting' && !!record?.busy)
  // Steer: a message sent while the agent works goes into the turn under way, where its CLI takes it (the agent's own
  // record says, corrected by its session); otherwise it waits in the queue.
  const steer = !!record?.capabilities?.steer
  const send = (mode?: DeliveryMode) => {
    const text = draft.trim()
    if (!text || !name || phase === 'offline' || phase === 'starting') return
    setDraft(''); following.current = true
    run({ type: 'message.send', to: name, text, ...(mode ? { mode } : {}) })
  }
  // Stopping the agent stops what it handed out too: its turn and the tasks it delegated (theirs in turn); with its own
  // turn over, the tasks still running are cancelled one by one.
  const running = work.filter(row => row.task.status === 'running')
  const stoppable = busy || running.some(row => row.from === name)
  const interrupt = () => {
    if (busy) run({ type: 'turn.interrupt', agent: name, tasks: true })
    else for (const row of running) if (row.from === name) run({ type: 'task.cancel', taskId: row.task.id })
  }
  const end = { label: 'Remover' as const, confirm: true, run: () => void context.remove(id) }
  const menu = useCardMenu({ id, title: String(data.title), end, onRename: () => setRenaming(true), onOptions: () => setSettings(true) })
  const entriesMenu: MenuEntry[] = [
    { label: 'Interromper turno', hint: 'Também para os subagentes e tarefas que ele delegou', disabled: !stoppable, onSelect: interrupt },
    { label: 'Nova conversa', hint: 'O agente esquece a conversa atual', disabled: busy || phase !== 'idle', onSelect: () => run({ type: 'session.reset', agent: name }) }
  ]
  const [tone, label] = view.phase === 'connecting' ? ['progress', 'conectando'] : PHASES[phase]
  const who = (from: string, origin: Origin = 'agent') => origin === 'user' || from === USER ? 'você' : origin === 'schedule' ? 'agendamento' : origin === 'engine' ? 'motor' : engine.title(from)
  const row = (entry: Entry, agent = name) => {
    switch (entry.kind) {
      case 'message': {
        const queued = entry.status === 'queued' && entry.origin === 'user' && agent === name
        return <div key={entry.key} className={`agent-row from${entry.origin === 'user' ? ' mine' : ''}${entry.status === 'cancelled' ? ' cancelled' : ''}`}>
          <small>{who(entry.from, entry.origin)}{entry.label && ` · ${entry.label}`}{entry.steered && ' · no meio do turno'}{STATUS[entry.status] && ` · ${STATUS[entry.status]}`}</small>
          {queued ? <Queued text={entry.text} edit={text => run({ type: 'message.edit', messageId: entry.messageId, text })} cancel={() => run({ type: 'message.cancel', messageId: entry.messageId })}/> : <p>{entry.text}</p>}
        </div>
      }
      case 'sent': return <div key={entry.key} className="agent-row sent">
        <small>→ {engine.title(entry.to)} · {entry.label}{entry.waiting && ' · esperando'}</small><p>{entry.text}</p>
        {entry.answer !== undefined && <details className="agent-answer"><summary>Resposta: {oneLine(entry.answer, 120)}</summary><p>{entry.answer}</p></details>}
        {entry.failed !== undefined && <small className="agent-failed">Sem resposta: {oneLine(entry.failed, 200)}</small>}
      </div>
      case 'said': return <div key={entry.key} className="agent-row said">{entry.toUser && <small>para você</small>}<p>{entry.text}</p></div>
      case 'plan': return <div key={entry.key} className="agent-row said plan"><small>Plano</small><p>{entry.text}</p></div>
      case 'reasoning': return <details key={entry.key} className="agent-row reasoning"><summary>Raciocínio · {oneLine(entry.text, 80)}</summary><p>{entry.text}</p></details>
      case 'notice': return <p key={entry.key} className={`agent-row notice ${entry.level}`}>{entry.text}</p>
      case 'tool': {
        const tool = toolView(entry.name, entry.input, entry.detail)
        return tool.body
          ? <details key={entry.key} className="agent-row tool"><summary title={oneLine(tool.text, 2000)}>⚙ {tool.label} <span>{oneLine(tool.text)}</span></summary><pre className="nowheel">{tool.body.length > 6000 ? `${tool.body.slice(0, 6000)}\n…` : tool.body}</pre></details>
          : <p key={entry.key} className="agent-row tool" title={oneLine(tool.text, 2000)}>⚙ {tool.label} <span>{oneLine(tool.text)}</span></p>
      }
      case 'tool-error': return <p key={entry.key} className="agent-row tool error">⚙ {oneLine(entry.text, 300)}</p>
      case 'problem': return <p key={entry.key} className="agent-row problem" role="status">{entry.turn?.failure ? entry.turn.failure.kind === 'interrupted' ? 'Turno interrompido.' : `${FAILURES[entry.turn.failure.kind] ?? 'erro'}: ${entry.text}` : entry.text}
        {entry.turn?.failure?.retryAt && ` Volta em ${new Date(entry.turn.failure.retryAt).toLocaleString('pt-BR')}.`}
        {entry.turn?.failure?.sessionReusable === false && agent === name && <button className="nodrag" disabled={busy} onClick={() => run({ type: 'session.reset', agent: name })}>Começar nova conversa</button>}</p>
      case 'request': {
        const request = entry.request, by = entry.by && <small className="agent-by">Subagente {entry.by}</small>
        if (request.status === 'pending') return <div key={entry.key} className="agent-row asked">{by}{request.kind === 'approval'
          ? <Approval request={request} decide={decision => run({ type: 'request.resolve', requestId: request.id, decision })}/>
          : request.kind === 'secret'
            ? <Secret request={request} give={value => run({ type: 'request.secret', requestId: request.id, value })} refuse={() => run({ type: 'request.answer', requestId: request.id, answers: null })}/>
            : <Question request={request} answer={answers => run({ type: 'request.answer', requestId: request.id, answers })}/>}</div>
        const outcome = request.status === 'expired' ? 'sem resposta'
          : request.kind === 'approval' ? DECISIONS[request.decision?.type ?? 'decline']
          : request.kind === 'secret' ? request.provided ? 'informado' : 'recusado'
          : request.answers ? Object.values(request.answers).flat().join(', ') : 'sem resposta'
        const subject = request.kind === 'approval' ? `${request.tool}: ` : request.kind === 'secret' ? `Segredo ${request.label}: ` : `${request.questions[0]?.question ?? 'Pergunta'} `
        return <p key={entry.key} className="agent-row tool">{entry.by && `${entry.by} · `}{subject}<span>{outcome}</span></p>
      }
    }
  }
  // The work handed out (subagents and tasks): open while some of it runs, until the person closes it.
  const [workOpen, setWorkOpen] = useState<boolean | null>(null), [expanded, setExpanded] = useState<number | null>(null)
  const open = workOpen ?? running.length > 0
  // A row of that work, expanded: the task, its result, and the conversation of who carries it out (what it asks the
  // person is already in this card's own list).
  const delegation = ({ task, agent, from, state }: Delegation) => {
    const shown = expanded === task.id
    return <li key={task.id} className={shown ? 'open' : undefined}>
      <button className="agent-task" aria-expanded={shown} onClick={() => setExpanded(shown ? null : task.id)}>
        <i className={`state-dot tone-${TONES[state]}`} aria-hidden/><b>{engine.title(agent)}</b><small>{DELEGATION_LABELS[state]}{from !== name && ` · de ${from}`}</small>
        <span>{oneLine(task.result ?? task.text, 100)}</span></button>
      {shown && <div className="agent-task-detail">
        <p><small>Tarefa</small>{task.text}</p>
        {task.result && <p><small>{task.status === 'completed' ? 'Resultado' : 'Motivo'}</small>{task.result}</p>}
        {task.status === 'running' && <button onClick={() => run({ type: 'task.cancel', taskId: task.id })}>Cancelar tarefa</button>}
        <div className="agent-list nowheel">{conversation(view.state, agent, 60).filter(entry => entry.kind !== 'request').map(entry => row(entry, agent))}</div>
      </div>}
    </li>
  }
  const setData = (patch: Record<string, unknown>) => context.setData?.(id, patch)
  const onKey = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (matches?.length) {
      const chosen = matches[picked]
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); return setPick((picked + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length) }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); return setClosed(draft) }
      // Enter on a command already written whole, which takes nothing after it, runs it.
      if (event.key === 'Tab' || event.key === 'Enter' && !event.shiftKey && (draft !== `/${chosen.name}` || !!chosen.argumentHint)) { event.preventDefault(); return complete(chosen) }
    }
    // Enter queues while the agent works; Ctrl+Enter goes into the turn under way where the agent takes it.
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(busy && steer && (event.ctrlKey || event.metaKey) ? 'steer' : undefined) }
  }
  return <article ref={card} className={`card agent${dropTarget ? ' drop-target' : ''}${phase === 'waiting' ? ' needs-you' : ''}`} onContextMenu={event => menu.show(event, entriesMenu)}>
    {menu.element}
    <CardToolbar id={id} title={String(data.title)} active={active} end={end} onRename={() => setRenaming(true)} onOptions={() => setSettings(value => !value)}
      actions={stoppable ? [{ label: 'Interromper', title: 'Interrompe o turno do agente e o que ele delegou', run: interrupt }] : []}/>
    <CardHeader id={id} title={String(data.title)}><span className="card-icon" aria-hidden>✦</span><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/>
      <small className="card-state"><i className={`state-dot tone-${tone}`} aria-hidden/>{label}{config && ` · ${config.adapter}${config.model ? ` ${config.model}` : ''}`}</small></CardHeader>
    {view.phase === 'failed' && <p className="card-hint" role="status">{view.error}<button className="nodrag" onClick={() => engine.retry()}>Tentar de novo</button></p>}
    {!config && <p className="card-hint" role="status">Este card não tem um agente configurado. Remova-o e crie outro.</p>}
    {settings && config && <form className="agent-settings nodrag nokey" onSubmit={event => { event.preventDefault(); setSettings(false) }}>
      <label>CLI<select value={config.adapter} disabled={busy} onChange={event => setData({ adapter: event.target.value })}>{ADAPTERS.map(adapter => <option key={adapter}>{adapter}</option>)}</select></label>
      <label>Modelo<input placeholder="padrão do CLI" defaultValue={config.model ?? ''} onBlur={event => setData({ model: event.target.value.trim() })}/></label>
      {OPTIONS[config.adapter].map(key => { const value = config.options?.[key] ?? '', choices = CHOICES[config.adapter][key] ?? []
        return <label key={`${config.adapter}:${key}`}>{OPTION_LABELS[key] ?? key}<select value={value} onChange={event => setData({ [key]: event.target.value })}>
          <option value="">padrão do CLI</option>{choices.map(([choice, label]) => <option key={choice} value={choice}>{label}</option>)}{value && !choices.some(([choice]) => choice === value) && <option>{value}</option>}</select></label> })}
      <label className="wide">Papel<textarea rows={2} placeholder="O que este agente faz (os agentes conectados também leem)" defaultValue={config.role ?? ''} onBlur={event => setData({ role: event.target.value.trim() })}/></label>
      <p>Nome no motor: <code>{name}</code>. Mudar o CLI começa uma conversa nova. Mudar modelo, papel ou opções mantém a conversa e vale a partir do próximo turno{busy ? ' (este agente está num turno: a mudança entra quando ele terminar)' : ''}. Sem escolha aqui, o agente pergunta antes do que precisa de permissão.</p>
      <button type="submit">Fechar</button>
    </form>}
    {ports}<div className="card-body nodrag">
      {work.length > 0 && <section className="agent-work nowheel">
        <button className="agent-work-head" aria-expanded={open} onClick={() => setWorkOpen(!open)}>Subagentes e tarefas · {running.length ? `${running.length} em andamento` : `${work.length} ${work.length === 1 ? 'terminada' : 'terminadas'}`}</button>
        {open && <ul>{work.map(delegation)}</ul>}
      </section>}
      <div className="agent-list nowheel" ref={list} onScroll={event => { const element = event.currentTarget; following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40 }}>
        {entries.length ? entries.map(entry => row(entry)) : <p className="agent-empty">Escreva abaixo para falar com este agente. Conecte este card a outros cards para que o agente fale com eles.</p>}
      </div>
      <form className="agent-input nokey" onSubmit={event => { event.preventDefault(); send() }}>
        {!!matches?.length && <ul className="agent-commands nowheel" ref={menuList} role="listbox" aria-label="Comandos do agente">
          {matches.map((command, index) => <li key={command.name} role="option" aria-selected={index === picked} title={command.description} onMouseDown={event => { event.preventDefault(); complete(command) }}>
            <b>/{command.name}</b>{command.argumentHint && <i>{command.argumentHint}</i>}{command.description && <span>{command.description}</span>}</li>)}
        </ul>}
        {/* The engine learns an agent's commands when its process first opens: with its first turn. */}
        {closed !== draft && /^\/\S*$/.test(draft) && !view.state.commands.get(name)?.length && <p className="agent-commands" role="status">Os comandos deste agente aparecem depois do primeiro turno dele.</p>}
        <textarea ref={field} aria-label={`Mensagem para ${String(data.title)}`} rows={2} value={draft} onChange={event => { setDraft(event.target.value); setPick(0); setClosed(null) }} onKeyDown={onKey}
          placeholder={busy ? steer ? 'Mensagem (Enter põe na fila, Ctrl+Enter entra no turno agora)' : 'Mensagem (entra na fila até o turno acabar)' : 'Mensagem (Enter envia, Shift+Enter quebra a linha)'}
          aria-autocomplete="list" aria-expanded={!!matches?.length}/>
        <span className="agent-input-actions">
          {busy && draft.trim() && <button type="submit" title="Espera o turno atual acabar">Fila</button>}
          {busy && draft.trim() && steer && <button type="button" title="Entra no turno em andamento (Ctrl+Enter)" onClick={() => send('steer')}>Agora</button>}
          {!busy && <button type="submit" disabled={!draft.trim() || (phase !== 'idle' && phase !== 'waiting')}>Enviar</button>}
          {stoppable && <button type="button" onClick={interrupt}>Interromper</button>}
        </span>
      </form>
      <Shield active={active}/></div>
    {hasStatus && <footer className="card-foot agent-status">
      {status.model && <span title="Modelo em uso">{status.model}</span>}
      {status.effort && <span title="Esforço de raciocínio">{status.effort}</span>}
      {status.permissionMode && <span title="Modo de permissão">{status.permissionMode}</span>}
      {status.context && <span className="agent-context" title="Contexto ocupado pela conversa">{status.context.percent !== undefined && <i className={`agent-bar${status.context.percent >= 80 ? ' high' : ''}`} aria-hidden><b style={{ width: `${status.context.percent}%` }}/></i>}{status.context.text}</span>}
      {status.limits.length > 0 && <span>{status.limits.map((limit, index) => <span key={limit.text} title={limit.title}>{index > 0 && ' · '}{limit.text}</span>)}</span>}
      {status.cost && <span title="Custo da conversa atual">{status.cost}</span>}
    </footer>}
  </article>
}
export function AgentNode({ id, data, selected }: NodeProps) {
  return <AgentBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected}/>
}
