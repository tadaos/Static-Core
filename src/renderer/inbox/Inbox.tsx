import { useEffect, useRef, useState } from 'react'
import { ago, type Reason } from './model'
import { clearItem, nextWaiting, useInbox } from './store'
import './inbox.css'

const REASONS: Record<Reason, { label: string; tone: string }> = { waiting: { label: 'Espera você', tone: 'warn' }, failed: { label: 'Falhou', tone: 'error' }, notice: { label: 'Aviso', tone: 'neutral' }, done: { label: 'Terminou', tone: 'ok' } }

// The topbar's inbox: its count, and the list over the canvas, open until the person closes it.
export function Inbox({ onReveal }: { onReveal(workspace: string, node: string | null, conversation?: string): void }) {
  const items = useInbox(), [open, setOpen] = useState(false), [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [open, items])
  // The command palette's: open the list with the keyboard in it, or go to the next request (the list when there is none).
  const panel = useRef<HTMLElement>(null), [called, setCalled] = useState(0)
  useEffect(() => { if (called) (panel.current?.querySelector<HTMLElement>('.inbox-item') ?? panel.current?.querySelector('button'))?.focus() }, [called])
  useEffect(() => {
    const show = () => { setOpen(true); setCalled(value => value + 1) }
    const next = () => { const card = nextWaiting(); if (card) onReveal(card.workspace, card.node, card.conversation.id); else show() }
    window.addEventListener('stcore:inbox', show); window.addEventListener('stcore:next-request', next)
    return () => { window.removeEventListener('stcore:inbox', show); window.removeEventListener('stcore:next-request', next) }
  })
  return <>
    <button className={`topbar-inbox${items.some(item => item.reason === 'waiting') ? ' waiting' : ''}`} aria-expanded={open} aria-label={`Caixa de entrada: ${items.length}`} title="Cards que precisam de você, em todos os projetos abertos" onClick={() => setOpen(value => !value)}>Entrada{items.length > 0 && <b>{items.length}</b>}</button>
    {open && <aside ref={panel} className="inbox" aria-label="Caixa de entrada" onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}>
      <header><b>Caixa de entrada</b><button aria-label="Fechar caixa de entrada" onClick={() => setOpen(false)}>×</button></header>
      {!items.length ? <p className="inbox-empty">Nada precisa de você agora.</p> : <ul>{items.map(item => <li key={item.id}>
        <button className="inbox-item" title={item.node ? 'Ir para o card' : item.conversation ? 'Abrir a conversa em um card novo' : 'Ir para o projeto'} onClick={() => { if (item.reason === 'done') clearItem(item); onReveal(item.workspace, item.node, item.conversation?.id) }}>
          <span className="inbox-head"><i className={`state-dot tone-${REASONS[item.reason].tone}`} aria-hidden/><b>{item.title}</b><small>{ago(now - item.at)}</small></span>
          <small>{item.workspaceName} · {REASONS[item.reason].label}{item.conversation?.title && item.conversation.title !== item.title && ` · ${item.conversation.title}`}</small>
          {item.place && <small className="inbox-place" title={item.cwd}>{item.place}</small>}
          {item.text && <span className="inbox-text">{item.text}</span>}
          {item.trello && <small>Trello: {item.trello}</small>}
        </button>
        <button className="inbox-clear" aria-label={`Concluir: ${item.title}, ${REASONS[item.reason].label}`} onClick={() => clearItem(item)}>Concluir</button>
      </li>)}</ul>}
    </aside>}
  </>
}
