import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { useStore, useStoreApi, type NodeProps } from '@xyflow/react'
import { CardTitle } from '../card-title'
import { useCardMenu } from '../menus/CardToolbar'
import { useContextMenu, type MenuEntry } from '../menus/ContextMenu'
import { ago } from '../inbox/model'
import { reportAgent } from '../agent-count'
import { engine } from '../engine/client'
import { cardReader, conversations, useCurrentConversation } from '../engine/conversations'
import { NO_ANSWER, carryDraft, endLostEdits, giveBack, keys, settingsPatch, typed, useTyped, type Answering, type Editing } from '../engine/typed'
import { PAGE, ADAPTERS, DELEGATION_LABELS, LINEAGE_KINDS, LINEAGE_LABELS, USER, activity, agentCost, agentPhase, approvalTitle, approvalView, asideOf, childLabel, commandMatches, conversation, conversationPage, conversationRows, delegations, doingLine, duration, explainQuestion, failureText, lineage, lineageCount, lineageSpent, messageLabel, messageOrigin, messageText, moveBefore, nativeSubagents, queue, rows, statusView, subagentConversation, toolView, unapplied, unappliedPermission, type ActivityState, type Adapter, type AgentPhase,type ConversationRow, type Delegation, type DelegationState, type Entry, type NativeSubagent, type EngineState, type Lineage, type LineageState, type Origin, type Row } from '../engine/model'
import type { AgentCommand, AgentRecord, ApprovalDecision, Command, DeliveryMode, MessageRecord, RequestRecord, UserAnswers } from '../engine/protocol'
import { CardHeader, Context, Ports, Shield, useDropTarget, useVisible, type CardBodyProps } from './context'
import type { Conversation, ConversationPatch } from '../../../packages/protocol/conversations'
import { WorktreeBadge } from '../worktrees'
import { teaches } from '../engine/agent-start'
import { stillRunning, terminalsInUse } from '../engine/terminal-text'
import { AgentChoices, AgentRole } from './AgentChoices'
import { useOnScreen } from './on-screen'
import { renderNoteMarkdown } from './note-markdown'
import { api } from '../api'

const STATES: Record<ActivityState, [tone: string, label: string]> = { unknown: ['muted', 'Sem conexão'], starting: ['progress', 'Preparando'], ready: ['ok', 'Pronto'], working: ['progress', 'Trabalhando'], waiting: ['warn', 'Esperando você'], done: ['ok', 'Terminou'], failed: ['error', 'Falhou'], interrupted: ['error', 'Interrompido'] }
const TONES: Record<DelegationState, string> = { queued: 'progress', working: 'progress', waiting: 'warn', completed: 'ok', failed: 'error', interrupted: 'error', cancelled: 'error' }
const LINEAGE_TONES: Record<LineageState, string> = { ...TONES, removed: 'muted' }
const DECISIONS: Record<ApprovalDecision['type'], string> = { accept: 'permitido', acceptForSession: 'permitido nesta sessão', decline: 'negado', cancel: 'negado, agente parado' }
const oneLine = (value: unknown, max = 160) => { const text = (typeof value === 'string' ? value : JSON.stringify(value) ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max)}…` : text }
const cut = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} caracteres a mais)` : text
// Text of a tool as it is; a diff with its added and removed lines told apart.
const Code = memo(function Code({ text, diff, max = 6000 }: { text: string; diff?: boolean; max?: number }) {
  const shown = cut(text, max)
  return <pre className="agent-code nowheel">{diff && shown.length < 60000 ? shown.split('\n').map((line, index) => <span key={index} className={line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : undefined}>{line}{'\n'}</span>) : shown}</pre>
})

// What an agent wrote, as Markdown: the notes' own renderer (no HTML, no image loaded, a link opens by Ctrl+click through
// the main process). Only a text that changed is read again: the rows are made anew at every change of the agent.
const Markdown = memo(function Markdown({ text }: { text: string }) {
  const { error } = useContext(Context), report = useRef(error)
  report.current = error
  const drawn = useMemo(() => renderNoteMarkdown(text, undefined, url => {
    const fail = (why: string) => report.current(`Link não aberto: ${why}`)
    api.openNoteLink(url).then(result => { if (!result.ok) fail(result.reason) }, problem => fail(String(problem)))
  }, undefined, code => <CodeBlock text={code}/>), [text])
  return <div className="note-md agent-md">{drawn}</div>
})
function CodeBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(timer) }, [copied])
  return <div className="agent-code-block"><pre><code>{text}</code></pre><button type="button" className="nodrag" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => {})}>{copied ? 'Copiado' : 'Copiar'}</button></div>
}
// Keeps what the agent said in a note beside the card.
function SaveNote({ save }: { save(): Promise<boolean> }) {
  const [state, setState] = useState<'saving' | 'saved' | null>(null)
  return <button type="button" className="agent-save-note nodrag" disabled={state !== null} title="Cria uma nota com esta resposta ao lado do card" onClick={() => { setState('saving'); void save().then(done => setState(done ? 'saved' : null)) }}>{state === 'saved' ? 'Salva em nota' : 'Salvar em nota'}</button>
}

// Tool calls in one line, what they gave only on a closer look (drawn only then); a call that failed is always open.
// waiting: the agent stopped for the person, so what has no result yet is not running.
const Tools = memo(function Tools({ row: { calls, failed }, waiting }: { row: Extract<Row, { kind: 'tools' }>; waiting: boolean }) {
  const [open, setOpen] = useState(false), { view } = calls[0]
  const verb = !calls.some(call => call.running) ? view.verb : waiting ? 'Aguardando você:' : view.doing
  const line = <>{verb}{calls.map((call, index) => <span key={call.key}>{call.view.text && <>{index > 0 && ','} <code title={oneLine(call.view.text, 2000)}>{oneLine(call.view.text)}</code></>}{call.view.where && ` ${call.view.where}`}</span>)}{failed && <b> · falhou</b>}</>
  const inside = () => calls.map(call => <div key={call.key}>
    {calls.length > 1 && <small>{oneLine(call.view.text)}{call.view.where && ` ${call.view.where}`}</small>}{call.view.body && <Code text={call.view.body} diff={call.view.diff}/>}{call.result?.text.trim() && <Code text={call.result.text}/>}</div>)
  if (failed) return <div className="agent-row tool error"><p>{line}</p>{inside()}</div>
  if (!calls.some(call => call.view.body || call.result?.text.trim())) return <p className="agent-row tool">{line}</p>
  return <details className="agent-row tool" onToggle={event => setOpen(event.currentTarget.open)}><summary>{line}</summary>{open && inside()}</details>
}, (a, b) => a.waiting === b.waiting && a.row.failed === b.row.failed && a.row.calls.length === b.row.calls.length && a.row.calls.every((call, index) => {
  // The rows are made again at every change of the agent; a call never changes but for its end.
  const other = b.row.calls[index]
  return call.key === other.key && call.running === other.running && call.result?.text === other.result?.text && call.view.text === other.view.text
}))

// The time since then, counting while it is on screen.
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  return <time>{duration(now - since)}</time>
}

// An agent's question (its own tool, or an `ask` to the user): each one answered by its options or in the person's words.
// draft: where what is not answered yet is kept (engine/typed).
function Question({ request, draft, answer }: { request: Extract<RequestRecord, { kind: 'question' }>; draft: string; answer(answers: UserAnswers | null): void }) {
  const [{ chosen, written }, setAnswering] = useTyped<Answering>(draft, NO_ANSWER)
  const of = (id: string) => written[id]?.trim() ? [written[id].trim()] : chosen[id] ?? []
  const complete = request.questions.every(question => of(question.id).length)
  return <form className="agent-request nodrag nokey" onSubmit={event => { event.preventDefault(); if (complete) answer(Object.fromEntries(request.questions.map(question => [question.id, of(question.id)]))) }}>
    {request.questions.map(question => <fieldset key={question.id}>
      <legend>{question.header && <small>{question.header}</small>}{question.question}</legend>
      {question.options.map(option => {
        const on = !written[question.id]?.trim() && (chosen[question.id] ?? []).includes(option.label)
        return <button type="button" key={option.label} aria-pressed={on} title={option.description} onClick={() => setAnswering(all => ({ written: { ...all.written, [question.id]: '' }, chosen: { ...all.chosen, [question.id]: question.multiSelect ? (on ? (all.chosen[question.id] ?? []).filter(label => label !== option.label) : [...(all.chosen[question.id] ?? []), option.label]) : [option.label] } }))}>{option.label}</button>
      })}
      <input aria-label="Outra resposta" placeholder={question.options.length ? 'Outra resposta' : 'Sua resposta'} value={written[question.id] ?? ''} onChange={event => setAnswering(all => ({ ...all, written: { ...all.written, [question.id]: event.target.value } }))}/>
    </fieldset>)}
    <div className="agent-request-actions"><button type="submit" disabled={!complete}>Responder</button><button type="button" onClick={() => answer(null)}>Não responder</button></div>
  </form>
}
// A tool the agent may not use by itself: the person allows it once or for the session, refuses it (with a reason the
// agent reads, where its CLI carries one), or refuses it and stops the turn. explain asks about it in the side question
// (aside: its panel is open; blocked: why there can be none), and the request goes on waiting.
function Approval({ request, cwd, draft, decide, explain, aside, blocked }: { request: Extract<RequestRecord, { kind: 'approval' }>; cwd?: string; draft: string; decide(decision: ApprovalDecision): void; explain(): Promise<boolean>; aside: boolean; blocked?: string }) {
  const [explaining, setExplaining] = useState<'sending' | 'asked' | null>(null), explained = explaining === 'asked' && aside
  const [reason, setReason] = useTyped(draft, ''), view = useMemo(() => approvalView(request.tool, request.input, cwd), [request, cwd]), title = approvalTitle(request.tool, request.input, cwd)
  return <div className="agent-request nodrag nokey" role="group" aria-label={`Permissão para ${request.tool}`}>
    {title ? <p><strong>{title.text}</strong>{title.target && <> <code>{title.target}</code></>} <span className="agent-request-tool">{request.tool}</span></p>
      : <p>Quer usar <strong>{request.tool}</strong>{view.path && <> em <code>{view.path}</code></>}</p>}
    {view.note && <p>{view.note}</p>}
    <Code text={view.body} diff={view.diff} max={Infinity}/>
    {view.rest && <><p>Também na chamada:</p><Code text={view.rest} max={Infinity}/></>}
    <div className="agent-request-actions">
      <button onClick={() => decide({ type: 'accept' })}>Permitir</button>
      <button onClick={() => decide({ type: 'acceptForSession' })}>Sempre nesta sessão</button>
      <button onClick={() => decide({ type: 'decline', ...(reason.trim() ? { message: reason.trim() } : {}) })}>Negar</button>
      <button title="Nega e interrompe o que o agente está fazendo" onClick={() => decide({ type: 'cancel' })}>Negar e parar</button>
      <button disabled={!!blocked || explaining === 'sending' || explained} title={blocked ?? 'Pergunta a uma cópia do agente o que isto faz, por que é necessário e que risco tem. Nada é executado, e o pedido continua esperando você'}
        onClick={() => { setExplaining('sending'); void explain().then(sent => setExplaining(sent ? 'asked' : null)) }}>Explicar antes</button>
    </div>
    {explained && <p className="agent-request-hint" role="status">A explicação sai no painel Pergunta à parte, abaixo. O pedido continua esperando a sua decisão.</p>}
    <p className="agent-request-hint">Sempre nesta sessão: não pergunta de novo por este pedido nem por parecidos, até o agente reiniciar ou trocar de conversa.</p>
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
// A message still in the agent's queue. The person's own are changed in place or taken out; any of them changes places.
// The queue waits at the one being edited (message.hold); its text is kept by conversation (engine/typed), so another one
// may be shown meanwhile. Apart, so a key pressed in it does not draw the card again.
function QueuedEdit({ owner, save, undo }: { owner: string; save(): void; undo(): void }) {
  const [editing, setEditing] = useTyped<Editing | null>(keys.editing(owner), null)
  return <li><form className="agent-edit" onSubmit={event => { event.preventDefault(); save() }}>
    <small>Em edição: a fila espera por esta mensagem</small>
    <textarea aria-label="Mensagem na fila" rows={2} value={editing?.text ?? ''} autoFocus onChange={event => setEditing(current => current && { ...current, text: event.target.value })} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); undo() } else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); save() } }}/>
    <span className="agent-row-actions"><button type="submit">Salvar</button><button type="button" onClick={undo}>Desfazer</button></span>
  </form></li>
}
function Queued({ message, who, up, down, edit, cancel }: { message: MessageRecord; who: string; up?: () => void; down?: () => void; edit(): void; cancel(): void }) {
  const mine = message.from === USER
  return <li><span title={message.text}>{(!mine || message.origin !== undefined) && <small>{who} </small>}{oneLine(messageText(message))}</span>
    <span className="agent-row-actions">
      <button aria-label="Subir na fila" title="Subir" disabled={!up} onClick={up}>↑</button><button aria-label="Descer na fila" title="Descer" disabled={!down} onClick={down}>↓</button>
      {mine && <>{message.origin === undefined && <button onClick={edit}>Editar</button>}<button onClick={cancel}>Remover</button></>}
    </span></li>
}

// The side question: a copy of the agent answers here, beside its conversation, while it goes on. The person asks more or
// closes it, which takes the copy away.
function Aside({ state, agent, draw, ask, close }: { state: EngineState; agent: string; draw(entry: Row, agent: string): React.ReactNode; ask(text: string): Promise<unknown>; close(): void }) {
  const [draft, setDraft] = useTyped(keys.draft(agent), ''), [problem, setProblem] = useTyped(keys.notice(agent), '')
  const entries = useMemo(() => conversation(state, agent), [state, agent]), now = useMemo(() => activity(state, agent, true, entries), [state, agent, entries]), [tone, label] = STATES[now.state]
  const list = useRef<HTMLDivElement>(null), waits = queue(state, agent).length
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight }, [entries.length])
  const submit = () => {
    const text = draft.trim()
    if (!text) return
    setDraft(''); setProblem('')
    ask(text).catch(error => giveBack(agent, text, `A pergunta não foi enviada: ${error instanceof Error ? error.message : String(error)}`))
  }
  // What it asks is refused by the app itself (engine/client): never something to click here.
  const asked = (request: RequestRecord) => `${request.kind === 'approval' ? request.tool : request.kind === 'secret' ? 'Segredo' : 'Pergunta'}: ${request.status === 'pending' ? 'recusando automaticamente…' : 'pedido recusado automaticamente'}`
  return <section className="agent-aside nokey" aria-label="Pergunta à parte">
    <header><b>Pergunta à parte</b><small><i className={`state-dot tone-${tone}`} aria-hidden/> {label}{waits > 0 && ` · ${waits} na fila`} · só lê, não entra na conversa</small><button title="Fecha e descarta esta conversa à parte" onClick={close}>Fechar</button></header>
    {state.agents.get(agent)?.adapter === 'codex' && <p className="agent-aside-note">No Codex, a pergunta à parte ainda enxerga os servidores MCP configurados por você, e o que eles não pedem para aprovar roda.</p>}
    <div className="agent-list nowheel" ref={list}>{rows(entries, state.agents.get(agent)?.cwd).map(entry => entry.kind === 'request' ? <p key={entry.key} className="agent-row settled">{asked(entry.request)}</p> : draw(entry, agent))}</div>
    {problem && <p className="agent-failed" role="status">{problem}</p>}
    <form onSubmit={event => { event.preventDefault(); submit() }}><textarea aria-label="Continuar a pergunta à parte" rows={1} placeholder="Continuar perguntando" value={draft} onChange={event => setDraft(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit() } }}/><button type="submit" disabled={!draft.trim()}>Perguntar</button></form>
  </section>
}

// An agent card: one agent of the engine (staticRelay), driven through its CLI's own protocol instead of a terminal.
// The card shows the conversation and takes the person's messages, their answers to what the agent (or a child it
// created) asks and the interruption of its turn. The agents of the cards connected to this one are the ones its
// agent may contact. Which agent, of which CLI, with which model and role is the conversation's the card shows (contrato
// 6.10): another one is another view, drawn anew.
export function AgentBody({ id, data, dropTarget, ports, active = true }: CardBodyProps) {
  const config = useCurrentConversation(id), card = useRef<HTMLElement>(null)
  // The list is a column beside the conversation; on a narrow card, or put away, a selector above it.
  const [narrow, setNarrow] = useState(true), [hidden, setHidden] = useState(() => putAway().includes(id))
  useLayoutEffect(() => {
    const element = card.current
    if (!element) return
    // A card of a project not on screen has no width: it stays as it was.
    const measure = () => { if (element.clientWidth) setNarrow(element.clientWidth < LIST_FITS) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const hide = (value: boolean) => { setHidden(value); putAway(id, value) }
  // Whichever conversation asks, shown or not.
  const asking = useSyncExternalStore(conversations.subscribe, useMemo(() => cardReader(id, () => conversations.counts(id).waiting > 0), [id]))
  // The conversation whose lineage is open: the list's menu opens it too.
  const [lineageOf, setLineageOf] = useState<string | null>(null)
  // The palette opens the active card's (CommandPalette).
  const shown = config?.id
  useEffect(() => {
    const open = (event: Event) => { if (shown && (event as CustomEvent).detail === id) setLineageOf(shown) }
    window.addEventListener('stcore:lineage', open)
    return () => window.removeEventListener('stcore:lineage', open)
  }, [id, shown])
  const column = !narrow && !hidden
  return <article ref={card} className={`card agent agent-grid${column ? ' with-list' : ''}${dropTarget ? ' drop-target' : ''}${asking ? ' needs-you' : ''}`}>
    <Conversations id={id} title={String(data.title)} card={card} column={column} narrow={narrow} active={active} hide={hide} showLineage={setLineageOf}/>
    <AgentConversation key={config?.id ?? ''} id={id} data={data} active={active} config={config} card={card} linesOpen={!!config && lineageOf === config.id} setLinesOpen={open => setLineageOf(open && config ? config.id : null)}/>
    {ports}
  </article>
}
// The width that leaves the conversation the size of a new card beside the list.
const LIST_FITS = 620
// The cards whose list the person put away, remembered in this renderer like the minimap.
const LISTS = 'stcore.agent-lists'
function putAway(id?: string, value?: boolean): string[] {
  let saved: string[] = []
  try { const read: unknown = JSON.parse(localStorage.getItem(LISTS) ?? '[]'); if (Array.isArray(read)) saved = read } catch { /* none */ }
  if (id === undefined) return saved
  const next = [...saved.filter(each => each !== id), ...(value ? [id] : [])].slice(-200)
  try { localStorage.setItem(LISTS, JSON.stringify(next)) } catch { /* kept for this run */ }
  return next
}

// The card's conversations: a column, or a selector that opens the same list over the conversation. It outlives the
// change of the one shown, so the focus and the scroll stay.
function Conversations({ id, title, card, column, narrow, active, hide, showLineage }: { id: string; title: string; card: RefObject<HTMLElement | null>; column: boolean; narrow: boolean; active: boolean; hide(value: boolean): void; showLineage(conversation: string): void }) {
  const context = useContext(Context), store = useStoreApi(), menu = useContextMenu()
  // As text, which only changes when a line does: the engine speaks at every token of every agent.
  const text = useSyncExternalStore(conversations.subscribe, useMemo(() => cardReader(id, () => JSON.stringify(conversationRows(engine.view().state, conversations.ofCard(id)))), [id]))
  const list = useMemo(() => JSON.parse(text) as ConversationRow[], [text]), current = list.find(row => row.current)
  const [now, setNow] = useState(Date.now), [open, setOpen] = useState(false), [renaming, setRenaming] = useState<string | null>(null), [removing, setRemoving] = useState<string | null>(null)
  useEffect(() => { setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer) }, [text])
  const box = useRef<HTMLElement>(null), selector = useRef<HTMLButtonElement>(null)
  const close = () => { setOpen(false); setRenaming(null); setRemoving(null); selector.current?.focus() }
  useEffect(() => {
    if (!open || column) return setOpen(false)
    // A click elsewhere closes it; one on a row's own menu, drawn outside the card, does not.
    const outside = (event: Event) => { if (event.target instanceof Element && !box.current?.contains(event.target) && !event.target.closest('.context-menu')) setOpen(false) }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [open, column])
  const attempt = (work: Promise<unknown>) => work.then(() => true, error => { context.error(`${title}: ${error instanceof Error ? error.message : String(error)}`); return false })
  const show = (row: ConversationRow) => { if (!row.current) void attempt(conversations.show(row.id)); if (!column) close() }
  const actions = (row: ConversationRow): MenuEntry[] => {
    const { nodeLookup } = store.getState(), own = nodeLookup.get(id)
    const others = [...nodeLookup.values()].filter(node => node.type === 'agent' && node.id !== id)
    const width = own?.measured.width ?? card.current?.offsetWidth ?? 440, height = own?.measured.height ?? card.current?.offsetHeight ?? 480
    const at = own?.internals.positionAbsolute ?? { x: 0, y: 0 }, lines = lineageCount(lineage(engine.view().state, row.agent))
    return [
      { label: 'Renomear', onSelect: () => { setRemoving(null); setRenaming(row.id) } },
      { label: `Ver linhagem${lines ? ` · ${lines}` : ''}`, hint: lines ? 'Tudo o que esta conversa já invocou' : 'Esta conversa ainda não invocou nenhum agente', disabled: !lines,
        onSelect: () => void attempt(row.current ? Promise.resolve() : conversations.show(row.id)).then(done => { if (done) { showLineage(row.id); setOpen(false) } }) },
      { label: 'Interromper', hint: 'Para o turno e o que ele delegou, e segura a fila', disabled: row.state !== 'working' && row.state !== 'waiting', onSelect: () => void attempt(conversations.interrupt(row.id)) },
      'separator',
      { label: 'Mover para um card novo', onSelect: () => void attempt(conversations.openInNewCard(row.id, { x: at.x + width + 24, y: at.y, width, height })) },
      { label: 'Mover para outro card…', hint: others.length ? undefined : 'Nenhum outro card de agente neste projeto', disabled: !others.length, children: others.map(node => ({ label: String(node.data.title), onSelect: () => void attempt(conversations.move(row.id, node.id)) })) },
      { label: 'Tirar do card', hint: 'Vai para o histórico do projeto; se estiver trabalhando, continua', onSelect: () => void attempt(conversations.detach(row.id)) },
      'separator',
      { label: 'Apagar conversa…', danger: true, onSelect: () => { setRenaming(null); setRemoving(row.id) } }
    ]
  }
  // Below the button, also when the keyboard pressed it (no pointer position then).
  const under = (event: React.MouseEvent<HTMLElement>, row: ConversationRow) => {
    const { left, bottom } = event.currentTarget.getBoundingClientRect()
    menu.open({ clientX: left, clientY: bottom + 2, preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation() }, `Ações de ${row.title}`, actions(row))
  }
  const line = (row: ConversationRow) => <li key={row.id} className={row.current ? 'current' : undefined} onContextMenu={event => { if (renaming !== row.id) menu.open(event, `Ações de ${row.title}`, actions(row)) }}>
    <i className={`state-dot tone-${row.tone}${row.state === 'working' ? ' pulse' : ''}`} aria-hidden/>
    {renaming === row.id
      ? <ConversationName row={row} close={name => { setRenaming(null); if (name !== null && name.trim() !== (row.named ?? '')) void attempt(conversations.rename(row.id, name)) }}/>
      : <><button className="agent-conversation" aria-current={row.current || undefined} title={`${row.title}\n${row.label}${row.context ? ` · contexto ${row.context}` : ''}`} onClick={() => show(row)}><b>{row.title}</b>
          <small className={row.state === 'waiting' ? 'asks' : undefined}>{[row.label, row.context, row.state !== 'working' && row.state !== 'waiting' && ago(now - row.at)].filter(Boolean).join(' · ')}</small></button>
        <button className="agent-conversation-more" aria-label={`Ações de ${row.title}`} title="Ações" aria-haspopup="menu" onClick={event => under(event, row)}>⋯</button></>}
    {removing === row.id && <div className="agent-conversation-remove" role="alertdialog" aria-label={`Apagar ${row.title}`}>
      <p>Apagar esta conversa? Ela sai do staticCore e não volta. O CLI ({row.adapter}) mantém o registro dele.{(row.state === 'working' || row.state === 'waiting') && ' O trabalho em curso é abandonado.'}</p>
      <button className="danger" onClick={() => { setRemoving(null); void attempt(conversations.remove(row.id)) }}>Apagar</button><button autoFocus onClick={() => setRemoving(null)}>Manter</button></div>}
  </li>
  const content = <>
    <div className="agent-conversations-head"><button title="Começa outra conversa neste card, com a mesma configuração; a atual continua na lista" onClick={() => { void attempt(conversations.create(context.workspace, id)); if (!column) close() }}>+ Nova conversa</button>
      {column ? <button aria-label="Recolher a lista de conversas" title="Recolher a lista" onClick={() => hide(true)}>«</button>
        : !narrow && <button aria-label="Mostrar a lista ao lado da conversa" title="Mostrar a lista ao lado" onClick={() => { setOpen(false); hide(false) }}>»</button>}</div>
    <ul className="nowheel">{list.map(line)}</ul></>
  // Escape undoes what is open in the list before it closes the list.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape' || (!removing && !open)) return
    event.preventDefault(); event.stopPropagation()
    if (removing) setRemoving(null); else close()
  }
  if (column) return <section ref={box} className="agent-conversations nodrag nokey" aria-label="Conversas deste card" onKeyDown={onKeyDown}>{content}{menu.element}<Shield active={active}/></section>
  const asks = list.filter(row => !row.current && row.state === 'waiting').length
  return <section ref={box} className="agent-selector nodrag nokey" aria-label="Conversas deste card" onKeyDown={onKeyDown}>
    <button ref={selector} aria-expanded={open} title={current?.title} onClick={() => open ? close() : setOpen(true)}>
      {current && <i className={`state-dot tone-${current.tone}${current.state === 'working' ? ' pulse' : ''}`} aria-hidden/>}<b>{current?.title ?? 'Conversas'}</b>
      {asks > 0 && <span className="asks"><i className="state-dot tone-warn" aria-hidden/>{asks === 1 ? 'outra espera você' : `outras ${asks} esperam você`}</span>}
      <small>{list.length} {list.length === 1 ? 'conversa' : 'conversas'} ▾</small></button>
    {/* No taller than what the card shows below the selector: the card cuts what leaves it. */}
    {open && <div className="agent-conversations-menu" style={{ maxHeight: Math.max(120, (card.current?.clientHeight ?? 400) - 90) }}>{content}</div>}
    {menu.element}
  </section>
}
// Enter or leaving the field saves, Escape does not; an empty name goes back to the automatic one.
function ConversationName({ row, close }: { row: ConversationRow; close(name: string | null): void }) {
  const [name, setName] = useState(row.named ?? ''), closed = useRef(false)
  // The field may still blur while it goes away: only the first end counts.
  const end = (value: string | null) => { if (closed.current) return; closed.current = true; close(value) }
  return <input className="agent-conversation-name" aria-label="Nome da conversa" placeholder="Nome automático" maxLength={200} autoFocus value={name} onChange={event => setName(event.target.value)} onBlur={() => end(name)}
    onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === 'Enter') { event.preventDefault(); end(name) } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); end(null) } }}/>
}
const why = (error: unknown) => error instanceof Error ? error.message : String(error)
const release = (messageId: number) => void engine.command({ type: 'message.release', messageId }).catch(error => console.warn('[engine] message.release', error))
conversations.subscribe(() => endLostEdits(conversations.all(), release))

// The card whose field had the keyboard when its conversation came (the card is drawn anew then): it goes on there.
let typingIn: string | null = null
// The message field, with the agent's commands and what became of a message that did not go where the person sent it.
// Apart from the conversation above it, which goes through all the agent did: a key pressed here draws only this.
function Composer({ id, name, title, record, commands, phase, busy, stoppable, interrupt, onSend }: { id: string; name: string; title: string; record?: AgentRecord; commands?: AgentCommand[]; phase: AgentPhase; busy: boolean; stoppable: boolean; interrupt(): void; onSend(): void }) {
  const owner = name || keys.preparing(id)
  const [draft, setDraft] = useTyped(keys.draft(owner), ''), [notice, setNotice] = useTyped(keys.notice(owner), '')
  // The agent's own commands (its CLI's slash commands), offered while the field is one word that starts with a slash.
  // The engine runs a message that starts with one of them as that command; the card only helps to write it.
  const [pick, setPick] = useState(0), [closed, setClosed] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null), menuList = useRef<HTMLUListElement>(null)
  useLayoutEffect(() => {
    const element = field.current
    if (name) { carryDraft(id, name); if (typingIn === id) { typingIn = null; element?.focus() } }
    return () => { if (!name && element && document.activeElement === element) typingIn = id }
  }, [])
  const matches = closed === draft ? null : commandMatches(commands, draft), picked = matches?.length ? Math.min(pick, matches.length - 1) : 0
  useEffect(() => { menuList.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [picked, matches?.length])
  const complete = (command: AgentCommand) => { setDraft(`/${command.name} `); setPick(0); field.current?.focus() }
  // Now, while the agent works: into the turn under way where its CLI takes it (the agent's own record says, corrected
  // by its session; what does not fit waits at the front of the queue); otherwise the turn is stopped and this goes first.
  const nowMode: DeliveryMode = record?.capabilities?.steer ? 'steer' : 'interrupt'
  const nowTitle = nowMode === 'steer' ? 'O agente lê a mensagem no meio do turno em curso; se não puder (um comando, ou ele espera você), ela vai para a frente da fila (Ctrl+Enter)' : 'Interrompe o turno em curso e começa outro com esta mensagem (Ctrl+Enter)'
  const send = (mode?: DeliveryMode) => {
    const text = draft.trim()
    if (!text || !name || phase === 'offline' || phase === 'starting') return
    setDraft(''); setNotice(''); onSend()
    engine.command({ type: 'message.send', to: name, text, ...(mode ? { mode } : {}) }).then(
      result => { if (mode === 'steer' && (result as { delivery?: string }).delivery === 'queued') setNotice('A mensagem não entrou no turno em curso: ela foi para a frente da fila.') },
      error => giveBack(name, text, `A mensagem não foi enviada: ${why(error)}`))
  }
  // A side question, to a copy of the agent (Aside): the task goes on and its conversation does not hear of it.
  const asideBlock = !record?.sessionId ? 'O agente ainda não tem uma conversa sobre a qual perguntar' : draft.trim().startsWith('/') ? 'Uma pergunta à parte não roda comandos' : undefined
  const askAside = () => {
    const text = draft.trim()
    setDraft(''); setNotice('')
    engine.aside(name, text).catch(error => giveBack(name, text, `A pergunta à parte não foi enviada: ${why(error)}`))
  }
  const onKey = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (matches?.length) {
      const chosen = matches[picked]
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); return setPick((picked + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length) }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); return setClosed(draft) }
      // Enter on a command already written whole, which takes nothing after it, runs it.
      if (event.key === 'Tab' || event.key === 'Enter' && !event.shiftKey && (draft !== `/${chosen.name}` || !!chosen.argumentHint)) { event.preventDefault(); return complete(chosen) }
    }
    // Enter queues while the agent works; Ctrl+Enter does not wait for the turn.
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(busy && (event.ctrlKey || event.metaKey) ? nowMode : undefined) }
  }
  return <>
    {notice && <p className="agent-unapplied" role="status">{notice}<button onClick={() => setNotice('')}>Fechar</button></p>}
    <form className="agent-input nokey" onSubmit={event => { event.preventDefault(); send() }}>
      {!!matches?.length && <ul className="agent-commands nowheel" ref={menuList} role="listbox" aria-label="Comandos do agente">
        {matches.map((command, index) => <li key={command.name} role="option" aria-selected={index === picked} title={command.description} onMouseDown={event => { event.preventDefault(); complete(command) }}>
          <b>/{command.name}</b>{command.argumentHint && <i>{command.argumentHint}</i>}{command.description && <span>{command.description}</span>}</li>)}
      </ul>}
      {/* The engine learns an agent's commands when its process first opens: with its first turn. */}
      {closed !== draft && /^\/\S*$/.test(draft) && !commands?.length && <p className="agent-commands" role="status">Os comandos deste agente aparecem depois do primeiro turno dele.</p>}
      <textarea ref={field} aria-label={`Mensagem para ${title}`} rows={2} value={draft} onChange={event => { setDraft(event.target.value); setPick(0); setClosed(null) }} onKeyDown={onKey}
        placeholder={busy ? 'Mensagem (Enter põe na fila, Ctrl+Enter envia agora)' : 'Mensagem (Enter envia, Shift+Enter quebra a linha)'}
        aria-autocomplete="list" aria-expanded={!!matches?.length}/>
      <span className="agent-input-actions">
        {busy && draft.trim() && <button type="submit" title="Espera o turno atual acabar (Enter)">Enfileirar</button>}
        {busy && draft.trim() && <button type="button" title={nowTitle} onClick={() => send(nowMode)}>Enviar agora</button>}
        {draft.trim() && <button type="button" disabled={!!asideBlock} title={asideBlock ?? 'Pergunta a uma cópia do agente, num painel à parte: a tarefa segue e a conversa não muda'} onClick={askAside}>Perguntar à parte</button>}
        {!busy && <button type="submit" disabled={!draft.trim() || (phase !== 'idle' && phase !== 'waiting')}>Enviar</button>}
        {stoppable && <button type="button" onClick={interrupt}>Interromper</button>}
      </span>
    </form>
  </>
}
function AgentConversation({ id, data, active, config, card, linesOpen, setLinesOpen }: Pick<CardBodyProps, 'id' | 'data'> & { active: boolean; config?: Conversation; card: RefObject<HTMLElement | null>; linesOpen: boolean; setLinesOpen(open: boolean): void }) {
  const context = useContext(Context)
  const name = config?.engineAgent ?? ''
  const view = useSyncExternalStore(engine.subscribe, () => engine.viewOf(name))
  const [limit, setLimit] = useState(PAGE), { entries, earlier: hidden } = useMemo(() => conversationPage(view.state, name, limit), [view.state, name, limit])
  const work = useMemo(() => delegations(view.state, name), [view.state, name])
  const lines = useMemo(() => lineage(view.state, name), [view.state, name]), lineCount = lineageCount(lines)
  const phase = agentPhase(view.state, name, view.phase === 'ready')
  const now = useMemo(() => activity(view.state, name, view.phase === 'ready', entries), [view.state, view.phase, name, entries]), waitingLine = useMemo(() => queue(view.state, name), [view.state, name])
  const [renaming, setRenaming] = useState(false), [settings, setSettings] = useState(false)
  // Whether the card is in front of the person (its project shown, inside the canvas's view, the window not hidden):
  // what its agent asks while it is not gives a system notification (engine/client).
  const onScreen = useOnScreen(card, useVisible(id))
  useEffect(() => { if (!name) return; engine.watch(name, onScreen); return () => engine.watch(name, false) }, [name, onScreen])
  // The topbar's and the sidebar's count of agents: a configured agent card is one.
  useEffect(() => { if (!name) return; reportAgent(context.workspace, id, true); return () => reportAgent(context.workspace, id, false) }, [context.workspace, id, name])
  // What the agent waits for is always brought into view: when it comes (wherever the person had scrolled to), and when
  // the card comes back on screen (a list that grew while its project was hidden could not follow its end).
  useEffect(() => {
    const element = list.current
    if (phase === 'waiting') following.current = true
    if (element && onScreen && following.current) element.scrollTop = element.scrollHeight
  }, [phase, onScreen])
  const record = view.state.agents.get(name)
  const shown = useMemo(() => rows(entries, record?.cwd), [entries, record?.cwd])
  // Once the agent is known: the engine's own list, if it has one, came with it.
  const adapter = record && config?.adapter
  useEffect(() => { if (adapter) engine.wantModels(adapter) }, [adapter, view.phase])
  const status = statusView(record?.status, useMemo(() => agentCost(view.state, name), [view.state, name]))
  const full = (status.context?.percent ?? 0) >= 80
  // The list follows its end unless the person scrolled up to read.
  const list = useRef<HTMLDivElement>(null), following = useRef(true)
  useEffect(() => { const element = list.current; if (element && following.current) element.scrollTop = element.scrollHeight }, [entries])
  // Earlier entries come in above what is being read, which stays where it is.
  const belowTop = useRef<number | null>(null)
  useLayoutEffect(() => { const element = list.current; if (element && belowTop.current !== null) element.scrollTop = element.scrollHeight - belowTop.current; belowTop.current = null }, [limit])
  const showEarlier = () => { following.current = false; if (list.current) belowTop.current = list.current.scrollHeight - list.current.scrollTop; setLimit(limit => limit + PAGE) }
  const attempt = (work: Promise<unknown>) => void work.catch(error => context.error(`${String(data.title)}: ${why(error)}`))
  const run = (command: Command) => attempt(engine.command(command))
  // What was typed for the answer is let go only once the engine took it.
  const respond = (command: Command, draft: string) => attempt(engine.command(command).then(() => typed.set(draft, undefined)))
  // The one shown stays in the project's conversations, and goes on if it is at work.
  const newConversation = () => attempt(conversations.create(context.workspace, id))
  const busy = phase === 'working' || (phase === 'waiting' && !!record?.busy)
  const aside = asideOf(view.state, name)?.name
  const terminal = useStore(store => store.edges.some(edge => (edge.source === id || edge.target === id) && store.nodeLookup.get(edge.source === id ? edge.target : edge.source)?.type === 'terminal'))
  // One message of the queue at a time is edited, held there meanwhile, also while the card shows another conversation
  // (once this one is on no card, endLostEdits lets it go). Any held one that is not being edited is let go (an edit that
  // ended, one a reload of the window cut short): a held message stops the whole queue.
  const editKey = keys.editing(name), editingNow = () => typed.get<Editing>(editKey), editingId = useSyncExternalStore(typed.subscribe, () => editingNow()?.id)
  const endEdit = () => { const editing = editingNow(); typed.set(editKey, undefined); if (editing) release(editing.id) }
  const edit = (message: MessageRecord) => {
    endEdit()
    engine.command({ type: 'message.hold', messageId: message.id }).catch(error => console.warn('[engine] message.hold', error))
    typed.set(editKey, { id: message.id, before: message.text, text: message.text } satisfies Editing)
  }
  const forgotten = waitingLine.filter(message => message.held && message.id !== editingId).map(message => message.id).join()
  useEffect(() => { if (forgotten && view.phase === 'ready') for (const id of forgotten.split(',')) release(Number(id)) }, [forgotten, view.phase])
  // It left the queue all the same: its turn came before the hold, or the engine stopped.
  const editGone = editingId !== undefined && !waitingLine.some(message => message.id === editingId)
  useEffect(() => {
    const editing = editingNow()
    if (!editing || !editGone) return
    if (editing.text.trim() && editing.text !== editing.before) giveBack(name, editing.text, 'A mensagem já tinha saído da fila. A sua edição está no campo abaixo.')
    endEdit()
  }, [editGone])
  const saveEdit = () => {
    const editing = editingNow()
    if (!editing) return
    const { id: messageId, before } = editing, text = editing.text.trim()
    // The new text goes before the release, which the end of the edit sends.
    if (text && text !== before) engine.command({ type: 'message.edit', messageId, text }).catch(error => giveBack(name, text, `A edição não foi salva: ${why(error)}`))
    endEdit()
  }
  // Stopping the agent stops what it handed out too: its turn and the tasks it delegated (theirs in turn); with its own
  // turn over, the tasks still running are cancelled one by one.
  const running = work.filter(row => row.task.status === 'running'), natives = nativeSubagents(view.state, name, entries), going = running.length + natives.length
  const stoppable = busy || running.some(row => row.from === name)
  const interrupt = () => {
    // Read before: the interruption ends the calls.
    const left = stillRunning(terminalsInUse(view.state, name))
    if (busy) attempt(engine.command({ type: 'turn.interrupt', agent: name, tasks: true }).then(() => { if (left) typed.set(keys.notice(name), left) }))
    else for (const row of running) if (row.from === name) run({ type: 'task.cancel', taskId: row.task.id })
  }
  // No confirmation here: closing deletes nothing, and context.remove asks by itself when a conversation is working or waiting.
  const end = { label: 'Remover' as const, run: () => void context.remove(id) }
  const menu = useCardMenu({ id, title: String(data.title), active, end, onRename: () => setRenaming(true), onOptions: () => setSettings(value => !value), own: () => entriesMenu,
    actions: stoppable ? [{ label: 'Interromper', title: 'Interrompe o turno do agente e o que ele delegou', run: interrupt, bar: true }] : [] })
  const entriesMenu: MenuEntry[] = [
    { label: 'Interromper turno', hint: 'Também para os subagentes e tarefas que ele delegou', disabled: !stoppable, onSelect: interrupt },
    { label: 'Nova conversa', hint: 'Com o mesmo CLI, modelo e permissões; a atual continua na lista', disabled: !config, onSelect: newConversation },
    ...(lineCount > 0 ? [{ label: `Linhagem · ${lineCount}`, hint: 'Tudo o que esta conversa já invocou', onSelect: () => setLinesOpen(true) }] : [])
  ]
  const [tone, label] = STATES[now.state]
  const title = (agent: string) => childLabel(view.state, agent) ?? engine.title(agent)
  const who = (from: string, origin: Origin = 'agent') => origin === 'user' || (origin === 'agent' && from === USER) ? 'você' : origin === 'schedule' ? 'agendamento' : origin === 'engine' ? 'motor' : origin === 'external' ? from : title(from)
  const row = (entry: Row, agent = name) => {
    switch (entry.kind) {
      case 'message': {
        return <div key={entry.key} className={`agent-row from${entry.origin === 'user' ? ' mine' : ''}${entry.status === 'cancelled' ? ' cancelled' : ''}`}>
          <small>{who(entry.from, entry.origin)}{entry.label && ` · ${entry.label}`}{entry.steered && ' · no meio do turno'}{entry.status === 'cancelled' && ' · cancelada'}</small>
          {entry.origin === 'user' ? <p>{entry.text}</p> : <Markdown text={entry.text}/>}
        </div>
      }
      case 'sent': return <div key={entry.key} className="agent-row sent">
        <small>→ {title(entry.to)} · {entry.label}{entry.waiting && ' · esperando'}</small><Markdown text={entry.text}/>
        {entry.answer !== undefined && <div className="agent-answer"><small>Resposta</small><Markdown text={entry.answer}/></div>}
        {entry.failed !== undefined && <small className="agent-failed">Sem resposta: {oneLine(entry.failed, 200)}</small>}
      </div>
      case 'said': return <div key={entry.key} className="agent-row said">{entry.toUser && <small>para você</small>}<Markdown text={entry.text}/>
        {context.saveAsNote && entry.text.trim() && <SaveNote save={() => context.saveAsNote!(id, entry.text).then(() => true, error => { context.error(`A nota não foi criada: ${why(error)}`); return false })}/>}</div>
      case 'plan': return <div key={entry.key} className="agent-row said plan"><small>Plano</small><Markdown text={entry.text}/></div>
      case 'reasoning': return <div key={entry.key} className="agent-row reasoning"><small>Raciocínio</small><Markdown text={entry.text}/></div>
      case 'notice': return <p key={entry.key} className={`agent-row notice ${entry.level}`}>{entry.text}</p>
      case 'tools': return <Tools key={entry.key} row={entry} waiting={phase === 'waiting'}/>
      case 'tool-error': return <div key={entry.key} className="agent-row tool error"><p>Uma ferramenta falhou</p><Code text={entry.text}/></div>
      case 'problem': {
        const failure = entry.turn?.failure
        if (!failure) return <p key={entry.key} className="agent-row problem" role="status">{entry.text}</p>
        const said = failureText(failure, entry.text, view.state.agents.get(agent)?.adapter === 'codex' ? 'codex' : 'claude')
        return <div key={entry.key} className="agent-row problem" role="status"><p>{said.split('`').map((part, index) => index % 2 ? <code key={index}>{part}</code> : part)}
          {failure.retryAt && ` Volta em ${new Date(failure.retryAt).toLocaleString('pt-BR')}.`}
          {failure.sessionReusable === false && agent === name && <button className="nodrag" title="Esta conversa não pode continuar; ela fica na lista, para ler" onClick={newConversation}>Nova conversa</button>}</p>
          {failure.kind !== 'interrupted' && entry.text.trim() && <details className="nodrag"><summary>Detalhes</summary><Code text={entry.text}/></details>}</div>
      }
      case 'request': {
        const request = entry.request, draft = keys.answer(name, request.id), by = entry.by && <small className="agent-by">Subagente {title(entry.by)}</small>
        if (request.status === 'pending') return <div key={entry.key} className="agent-row asked"><small>{request.kind === 'approval' ? 'Precisa da sua permissão' : 'Precisa da sua resposta'}</small>{by}{request.kind === 'approval'
          ? <Approval request={request} cwd={view.state.agents.get(request.agent)?.cwd} draft={draft} decide={decision => respond({ type: 'request.resolve', requestId: request.id, decision }, draft)}
              aside={!!aside} blocked={record?.sessionId ? undefined : 'O agente ainda não tem uma conversa sobre a qual perguntar'}
              explain={() => engine.aside(name, explainQuestion(request.tool, request.input, view.state.agents.get(request.agent)?.cwd, entry.by && title(entry.by))).then(() => true, error => { context.error(`A explicação não foi pedida: ${why(error)}`); return false })}/>
          : request.kind === 'secret'
            ? <Secret request={request} give={value => run({ type: 'request.secret', requestId: request.id, value })} refuse={() => run({ type: 'request.answer', requestId: request.id, answers: null })}/>
            : <Question request={request} draft={draft} answer={answers => respond({ type: 'request.answer', requestId: request.id, answers }, draft)}/>}</div>
        const outcome = request.status === 'expired' ? 'sem resposta'
          : request.kind === 'approval' ? DECISIONS[request.decision?.type ?? 'decline']
          : request.kind === 'secret' ? request.provided ? 'informado' : 'recusado'
          : request.answers ? Object.values(request.answers).flat().join(', ') : 'sem resposta'
        const subject = request.kind === 'approval' ? `${request.tool}: ` : request.kind === 'secret' ? `Segredo ${request.label}: ` : `${request.questions[0]?.question ?? 'Pergunta'} `
        return <p key={entry.key} className="agent-row settled">{entry.by && `${title(entry.by)} · `}{subject}<span>{outcome}</span></p>
      }
    }
  }
  // The work handed out (subagents and tasks): open while some of it runs, until the person closes it.
  const [workOpen, setWorkOpen] = useState<boolean | null>(null), [expanded, setExpanded] = useState<number | string | null>(null)
  const open = workOpen ?? (going > 0 || work.some(row => row.narrowed))
  // A row of that work: who, what was asked, how it goes and what it does now, with its own stop. Expanded: the task, its
  // result, and the conversation of who carries it out (what it asks the person is already in this card's own list).
  const workRow = ({ id, tone, who, state, text, note, doing, stop, detail, below }: { id: number | string; tone: string; who: string; state: React.ReactNode; text: string; note?: string; doing?: string; stop?: () => void; detail(): React.ReactNode; below?: React.ReactNode }) => {
    const shown = expanded === id
    return <li key={id} className={shown ? 'open' : undefined}>
      <div className="agent-task-line"><button className="agent-task" aria-expanded={shown} onClick={() => setExpanded(shown ? null : id)}>
        <i className={`state-dot tone-${tone}`} aria-hidden/><b>{who}</b><small>{state}</small>
        <span title={oneLine(text, 2000)}>{oneLine(text, 100)}</span></button>
        {stop && <button title="Para só este trabalho e o que ele delegou" onClick={stop}>Parar</button>}</div>
      {note && <p className="agent-task-now">{note}</p>}
      {!shown && doing && <p className="agent-task-now" title={oneLine(doing, 2000)}>{oneLine(doing)}</p>}
      {shown && <div className="agent-task-detail">{detail()}</div>}
      {below}
    </li>
  }
  const history = (entries: Entry[], agent: string) => <div className="agent-list nowheel">{rows(entries, view.state.agents.get(agent)?.cwd).map(entry => row(entry, agent))}</div>
  const delegation = ({ task, agent, from, state, narrowed }: Delegation) => workRow({
    id: task.id, tone: TONES[state], who: title(agent), text: task.text,
    state: <>{DELEGATION_LABELS[state]} · {task.status === 'running' ? <Elapsed since={task.createdAt}/> : duration((task.endedAt ?? task.createdAt) - task.createdAt)}{from !== name && ` · de ${title(from)}`}</>,
    doing: state === 'working' ? activity(view.state, agent, true, conversation(view.state, agent, 60)).action : narrowed ? 'Parado: a permissão deste card diminuiu enquanto ele trabalhava.' : task.result,
    stop: task.status === 'running' ? () => run({ type: 'task.cancel', taskId: task.id }) : undefined,
    detail: () => <><p><small>Tarefa</small>{task.text}</p>
      {task.result && <div><small>{task.status === 'completed' ? 'Resultado' : 'Motivo'}</small><Markdown text={task.result}/></div>}
      {history(conversation(view.state, agent, 60).filter(entry => entry.kind !== 'request'), agent)}</>
  })
  // A subagent of the agent's own CLI. What one in the background does after the turn that started it is only its progress.
  const lastTool = (said: Entry[], cwd?: string) => {
    const last = said.findLast(entry => entry.kind === 'tool'), tool = last?.kind === 'tool' ? toolView(last.name, last.input, last.detail, cwd) : undefined
    return tool && doingLine(tool)
  }
  const native = ({ key, call, text, prompt, since, progress, stop }: NativeSubagent) => {
    const said = call ? subagentConversation(view.state, name, call) : []
    return workRow({ id: key, tone: 'progress', who: 'subagente do CLI', text, state: <>trabalhando{since !== undefined && <> · <Elapsed since={since}/></>}</>,
      doing: progress ?? lastTool(said, record?.cwd), stop: stop ? () => run({ type: 'background.stop', agent: name, id: stop }) : undefined,
      detail: () => <><p><small>Tarefa</small>{prompt ?? text}</p>{said.length > 0 && history(said, name)}</> })
  }
  // One entry of the lineage and what it started. Its conversation is only to read, also of an agent that is gone: what it
  // asked of the person is left out, and what still waits is answered in this card's own list.
  const line = (entry: Lineage): React.ReactNode => {
    const { key, kind, agent, call, provider, model, text, result, asked, state, removed, since, endedAt, progress, stop, below } = entry
    const live = state === 'queued' || state === 'working' || state === 'waiting'
    const talk = (limit?: number) => call ? subagentConversation(view.state, agent, call, limit) : conversation(view.state, agent, limit).filter(each => each.kind !== 'request')
    return workRow({
      id: `lineage:${key}`, tone: LINEAGE_TONES[state], who: `${LINEAGE_KINDS[kind]} · ${provider}${model ? ` ${model}` : ''}`, text: text.trim().split('\n', 1)[0] || 'Sem pedido registrado',
      state: <>{LINEAGE_LABELS[state]}{removed && state !== 'removed' && ' · removido'}{since !== undefined && (live ? <> · <Elapsed since={since}/></> : endedAt !== undefined && ` · ${duration(endedAt - since)}`)}</>,
      note: [since !== undefined && `Início ${new Date(since).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`, asked > 1 && `${asked} pedidos, este é o último`, lineageSpent(entry)].filter(Boolean).join(' · '),
      doing: state !== 'working' ? undefined : call ? progress ?? lastTool(talk(), view.state.agents.get(agent)?.cwd) : activity(view.state, agent, true, conversation(view.state, agent, 60)).action,
      stop: stop && (() => run(stop)),
      detail: () => { const said = talk(300); return <><p><small>Pedido</small>{text}</p>
        {result && <div><small>{state === 'completed' ? 'Resultado' : 'Motivo'}</small><Markdown text={result}/></div>}
        {said.length ? history(said, agent) : <p><small>Sem conversa registrada</small></p>}</> },
      below: below.length > 0 && <ul>{below.map(line)}</ul>
    })
  }
  const setData = (patch: ConversationPatch) => context.configureAgent?.(id, patch)
  // Enter closes the form with the field still focused, and a field taken away tells React of no blur.
  const closeSettings = (form: HTMLFormElement) => {
    const fields = new FormData(form), patch = settingsPatch(config ?? {}, { model: String(fields.get('model') ?? ''), role: String(fields.get('role') ?? '') })
    if (Object.keys(patch).length) setData(patch)
    setSettings(false)
  }
  // What still runs is shown with the current conversation, whichever started it.
  const current = lines.filter(entry => entry.running || !entry.earlier), earlier = lines.filter(entry => !entry.running && entry.earlier)
  // Copiar first, for what is selected in the conversation.
  const copyEntries = (within: Element): MenuEntry[] => {
    const selection = window.getSelection(), text = selection && !selection.isCollapsed && within.contains(selection.anchorNode) ? selection.toString() : ''
    return text ? [{ label: 'Copiar', onSelect: () => void navigator.clipboard.writeText(text).catch(() => {}) }] : []
  }
  return <div className="agent-shown" onContextMenu={event => menu.show(event, [...copyEntries(event.currentTarget), ...entriesMenu])}>
    {menu.element}
    <CardHeader id={id} title={String(data.title)} actions={menu.actions}><span className="card-icon" aria-hidden>✦</span><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/>
      <WorktreeBadge workspace={context.workspace} cwd={config?.cwd}/><small className="card-state"><i className={`state-dot tone-${tone}`} aria-hidden/>{label}{config && ` · ${config.adapter}${config.model ? ` ${config.model}` : ''}`}</small>
      {lineCount > 0 && <button className="nodrag" aria-expanded={linesOpen} title="Tudo o que esta conversa já invocou" onClick={() => setLinesOpen(!linesOpen)}>Linhagem · {lineCount}</button>}</CardHeader>
    <div className="agent-main">
    {view.phase === 'failed' && <p className="card-hint" role="status">{view.error}<button className="nodrag" onClick={() => engine.retry()}>Tentar de novo</button></p>}
    {!config && <p className="card-hint" role="status">Preparando a conversa deste card…</p>}
    {settings && config && <form className="agent-settings nodrag nokey" onSubmit={event => { event.preventDefault(); closeSettings(event.currentTarget) }}>
      <label title={busy ? 'O CLI só pode ser trocado com o agente livre: espere o turno acabar ou interrompa' : undefined}>CLI{busy && ' (só com o agente livre)'}<select value={config.adapter} disabled={busy} onChange={event => setData({ adapter: event.target.value as Adapter })}>{ADAPTERS.map(adapter => <option key={adapter}>{adapter}</option>)}</select></label>
      <label>Modelo (se não estiver na lista)<input key={config.model ?? ''} name="model" placeholder="padrão do CLI" defaultValue={config.model ?? ''} onBlur={event => setData({ model: event.target.value.trim() })}/></label>
      <AgentRole role={config.role ?? ''} always save={role => setData({ role })}/>
      <p>Nome no motor: <code>{name}</code>. Mudar o CLI começa uma conversa nova neste card; esta continua na lista. O resto, também o jeito de trabalhar, mantém a conversa e vale a partir do próximo turno.</p>
      <button type="submit">Fechar</button>
    </form>}
    <div className="card-body nodrag">
      {linesOpen && lineCount > 0 && <section className="agent-lineage nokey" aria-label="Linhagem" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setLinesOpen(false) } }}>
        <header><b>Linhagem</b><small>Tudo o que esta conversa já invocou</small><button autoFocus onClick={() => setLinesOpen(false)}>Fechar</button></header>
        <div className="agent-work nowheel">
          <ul>{current.map(line)}</ul>
          {!current.length && <p className="agent-task-now">Nada nesta conversa.</p>}
          {earlier.length > 0 && <details><summary>Conversas anteriores · {lineageCount(earlier)}</summary><ul>{earlier.map(line)}</ul></details>}
        </div></section>}
      {work.length + natives.length > 0 && <section className="agent-work nowheel">
        <button className="agent-work-head" aria-expanded={open} onClick={() => setWorkOpen(!open)}>Subagentes e tarefas · {going ? `${going} em andamento` : `${work.length} ${work.length === 1 ? 'terminada' : 'terminadas'}`}</button>
        {open && <ul>{work.map(delegation)}{natives.map(native)}</ul>}
      </section>}
      <div className="agent-list nowheel" ref={list} onScroll={event => { const element = event.currentTarget; following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40 }}>
        {hidden > 0 && <p className="agent-row notice earlier">{hidden === 1 ? '1 item anterior oculto' : `${hidden} itens anteriores ocultos`}<button className="nodrag" onClick={showEarlier}>Mostrar mais</button></p>}
        {entries.length ? shown.map(entry => row(entry)) : <p className="agent-empty">Escreva abaixo para falar com este agente. Conecte este card a outros cards para que o agente fale com eles.</p>}
      </div>
      <div className="agent-now" role="status">
        <i className={`state-dot tone-${tone}${now.state === 'working' ? ' pulse' : ''}`} aria-hidden/><b>{label}</b>
        {now.action && <span title={now.action}>{oneLine(now.action)}</span>}
        {now.since !== undefined && (now.state === 'working' || now.state === 'waiting') && <Elapsed since={now.since}/>}
        {teaches(config?.role) && <small className="agent-teaches" title="O agente explica, dá pistas e confere se ficou claro. Muda em Opções, Jeito de trabalhar">Ensina</small>}
        {now.subagents > 0 && <small>{now.subagents} {now.subagents === 1 ? 'subagente ativo' : 'subagentes ativos'}</small>}
      </div>
      {waitingLine.length > 0 && <section className="agent-queue nowheel nokey" aria-label="Fila"><small>Na fila · entra quando o turno acabar</small><ol>
        {waitingLine.map((message, index) => { if (message.id === editingId) return <QueuedEdit key={message.id} owner={name} save={saveEdit} undo={endEdit}/>
          const move = (step: -1 | 1) => () => run({ type: 'message.move', messageId: message.id, before: moveBefore(waitingLine, index, step) })
          return <Queued key={message.id} message={message} who={[who(message.origin ?? message.from, messageOrigin(message)), messageLabel(message)].filter(Boolean).join(' · ')} up={index > 0 ? move(-1) : undefined} down={index < waitingLine.length - 1 ? move(1) : undefined}
            edit={() => edit(message)} cancel={() => run({ type: 'message.cancel', messageId: message.id })}/> })}
      </ol></section>}
      {aside && <Aside key={aside} state={view.state} agent={aside} draw={row} ask={text => engine.aside(name, text)} close={() => run({ type: 'agent.remove', name: aside })}/>}
      {record?.held && <p className="agent-unapplied" role="status">Fila pausada<button onClick={() => run({ type: 'agent.resume', name })}>Retomar</button></p>}
      <Composer id={id} name={name} title={String(data.title)} record={record} commands={view.state.commands.get(name)} phase={phase} busy={busy} stoppable={stoppable} interrupt={interrupt} onSend={() => { following.current = true }}/>
      {config && <div className="agent-controls nokey"><AgentChoices config={config} models={view.state.models.get(config.adapter) ?? []} status={record?.status} terminal={terminal} set={setData}/></div>}
      {config && record && !record.removed && record.adapter !== config.adapter && busy && <p className="agent-unapplied" role="status">O CLI não pode ser trocado no meio de um turno: {config.adapter} entra quando o agente ficar livre.</p>}
      {config && unapplied(config, record) && (view.refused.has(name) || record?.busy) && <p className="agent-unapplied" role="status">{view.refused.has(name) ? `O motor recusou a mudança: ${view.refused.get(name)}` : unappliedPermission(config, record) ? 'A mudança aplica no fim deste turno. Até lá, a permissão antiga segue valendo para este agente; os agentes que ele invocou já obedecem à nova.' : 'A mudança aplica no fim deste turno.'}</p>}
      <Shield active={active}/></div>
    {(status.context || status.limits.length > 0 || status.cost) && <footer className="card-foot agent-status nodrag">
      {status.context && <span className={`agent-context${full ? ' high' : ''}`} title="Quanto da janela do modelo a conversa ocupa">Contexto {status.context.percent !== undefined && <i className="agent-bar" aria-hidden><b style={{ width: `${status.context.percent}%` }}/></i>}{status.context.text}{full && ' · perto do limite'}</span>}
      {status.context && <button title="Começa uma conversa nova neste card; a atual continua na lista" onClick={newConversation}>Nova conversa</button>}
      {status.limits.length > 0 && <span>{status.limits.map((limit, index) => <span key={limit.text} title={limit.title}>{index > 0 && ' · '}{limit.text}</span>)}</span>}
      {status.cost && <span title="Custo que o CLI informa para esta conversa. Se você usa uma assinatura, não é necessariamente uma cobrança à parte.">{status.cost}</span>}
    </footer>}
    </div>
  </div>
}
export function AgentNode({ id, data, selected }: NodeProps) {
  return <AgentBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected}/>
}
