import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { conversations, useCardConversations, useWorkspaceConversations, type ConversationView } from '../engine/conversations'
import { engine } from '../engine/client'
import { MAX_WORKSPACE_CONVERSATIONS } from '../../../packages/protocol/conversations'
import { ADAPTER_NAMES, CONVERSATION_STATES, atWork, begunAgents, closingText, conversationDetail, conversationTitle, historyOf, invokedCounts, neverUsed, waitingCards } from './conversations-view'
import { Modal } from './Modal'
import './conversations.css'

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
// busy while the empty ones are deleted.
const ALL = 'unused'
type Editing = { id: string; kind: 'rename' | 'attach' | 'delete'; value: string }

// Histórico de conversas (contrato 6.10): the project's conversations, the ones on no card first. cards: its agent
// cards. onShow: to the conversation's card, or to a new card when it is on none.
export function Conversations({ workspace, cards, onShow, onClose }: { workspace: string; cards: { id: string; title: string }[]; onShow(conversation: ConversationView): void; onClose(): void }) {
  const list = useWorkspaceConversations(workspace)
  const names = useMemo(() => new Set(list.map(each => each.engineAgent)), [list])
  const begunJson = useSyncExternalStore(engine.subscribe, () => JSON.stringify(begunAgents(engine.view().state, names)))
  const { cardless, unused, attached } = useMemo(() => historyOf(list, JSON.parse(begunJson) as string[]), [list, begunJson])
  // What is in a queue is known only with the engine up: until then the empty ones are not deleted all at once.
  const ready = useSyncExternalStore(engine.subscribe, () => engine.view().phase === 'ready'), waiting = waitingCards(list, cards)
  // As text: the engine's records are changed in place.
  const invokedJson = useSyncExternalStore(engine.subscribe, () => JSON.stringify(invokedCounts(engine.view().state, names)))
  const invoked = useMemo(() => JSON.parse(invokedJson) as Record<string, number>, [invokedJson])
  const [now, setNow] = useState(Date.now), [onCards, setOnCards] = useState(false), [onUnused, setOnUnused] = useState(false), [clearing, setClearing] = useState(false)
  const [editing, setEditing] = useState<Editing | null>(null), [busy, setBusy] = useState(''), [error, setError] = useState(''), [note, setNote] = useState('')
  useEffect(() => { engine.wake(); const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer) }, [])
  const act = async (id: string, action: () => Promise<unknown>, done = '') => {
    setBusy(id); setError(''); setNote('')
    try { await action(); setEditing(null); setNote(done) } catch (error) { setError(messageOf(error)) }
    setBusy('')
  }
  // The ones listed when the person confirmed, each looked at again right before: one that got a card, a name or a message
  // meanwhile stays.
  const clear = async (ids: string[]) => {
    setBusy(ALL); setError(''); setNote('')
    let gone = 0
    try {
      for (const id of ids) {
        const view = engine.view(), each = conversations.ofWorkspace(workspace).find(each => each.id === id)
        if (view.phase !== 'ready') throw new Error('O motor de agentes parou de responder.')
        if (!each || !neverUsed(each, begunAgents(view.state, new Set([each.engineAgent])))) continue
        await conversations.remove(id)
        gone++
      }
      setNote(gone === 1 ? '1 conversa nunca usada apagada.' : `${gone} conversas nunca usadas apagadas.`)
    } catch (error) { setError(`${messageOf(error)} Apagadas até aqui: ${gone}.`) }
    setClearing(false); setBusy('')
  }
  const edit = (next: Editing) => { setError(''); setNote(''); setEditing(next) }
  const row = (each: ConversationView) => {
    const [tone] = CONVERSATION_STATES[each.state], title = conversationTitle(each.title), off = busy === each.id || busy === ALL, card = cards.find(card => card.id === each.nodeId)
    const mine = editing?.id === each.id ? editing : null, value = (next: string) => setEditing(current => current && { ...current, value: next })
    const rename = () => void act(each.id, () => conversations.rename(each.id, mine?.value ?? ''))
    return <li key={each.id} aria-label={title}>
      <div className="conversation-head"><i className={`state-dot tone-${tone}${each.state === 'working' ? ' pulse' : ''}`} aria-hidden/><b title={title}>{title}</b></div>
      <small>{conversationDetail(each, invoked[each.engineAgent] ?? 0, now)}{card && ` · no card ${card.title}`}</small>
      {/* Enter and Esc in a field are the field's, not the dialog's. */}
      {mine?.kind === 'rename' ? <div className="conversation-actions">
        <input autoFocus aria-label={`Nome de ${title}`} value={mine.value} maxLength={200} placeholder="Vazio volta ao nome automático" onChange={event => value(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); rename() } else if (event.key === 'Escape') { event.stopPropagation(); setEditing(null) } }}/>
        <button type="button" disabled={off} onClick={rename}>Salvar</button><button type="button" disabled={off} onClick={() => setEditing(null)}>Cancelar</button>
      </div> : mine?.kind === 'attach' ? <div className="conversation-actions">
        <select autoFocus aria-label={`Card para ${title}`} value={mine.value} onChange={event => value(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setEditing(null) } }}>{cards.map(card => <option key={card.id} value={card.id}>{card.title}</option>)}</select>
        <button type="button" disabled={off} onClick={() => void act(each.id, () => conversations.move(each.id, mine.value), `“${title}” agora está no card ${cards.find(card => card.id === mine.value)?.title ?? ''}.`)}>Anexar</button><button type="button" disabled={off} onClick={() => setEditing(null)}>Cancelar</button>
      </div> : mine?.kind === 'delete' ? <div role="group" aria-label="Confirmar exclusão" className="modal-warning">
        <p>{atWork(each.state) && 'O trabalho em andamento será abandonado. '}A conversa some do staticCore e não dá para desfazer. O {ADAPTER_NAMES[each.adapter]} guarda o registro dele nos próprios arquivos, que não são apagados.</p>
        <div className="conversation-actions"><button type="button" autoFocus disabled={off} onClick={() => setEditing(null)}>Manter</button><button type="button" disabled={off} onClick={() => void act(each.id, () => conversations.remove(each.id), 'Conversa apagada.')}>Confirmar: apagar conversa</button></div>
      </div> : <div className="conversation-actions">
        <button type="button" disabled={off} onClick={() => onShow(each)}>{each.nodeId ? 'Ir para o card' : 'Abrir em card'}</button>
        {!each.nodeId && <button type="button" disabled={off || !cards.length} title={cards.length ? 'Põe a conversa num card de agente que já existe' : 'Nenhum card de agente neste workspace'} onClick={() => edit({ id: each.id, kind: 'attach', value: cards[0].id })}>Anexar a…</button>}
        {atWork(each.state) && <button type="button" disabled={off} title="Também para o que ela delegou" onClick={() => void act(each.id, () => conversations.interrupt(each.id))}>Parar</button>}
        <button type="button" disabled={off} onClick={() => edit({ id: each.id, kind: 'rename', value: each.title ?? '' })}>Renomear</button>
        <button type="button" disabled={off} onClick={() => edit({ id: each.id, kind: 'delete', value: '' })}>Apagar…</button>
      </div>}
    </li>
  }
  return <Modal label="Histórico de conversas" onClose={onClose} onSubmit={onClose}>
    {error && <p className="modal-error" role="alert">{error}</p>}
    {note && <p className="modal-note" role="status">{note}</p>}
    {list.length >= MAX_WORKSPACE_CONVERSATIONS && <p className="modal-warning" role="status">Este projeto chegou ao limite de {MAX_WORKSPACE_CONVERSATIONS} conversas.{waiting.length > 0 && ` Sem conversa até haver lugar: ${waiting.map(card => card.title).join(', ')}.`} Apague as que não usa mais.</p>}
    <div className="conversations">
      <section aria-label="Sem card"><h3>Sem card ({cardless.length})</h3>
        {cardless.length ? <ul>{cardless.map(row)}</ul> : <p className="modal-note">Nenhuma conversa fora dos cards. Ao fechar um card de agente, as conversas dele aparecem aqui.</p>}</section>
      {unused.length > 0 && <section aria-label="Nunca usadas"><h3><button type="button" aria-expanded={onUnused} onClick={() => { setOnUnused(value => !value); setClearing(false) }}>{onUnused ? '▾' : '▸'} Nunca usadas ({unused.length})</button></h3>
        {onUnused && <><p className="modal-note">Ficaram de cards fechados sem nenhuma mensagem. Contam para o limite do projeto: {list.length} de {MAX_WORKSPACE_CONVERSATIONS} conversas.</p>
          {clearing ? <div role="group" aria-label="Confirmar exclusão das nunca usadas" className="modal-warning"><p>{unused.length === 1 ? 'A conversa vazia some' : `As ${unused.length} conversas vazias somem`} do staticCore e não dá para desfazer.</p>
            <div className="conversation-actions"><button type="button" autoFocus disabled={busy === ALL} onClick={() => setClearing(false)}>Manter</button><button type="button" disabled={!!busy || !ready} onClick={() => void clear(unused.map(each => each.id))}>{busy === ALL ? 'Apagando…' : 'Confirmar: apagar nunca usadas'}</button></div></div>
            : <div className="conversation-actions"><button type="button" disabled={!!busy || !ready} title={ready ? undefined : 'Espere o motor de agentes: só ele sabe se alguma tem mensagem na fila'} onClick={() => { setError(''); setNote(''); setEditing(null); setClearing(true) }}>Apagar nunca usadas…</button></div>}
          <ul>{unused.map(row)}</ul></>}</section>}
      {attached.length > 0 && <section aria-label="Nos cards"><h3><button type="button" aria-expanded={onCards} onClick={() => setOnCards(value => !value)}>{onCards ? '▾' : '▸'} Nos cards ({attached.length})</button></h3>
        {onCards && <ul>{attached.map(row)}</ul>}</section>}
    </div>
    <div className="modal-actions"><button type="submit">Fechar</button></div>
  </Modal>
}

// Asked before closing an agent card with a conversation at work. close: the closing itself; one that fails leaves the
// card and says why here.
export function CloseAgentCard({ node, title, close, onClose }: { node: string; title: string; close(interrupt: boolean): Promise<void>; onClose(): void }) {
  const list = useCardConversations(node), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const run = async (interrupt: boolean) => {
    setBusy(true); setError('')
    try { await close(interrupt); onClose() } catch (error) { setError(`O card não foi fechado: ${messageOf(error)}`); setBusy(false) }
  }
  return <Modal label={`Fechar “${title}”?`} onClose={() => { if (!busy) onClose() }} onSubmit={() => {}}>
    {error && <p className="modal-error" role="alert">{error}</p>}
    <p className="modal-note conversations-closing">{closingText(list)}</p>
    <div className="modal-actions">
      <button type="button" disabled={busy} onClick={onClose}>Cancelar</button>
      <button type="button" disabled={busy} onClick={() => void run(true)}>Interromper e fechar</button>
      <button type="button" disabled={busy} onClick={() => void run(false)}>Fechar e deixar trabalhando</button>
    </div>
  </Modal>
}
