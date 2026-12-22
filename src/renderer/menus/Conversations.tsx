import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { conversations, useCardConversations, useWorkspaceConversations, type ConversationView } from '../engine/conversations'
import { engine } from '../engine/client'
import { ADAPTER_NAMES, CONVERSATION_STATES, atWork, closingText, conversationDetail, conversationTitle, historyOf, invokedCounts } from './conversations-view'
import { Modal } from './Modal'
import './conversations.css'

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
type Editing = { id: string; kind: 'rename' | 'attach' | 'delete'; value: string }

// Histórico de conversas (contrato 6.10): the project's conversations, the ones on no card first. cards: its agent
// cards. onShow: to the conversation's card, or to a new card when it is on none.
export function Conversations({ workspace, cards, onShow, onClose }: { workspace: string; cards: { id: string; title: string }[]; onShow(conversation: ConversationView): void; onClose(): void }) {
  const list = useWorkspaceConversations(workspace), { cardless, attached } = useMemo(() => historyOf(list), [list])
  const names = useMemo(() => new Set(list.map(each => each.engineAgent)), [list])
  // As text: the engine's records are changed in place.
  const invokedJson = useSyncExternalStore(engine.subscribe, () => JSON.stringify(invokedCounts(engine.view().state, names)))
  const invoked = useMemo(() => JSON.parse(invokedJson) as Record<string, number>, [invokedJson])
  const [now, setNow] = useState(Date.now), [onCards, setOnCards] = useState(false)
  const [editing, setEditing] = useState<Editing | null>(null), [busy, setBusy] = useState(''), [error, setError] = useState(''), [note, setNote] = useState('')
  useEffect(() => { engine.wake(); const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer) }, [])
  const act = async (id: string, action: () => Promise<unknown>, done = '') => {
    setBusy(id); setError(''); setNote('')
    try { await action(); setEditing(null); setNote(done) } catch (error) { setError(messageOf(error)) }
    setBusy('')
  }
  const edit = (next: Editing) => { setError(''); setNote(''); setEditing(next) }
  const row = (each: ConversationView) => {
    const [tone] = CONVERSATION_STATES[each.state], title = conversationTitle(each.title), off = busy === each.id, card = cards.find(card => card.id === each.nodeId)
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
    <div className="conversations">
      <section aria-label="Sem card"><h3>Sem card ({cardless.length})</h3>
        {cardless.length ? <ul>{cardless.map(row)}</ul> : <p className="modal-note">Nenhuma conversa fora dos cards. Ao fechar um card de agente, as conversas dele aparecem aqui.</p>}</section>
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
