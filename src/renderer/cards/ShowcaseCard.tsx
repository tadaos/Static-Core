import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useStore, type NodeProps } from '@xyflow/react'
import { SHOWCASE_COMMENT_CHARS, type ShowcaseItem, type ShowcaseItemRef, type ShowcaseState, type ShowcaseTargets, type ShowcaseViewBinding, type ShowcaseViewReservation } from '../../../packages/protocol/showcase'
import { api } from '../api'
import { CardTitle } from '../card-title'
import { useCardMenu } from '../menus/CardToolbar'
import type { MenuEntry } from '../menus/ContextMenu'
import { attachInTurn } from './attach-queue'
import { CardHeader, Context, Ports, Shield, useDropTarget, useVisible, type CardBodyProps } from './context'
import { renderNoteMarkdown } from './note-markdown'
import { KIND, answerLine, answerTarget, cleanComment, errorText, isPage, keptItem, neighborItem } from './showcase-state'

const ATTACH_TIMEOUT = 35000
const CLOSED = 'A vista deste item não abriu.'
// reloads: grows each time the item must be read again. missing: main said its file is gone.
type ViewProps = { item: ShowcaseItemRef; reloads: number }

function Failed({ text, retry }: { text: string; retry(): void }) {
  return <div className="showcase-empty" role="status"><p>{text}</p><button type="button" onClick={retry}>Tentar de novo</button></div>
}

// An html, image or media item: an isolated <webview> from main's reservation, attached in turn with the Portals' and
// the Arquivos' (attach-queue). A new reservation only when there is no view to reload.
function PageView({ item, reloads, missing, active, html }: ViewProps & { missing: boolean; active: boolean; html: boolean }) {
  const { workspaceId, nodeId, itemId } = item
  const [reservation, setReservation] = useState<ShowcaseViewReservation | null>(null)
  const [problem, setProblem] = useState<string | null>(null), [attempt, setAttempt] = useState(0)
  const binding = useRef<ShowcaseViewBinding | null>(null), ready = useRef(false), attached = useRef<(() => void) | null>(null)
  const retry = () => setAttempt(value => value + 1)
  useEffect(() => {
    let alive = true, mine: ShowcaseViewBinding | null = null
    const end = (text: string) => { attached.current?.(); attached.current = null; binding.current = null; ready.current = false; setReservation(null); setProblem(text) }
    setProblem(null)
    const off = api.onShowcaseViewEvent(({ binding: from, event }) => {
      if (!mine || from.viewId !== mine.viewId || from.generation !== mine.generation) return
      if (event.type === 'ready') ready.current = true
      else end(event.code === 'renderer_gone' ? 'A página deste item parou de responder.' : CLOSED)
    })
    void attachInTurn(async () => {
      if (!alive) return
      const result = await api.showcaseReserveView({ workspaceId, nodeId, itemId })
      mine = result.binding
      if (!alive) { await api.showcaseReleaseView(mine).catch(() => {}); return }
      binding.current = mine
      // The next card's attach waits for this element's did-attach, or for this view's end.
      const done = new Promise<boolean>(resolve => { attached.current = () => resolve(true); setTimeout(() => resolve(false), ATTACH_TIMEOUT) })
      setReservation(result)
      if (!await done && alive) { await api.showcaseReleaseView(mine).catch(() => {}); if (alive) end(CLOSED) }
    }).catch(error => { if (alive) end(errorText(error, CLOSED)) })
    return () => {
      alive = false; off(); attached.current?.(); attached.current = null
      binding.current = null; ready.current = false; setReservation(null)
      if (mine) void api.showcaseReleaseView(mine).catch(() => {})
    }
  }, [workspaceId, nodeId, itemId, attempt])
  // The same view with the file as it is now (it keeps its place on the page), or a new one. With the file gone a new
  // one says so; reloading would leave a blank page.
  const seen = useRef(reloads)
  useEffect(() => {
    if (seen.current === reloads) return
    seen.current = reloads
    if (!binding.current || !ready.current || missing) return retry()
    void api.showcaseReloadView(binding.current).catch(retry)
  }, [reloads])
  const view = useRef<HTMLWebViewElement>(null)
  useEffect(() => {
    const element = view.current
    if (!element) return
    const done = () => { attached.current?.(); attached.current = null }
    element.addEventListener('did-attach', done)
    return () => element.removeEventListener('did-attach', done)
  }, [reservation])
  useEffect(() => { if (!active) view.current?.blur() }, [active])
  if (problem) return <Failed text={problem} retry={retry}/>
  if (!reservation) return <p className="showcase-empty">Abrindo…</p>
  return <webview key={reservation.binding.viewId} ref={view} className={`showcase-view${html ? ' html' : ''}`} partition={reservation.partition} src={reservation.src}/>
}

// A markdown or text item: text from main, drawn here. Markdown by the notes' reader, with nothing to click.
function TextView({ item, reloads, markdown }: ViewProps & { markdown: boolean }) {
  const { workspaceId, nodeId, itemId } = item
  const [text, setText] = useState<string | null>(null), [problem, setProblem] = useState<string | null>(null), [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let alive = true
    void api.showcaseReadText({ workspaceId, nodeId, itemId }).then(next => { if (alive) { setText(next); setProblem(null) } }, error => { if (alive) setProblem(errorText(error, 'Não foi possível ler este item.')) })
    return () => { alive = false }
  }, [workspaceId, nodeId, itemId, reloads, attempt])
  const drawn = useMemo(() => markdown && text ? renderNoteMarkdown(text) : null, [markdown, text])
  if (problem) return <Failed text={problem} retry={() => setAttempt(value => value + 1)}/>
  if (text === null) return <p className="showcase-empty">Abrindo…</p>
  if (!text.trim()) return <p className="showcase-empty">O arquivo está vazio.</p>
  return markdown ? <div className="note-md showcase-md" tabIndex={0} aria-label="Markdown (leitura)">{drawn}</div> : <pre className="showcase-text" tabIndex={0} aria-label="Texto (leitura)">{text}</pre>
}

// A Vitrine card (contrato 6.11): files an agent shows the person, one on screen at a time. Its items are main's and only
// ids go there; the person switches between them, chooses one and comments, and that goes to a linked agent.
export function ShowcaseBody({ id, data, dropTarget, ports, active = true }: CardBodyProps) {
  const context = useContext(Context), workspaceId = context.workspace, title = String(data.title)
  const ref = { workspaceId, nodeId: id }
  const [state, setState] = useState<ShowcaseState | null | undefined>(undefined)
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => {
    let alive = true, newest = 0
    const accept = (next: ShowcaseState) => {
      if (!alive || next.workspaceId !== workspaceId || next.nodeId !== id || next.seq <= newest) return
      newest = next.seq; setState(next); setPicked(current => keptItem(next.items, current, next.shown))
    }
    // Subscribed before asking, so a change in between is not lost (the larger seq wins).
    const off = api.onShowcaseChanged(accept)
    void api.showcaseState({ workspaceId, nodeId: id }).then(current => { if (current) accept(current); else if (alive && !newest) setState(null) }, () => { if (alive && !newest) setState(null) })
    return () => { alive = false; off() }
  }, [workspaceId, id])
  const items = state?.items ?? [], at = items.findIndex(item => item.id === picked), item: ShowcaseItem | undefined = items[at]
  const go = (next: string | null) => { if (next) setPicked(next) }

  // Main watches the file of the item on screen: none with the project hidden, the card off the grid or unmounted. What
  // changed meanwhile is not told, so a card back on screen reads its item again (a media file would start over).
  const [reloads, setReloads] = useState(0), [missing, setMissing] = useState<string | null>(null)
  const visible = useVisible(id), hidden = useRef(false), itemId = item?.id, media = item?.kind === 'media'
  useEffect(() => {
    if (!itemId || !visible) return
    void api.showcaseShown({ workspaceId, nodeId: id, itemId }).catch(() => {})
    return () => { void api.showcaseShown({ workspaceId, nodeId: id, itemId: null }).catch(() => {}) }
  }, [workspaceId, id, itemId, visible])
  useEffect(() => {
    if (!visible) { hidden.current = true; return }
    if (hidden.current && !media) setReloads(value => value + 1)
    hidden.current = false
  }, [visible])
  const shown = useRef(itemId)
  shown.current = itemId
  useEffect(() => api.onShowcaseItemChanged(change => {
    if (change.workspaceId !== workspaceId || change.nodeId !== id || change.itemId !== shown.current) return
    setMissing(change.missing ? change.itemId : null)
    if (!change.missing) setReloads(value => value + 1)
  }), [workspaceId, id])
  useEffect(() => setMissing(null), [itemId])

  // Active, the card has the keys: ← and → go through the items. The focus goes into its body, unless the click went to a
  // control of the card (on the canvas's own node the arrows would move the card).
  const body = useRef<HTMLDivElement>(null), strip = useRef<HTMLDivElement>(null)
  useEffect(() => { if (active && !body.current?.closest('.card')?.contains(document.activeElement)) body.current?.focus({ preventScroll: true }) }, [active])
  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : null, target = event.target as HTMLElement
    // A menu of the card is drawn outside it, but its keys come through here too.
    if (!step || !active || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !event.currentTarget.contains(target) || target.closest('input, textarea, select')) return
    event.preventDefault(); event.stopPropagation()
    go(neighborItem(items, picked, step))
  }
  // The current item's button in view in the strip, by the strip's own scroll (scrollIntoView would move the canvas).
  useEffect(() => {
    const box = strip.current, button = box?.querySelector<HTMLElement>('[aria-current]')
    if (!box || !button) return
    const left = button.offsetLeft - box.offsetLeft
    if (left < box.scrollLeft) box.scrollLeft = left
    else if (left + button.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = left + button.offsetWidth - box.clientWidth
  }, [picked, state])

  // The linked agents, asked again when the card's edges (or the names at their ends) change, once main has that layout.
  const linked = useStore(store => store.edges.flatMap(edge => {
    const other = edge.source === id ? edge.target : edge.target === id ? edge.source : null
    return other ? [`${other}:${String(store.nodeLookup.get(other)?.data.title)}`] : []
  }).sort().join('\n'))
  const [targets, setTargets] = useState<ShowcaseTargets | null>(null), [target, setTarget] = useState<string | null>(null)
  const asked = useRef(0)
  const askTargets = async () => {
    const mine = ++asked.current
    await context.settled?.()
    const next = await api.showcaseTargets({ workspaceId, nodeId: id }).catch(() => ({ targets: [], preferred: null }))
    if (mine === asked.current) setTargets(next)
  }
  useEffect(() => { void askTargets() }, [workspaceId, id, linked, active, state?.seq])

  // The person's answer: one at a time (two calls are two messages), the comment kept until it got there.
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false), sending = useRef(false)
  const [answer, setAnswer] = useState<{ tone: string; text: string } | null>(null)
  const draft = item ? drafts[item.id] ?? '' : '', comment = cleanComment(draft), to = targets && answerTarget(targets, target)
  const send = async (choose: boolean) => {
    if (!item || !to || sending.current || (!choose && !comment)) return
    sending.current = true; setBusy(true); setAnswer(null)
    try {
      const result = await api.showcaseFeedback({ ...ref, itemId: item.id, choose, comment, target: to.nodeId })
      setAnswer(answerLine(result, choose, item.title, to.name))
      if (result.status === 'delivered') setDrafts(current => current[item.id] === draft ? { ...current, [item.id]: '' } : current)
    } catch (error) { setAnswer({ tone: 'error', text: errorText(error, 'Não foi possível enviar. Tente de novo.') }); void askTargets() }
    finally { sending.current = false; setBusy(false) }
  }

  const [renaming, setRenaming] = useState(false)
  const entries = (each: ShowcaseItem | undefined): MenuEntry[] => each ? [{ label: 'Mostrar na pasta', hint: each.path, onSelect: () => void api.showcaseShowInFolder({ ...ref, itemId: each.id }).catch(error => context.error(`${each.title}: ${errorText(error, 'não foi possível abrir a pasta.')}`)) }] : []
  const end = { label: 'Remover' as const, confirm: true, run: () => void removeShowcase(workspaceId, id).then(() => context.remove(id)).catch(error => context.error(String(error))) }
  // Main leaves out a copy the renderer makes: no Duplicar.
  const menu = useCardMenu({ id, title, active, end, onRename: () => setRenaming(true), duplicable: false, own: () => entries(item) })
  const chosen = item !== undefined && state?.chosen === item.id
  return <article className={`card showcase${dropTarget ? ' drop-target' : ''}`} onKeyDown={onKeyDown} onContextMenu={event => menu.show(event, entries(item))}>
    {menu.element}
    <CardHeader id={id} title={title} actions={menu.actions}><span className="card-icon" aria-hidden>▦</span><CardTitle title={title} editing={renaming} onEditing={setRenaming} onRename={next => context.rename(id, next)}/>
      <small className="card-state"><i className={`state-dot tone-${state === undefined ? 'progress' : missing ? 'warn' : state ? 'ok' : 'muted'}`} aria-hidden/>{state === undefined ? 'abrindo' : items.length === 1 ? '1 item' : `${items.length} itens`}</small></CardHeader>
    {item && <div className="showcase-bar nodrag nokey" role="toolbar" aria-label={`Itens de ${title}`}>
      <button type="button" aria-label="Item anterior" title="Item anterior (←)" disabled={at === 0} onClick={() => go(neighborItem(items, picked, -1))}>‹</button>
      <div ref={strip} className="showcase-items nowheel">{items.map(each => <button key={each.id} type="button" aria-current={each === item || undefined} title={`${KIND[each.kind].name} · ${each.path}`}
        onClick={() => setPicked(each.id)} onContextMenu={event => menu.show(event, entries(each))}>
        <span aria-hidden>{KIND[each.kind].glyph}</span><span className="showcase-item-title">{each.title}</span>{state?.chosen === each.id && <span className="showcase-chosen" role="img" aria-label="escolhido">✓</span>}</button>)}</div>
      <button type="button" aria-label="Próximo item" title="Próximo item (→)" disabled={at === items.length - 1} onClick={() => go(neighborItem(items, picked, 1))}>›</button>
      <small className="showcase-count">{at + 1}/{items.length}</small>
      <button type="button" title="Mostra o arquivo como está agora" onClick={() => setReloads(value => value + 1)}>Recarregar</button>
    </div>}
    {item?.note && <p className="showcase-note">{item.note}</p>}
    {item && missing === item.id && <p className="card-hint" role="status">O arquivo deste item sumiu do disco. O que aparece é o que já estava aberto; se ele voltar, a vitrine recarrega.</p>}
    {ports}<div ref={body} className="card-body nodrag nowheel nokey" tabIndex={-1}>
      {item ? isPage(item.kind)
        ? <PageView key={item.id} item={{ ...ref, itemId: item.id }} reloads={reloads} missing={missing === item.id} active={active} html={item.kind === 'html'}/>
        : <TextView key={item.id} item={{ ...ref, itemId: item.id }} reloads={reloads} markdown={item.kind === 'markdown'}/>
        : <p className="showcase-empty">{state === undefined ? 'Abrindo a vitrine…' : state ? 'Nada na vitrine ainda. O que o agente mostrar aparece aqui.' : 'Os itens desta vitrine não estão mais disponíveis. Remova o card.'}</p>}
      <Shield active={active}/>
    </div>
    {item && targets && <footer className="showcase-answer nodrag nokey">
      {targets.targets.length === 0
        ? <p>Ligue um card de agente a esta vitrine para escolher e comentar.</p>
        : <>
          {targets.targets.length > 1 && <label>Responder a<select value={to?.nodeId ?? ''} onChange={event => setTarget(event.target.value)}>
            {!to && <option value="" disabled>Escolha o agente</option>}
            {targets.targets.map(each => <option key={each.nodeId} value={each.nodeId}>{each.name}</option>)}</select></label>}
          <div className="showcase-answer-row">
            <button type="button" className={chosen ? 'chosen' : 'primary'} disabled={busy || !to} title={chosen ? 'Já é a sua escolha; clique para avisar o agente de novo' : 'Marca este item e avisa o agente, com o comentário se houver'}
              onClick={event => { if (event.detail < 2) void send(true) }}>{chosen ? 'Escolhida ✓' : 'Escolher esta'}</button>
            <textarea aria-label="Comentário sobre este item" placeholder={`Comentário para ${to?.name ?? 'o agente'}`} rows={1} maxLength={SHOWCASE_COMMENT_CHARS} value={draft} onChange={event => setDrafts({ ...drafts, [item.id]: event.target.value })}
              onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(false) } }}/>
            <button type="button" disabled={busy || !to || !comment} title="Envia só o comentário (Enter; Shift+Enter quebra a linha)" onClick={() => void send(false)}>Enviar</button>
          </div></>}
      {(busy || answer) && <p className={busy ? 'tone-progress' : `tone-${answer!.tone}`} role="status">{busy ? 'Enviando… Se o agente estiver parado, pode levar uns 30 segundos.' : answer!.text}</p>}
    </footer>}
  </article>
}
// Main ends the card's view and drops its items; one it no longer has is only a card to take off the canvas.
export const removeShowcase = (workspaceId: string, nodeId: string) => api.showcaseRemove({ workspaceId, nodeId }).catch(error => { if (!String(error).includes('showcase_not_found')) throw error })
export function ShowcaseNode({ id, data, selected }: NodeProps) {
  return <ShowcaseBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected}/>
}
