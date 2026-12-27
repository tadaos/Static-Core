import { useContext, useEffect, useRef, useState } from 'react'
import type { NodeProps } from '@xyflow/react'
import type { FileAgentRequestEntry, FileAgentRequestState, FileComment, FileSelectionInput, FileState, FileViewBinding, FileViewCommand, FileViewEvent, FileViewReservation } from '../../../packages/protocol/file'
import { stepZoom } from '../../file-viewer/layout'
import { api } from '../api'
import { CardTitle } from '../card-title'
import { useCardMenu } from '../menus/CardToolbar'
import type { MenuEntry } from '../menus/ContextMenu'
import { attachInTurn } from './attach-queue'
import { CardHeader, Context, Ports, Shield, useDropTarget, type CardBodyProps } from './context'
import { ACTION_LABEL, BLOCKED, actionLabel, statusRow, formatNotice, newerState, nodeFormat, previewKey, previewProblem, proposalError, proposalTitle, proposalView, revisionLabel, shownProposal, stepMatch, unitName, unitStep, zoomLabel, type FileAction, type PreviewError, type ProposalAction, type ProposalResult, type ProposalView } from './file-state'
import { FileProposals } from './FileProposals'
import { FileComments } from './FileComments'
import { FileAsk } from './FileAsk'
import { anchorTarget, freshSnapshot, requestLine, selectionAnchor, shownRequest, sortComments, untilReady, type AnchorTarget, type Selected } from './file-notes'

const clean = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const ATTACH_TIMEOUT = 35000
type Results = Extract<FileViewEvent, { type: 'searchResults' }>

// A File card (plano-arquivos, F1; contrato 6.6): a PDF or TXT of the machine, shown read-only from the snapshot main
// captured. The file is main's: its path never reaches the renderer, the card only names it and asks main to refresh,
// open it in its application, reveal it or locate it again. The preview is an isolated <webview> without preload,
// attached like the Portal (one at a time in the window) from a reservation of the current revision; a new revision,
// a dead preview or Recarregar prévia take a new reservation. Zoom, search and page are this card's: they go to the
// page as commands through main, and the page answers with events (page/total, results, selection).
export function FileBody({ id, data, dropTarget, ports, active = true }: CardBodyProps) {
  const context = useContext(Context)
  const workspaceId = context.workspace
  const ref = { workspaceId, nodeId: id }
  const [state, setState] = useState<FileState | null>(null)
  const known = useRef<FileState | null>(null)
  useEffect(() => {
    known.current = null
    const accept = (event: FileState) => {
      if (event.workspaceId !== workspaceId || event.nodeId !== id || !newerState(event, known.current)) return
      known.current = event; setState(event)
    }
    // Subscribed before asking, so an event in between is not lost (the larger seq wins).
    const off = api.onFileChanged(accept)
    void context.settled?.().then(() => api.fileState({ workspaceId, nodeId: id })).then(current => { if (current) accept(current) }, () => {})
    return off
  }, [workspaceId, id])
  const fileFormat = state?.format ?? nodeFormat(data.format)
  const hash = state?.revision?.hash ?? null
  // A file main refused to preview (old format, macros, password, Office protection: F3) gets no view at all.
  const blocked = !!state && BLOCKED.has(state.status)
  // F4: the pending proposals (main's list, in publishing order) and which source the preview shows: the original or
  // one of them, each through its own reservation of the same isolated preview.
  const proposals = state?.proposals ?? []
  const views = proposals.map(proposalView)
  const [picked, setPicked] = useState<string | null>(null)
  const shown = proposals.find(item => item.id === shownProposal(picked, views)) ?? null
  const viewHash = shown ? shown.hash : blocked ? null : hash
  // The bar, the notices and the units follow what the preview shows.
  const format = shown?.format ?? fileFormat
  const key = previewKey(viewHash, format, shown?.id ?? null)

  // The preview's reservation, one per mounted revision and format; replaced when either changes or on reload.
  const [reservation, setReservation] = useState<FileViewReservation | null>(null)
  const binding = useRef<FileViewBinding | null>(null)
  const attached = useRef<(() => void) | null>(null)
  const [attempt, setAttempt] = useState(0), [stalled, setStalled] = useState(false)
  const [ready, setReady] = useState(false), [problem, setProblem] = useState<PreviewError | null>(null)
  useEffect(() => {
    if (!key || !viewHash) return
    let alive = true, mine: FileViewBinding | null = null
    const proposalId = shown?.id
    setStalled(false); setProblem(null); setReady(false)
    void attachInTurn(async () => {
      if (!alive) return
      const result = await api.fileReserveView({ workspaceId, nodeId: id, revision: viewHash, ...(proposalId ? { proposalId } : {}) })
      mine = result.binding
      if (!alive) { await api.fileReleaseView(result.binding).catch(() => {}); return }
      binding.current = result.binding
      // The next card's attach waits for this element's did-attach (or the timeout, after which this one is released).
      const done = new Promise<boolean>(resolve => { attached.current = () => resolve(true); setTimeout(() => resolve(false), ATTACH_TIMEOUT) })
      setReservation(result)
      if (!await done && alive) { await api.fileReleaseView(result.binding).catch(() => {}); if (alive) { binding.current = null; setReservation(null); setStalled(true) } }
    }).catch(error => { if (alive) context.error(clean(error)) })
    return () => {
      alive = false; attached.current?.(); attached.current = null
      if (binding.current === mine) binding.current = null
      setReservation(null)
      if (mine) void api.fileReleaseView(mine).catch(() => {})
    }
  }, [workspaceId, id, key, attempt])
  const reload = () => setAttempt(value => value + 1)

  // The page's side: zoom, search and position. Commands to a stale view mean a new reservation.
  const [scale, setScale] = useState(1)
  const [query, setQuery] = useState(''), [results, setResults] = useState<Results | null>(null), [showResults, setShowResults] = useState(false)
  const [position, setPosition] = useState<{ page: number; total: number } | null>(null), [typedPage, setTypedPage] = useState<string | null>(null)
  const [selected, setSelected] = useState<Selected | null>(null)
  // Fitted to the width until the reader picks a zoom (the page refits on every resize while fitted); the scale shown
  // is the one the page reports.
  const [fitting, setFitting] = useState(true)
  const [noText, setNoText] = useState(false)
  const [hit, setHit] = useState(-1)
  const searched = useRef('')
  const command = (next: FileViewCommand) => {
    const current = binding.current
    if (!current) return
    void api.fileViewCommand({ binding: current, command: next }).catch(error => { if (/file_stale_view/.test(clean(error))) reload() })
  }
  // TXT (F3): long lines wrap by default; "Quebrar linhas" turns it off for this card while it is mounted.
  const [wrap, setWrap] = useState(true)
  const sent = useRef({ scale: 1, query: '', fitting: true, wrap: true }); sent.current = { scale, query, fitting, wrap }
  useEffect(() => api.onFileViewEvent(({ binding: from, event }) => {
    const current = binding.current
    if (!current || from.viewId !== current.viewId || from.generation !== current.generation) return
    if (event.type === 'ready') {
      setReady(true); setProblem(null)
      // A new page opens fitted with no search: it gets this card's zoom and search.
      if (!sent.current.wrap) command({ type: 'wrap', on: false })
      command(sent.current.fitting ? { type: 'fit' } : { type: 'zoom', scale: sent.current.scale })
      if (sent.current.query.trim()) { searched.current = sent.current.query; command({ type: 'search', query: sent.current.query }) }
      // F5: a note clicked while a proposal was shown goes to its place once the original is back.
      const target = pendingTarget.current
      pendingTarget.current = null
      if (target && !binding.current?.proposalId) goToTarget(target)
      // F6: a changed cell clicked in a proposal's list goes to its place once that proposal is in the preview.
      const cell = pendingCell.current
      if (cell && binding.current?.proposalId === cell.proposal) { pendingCell.current = null; goToTarget(cell) }
    } else if (event.type === 'error') setProblem(event.code)
    else if (event.type === 'pages') setPosition({ page: event.page, total: event.total })
    else if (event.type === 'searchResults') { setResults(event); setHit(event.matches.length ? 0 : -1) }
    // An XLSX selection is a cell, even an empty one (F6).
    else if (event.type === 'selection') setSelected(event.text || event.cell ? { text: event.text, page: event.page, ...(event.cell ? { cell: event.cell, sheet: event.sheet } : {}) } : null)
    else if (event.type === 'zoom') setScale(event.scale)
    else if (event.type === 'noText') setNoText(true)
  }), [])
  useEffect(() => { setResults(null); setPosition(null); setSelected(null); setNoText(false); setHit(-1) }, [reservation?.binding.viewId])
  // The webview's element tells when it attached: the next card may then attach its own.
  const view = useRef<HTMLWebViewElement>(null)
  useEffect(() => {
    const element = view.current
    if (!element) return
    const done = () => { attached.current?.(); attached.current = null }
    element.addEventListener('did-attach', done)
    return () => element.removeEventListener('did-attach', done)
  }, [reservation])
  useEffect(() => { if (!active) view.current?.blur() }, [active])

  const zoom = (next: number) => { setFitting(false); setScale(next); command({ type: 'zoom', scale: next }) }
  const fit = () => { setFitting(true); command({ type: 'fit' }) }
  const searchTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const search = (text: string, now = false) => {
    setQuery(text)
    clearTimeout(searchTimer.current)
    if (!text.trim()) { setResults(null); setShowResults(false); setHit(-1) }
    searchTimer.current = setTimeout(() => { searched.current = text; command({ type: 'search', query: text.slice(0, 512) }) }, now ? 0 : 300)
  }
  const goTo = (page: number) => { if (Number.isInteger(page) && page >= 1) command({ type: 'goTo', page: position ? Math.min(page, position.total) : page }) }
  // A hit of the list (its index in the page's results): the page scrolls to it and marks it as the current one.
  const goToMatch = (index: number) => {
    const match = results?.matches[index]
    if (!match) return
    setHit(index); command({ type: 'goTo', page: match.page, match: index })
  }
  // Enter searches what was typed; on the same text it goes to the next hit (Shift+Enter, the previous one).
  const enter = (back: boolean) => {
    if (query !== searched.current || !results) return search(query, true)
    if (results.matches.length) goToMatch(stepMatch(hit, results.matches.length, back ? -1 : 1))
  }

  const fail = (error: unknown) => context.error(clean(error))
  const act = (action: FileAction | 'reload') => {
    if (action === 'reload') return reload()
    const run = { refresh: api.fileRefresh, locate: api.fileLocate, openExternal: api.fileOpenExternal, showInFolder: api.fileShowInFolder }[action]
    void (run(ref) as Promise<unknown>).catch(fail)
  }
  // F4: the proposal's actions. A saved copy leaves its receipt: the card offers to follow the new file (main checks the
  // receipt against the card and the saved file).
  const [saved, setSaved] = useState<{ receipt: string; name: string } | null>(null)
  const actOnProposal = async (action: ProposalAction, proposal: ProposalView): Promise<ProposalResult | null> => {
    const input = { ...ref, proposalId: proposal.id }
    if (action === 'save') {
      const result = await api.fileProposalSave(input)
      if (!result) return null
      setSaved(result)
      return { ok: true, name: result.name }
    }
    await (action === 'open' ? api.fileProposalOpen(input) : api.fileProposalDiscard(input))
    return { ok: true }
  }
  const follow = () => {
    if (!saved) return
    void api.fileProposalFollowCopy({ ...ref, receipt: saved.receipt }).then(() => setSaved(null), fail)
  }
  // F5 · Observações (contrato 6.6, F5): main's list for this card, read again on each change event; a reply older than
  // the newest event is dropped. Notes and requests anchor to the original's preview only (a proposal has its own
  // revision): the selection there, else the unit on screen.
  const [comments, setComments] = useState<FileComment[]>([])
  const [panel, setPanel] = useState<'comments' | 'ask' | null>(null)
  // Closing a panel (✕, Esc, a request sent) gives the focus back to its button in the bar, never to the page's body.
  const toggles = { comments: useRef<HTMLButtonElement>(null), ask: useRef<HTMLButtonElement>(null) }
  const closePanel = (which: 'comments' | 'ask') => { setPanel(null); requestAnimationFrame(() => toggles[which].current?.focus()) }
  useEffect(() => {
    let alive = true, newest = 0
    const load = () => void api.fileComments({ workspaceId, nodeId: id }).then(snapshot => {
      if (alive && freshSnapshot(snapshot.seq, newest)) setComments(sortComments(snapshot.comments))
    }, () => {})
    const off = api.onFileCommentsChanged(change => {
      if (change.workspaceId !== workspaceId || change.nodeId !== id) return
      newest = Math.max(newest, change.seq); load()
    })
    void context.settled?.().then(load)
    return () => { alive = false; off() }
  }, [workspaceId, id])
  const original = !shown && !blocked ? hash : null
  const anchorHere = selectionAnchor(fileFormat, original, shown ? null : selected, shown ? null : position?.page ?? null)
  const unitHere = selectionAnchor(fileFormat, original, null, shown ? null : selected?.page ?? position?.page ?? null, true)
  const anchorBlocked = shown ? 'Volte ao Original para anotar: a proposta tem revisão própria.' : !original ? 'Sem prévia do arquivo para anotar.'
    : fileFormat === 'xlsx' && !anchorHere ? 'Clique numa célula da grade para anotar nela.' : null
  const pendingTarget = useRef<AnchorTarget>(null)
  const pendingCell = useRef<{ proposal: string; sheet: string; cell: string } | null>(null)
  const goToTarget = (target: AnchorTarget) => {
    if (!target) return
    if ('cell' in target) command({ type: 'goTo', page: 1, cell: target.cell, sheet: target.sheet })
    else if ('page' in target) command({ type: 'goTo', page: target.page })
    else { setQuery(target.search); searched.current = target.search; command({ type: 'search', query: target.search }) }
  }
  const openComment = (comment: FileComment) => {
    const target = anchorTarget(comment.anchor, fileFormat)
    if (shown) { pendingTarget.current = target; setPicked(null) } else goToTarget(target)
  }
  const createComment = async (selection: FileSelectionInput, text: string) => {
    const commentId = crypto.randomUUID()
    await untilReady(() => api.fileCommentCreate({ ...ref, ...selection, id: commentId, text }))
  }
  // F5 · Pedir ao agente, with F6's list and event: main's requests of this card, read again on each change event
  // (subscribed first; a reply to an older read is dropped). The band shows the request just sent, or after a remount
  // the newest one still open or recent (shownRequest).
  const [requests, setRequests] = useState<FileAgentRequestEntry[]>([])
  const [followed, setFollowed] = useState<{ state: FileAgentRequestState; agent: string } | null>(null)
  const [closedRequests, setClosedRequests] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    let alive = true, asked = 0
    const load = () => {
      const mine = ++asked
      void api.fileAgentRequests({ workspaceId, nodeId: id }).then(list => { if (alive && mine === asked) setRequests(list) }, () => {})
    }
    const off = api.onFileAgentRequestChanged(change => { if (change.workspaceId === workspaceId && change.nodeId === id) load() })
    void context.settled?.().then(load)
    return () => { alive = false; off() }
  }, [workspaceId, id])
  // Until main's list has it, the request just sent shows as send() answered.
  const pending = followed && !requests.some(entry => entry.requestId === followed.state.requestId) ? followed : null
  const listed = pending ? null : shownRequest(requests, followed?.state.requestId ?? null, closedRequests, Date.now())
  const request = pending ? (closedRequests.has(pending.state.requestId) ? null : pending) : listed ? { state: listed as FileAgentRequestState, agent: listed.agent } : null
  const closeRequest = (requestId: string) => setClosedRequests(current => new Set(current).add(requestId))
  const line = request ? requestLine(request.state, request.agent) : null
  const end = { label: 'Remover' as const, confirm: true, run: () => void api.fileRemove(ref).then(() => context.remove(id), fail) }
  const [renaming, setRenaming] = useState(false)
  const menu = useCardMenu({ id, title: String(data.title), active, end, onRename: () => setRenaming(true), duplicable: false, own: () => entries })
  const entries: MenuEntry[] = (['refresh', 'openExternal', 'showInFolder', 'locate'] as const).map(action => ({ label: actionLabel(action, fileFormat), onSelect: () => act(action) }))

  const status = state ? statusRow(state.status, fileFormat) : null
  const tone = !state ? 'progress' : problem && previewProblem(problem, format).action === 'openExternal' ? 'error' : status!.tone
  const preview = problem ? previewProblem(problem, format) : null
  const unit = unitName(format)
  const notice = formatNotice(format)
  const toggleWrap = () => { const next = !wrap; setWrap(next); command({ type: 'wrap', on: next }) }
  return <article className={`card file${dropTarget ? ' drop-target' : ''}`} onContextMenu={event => menu.show(event, entries)}>
    {menu.element}
    <CardHeader id={id} title={String(data.title)} actions={menu.actions}><span className="card-icon" aria-hidden>▤</span><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/>
      <small className="card-state file-status" title={state?.name}><i className={`state-dot tone-${tone}`} aria-hidden/>{state ? status!.word : 'abrindo'}</small></CardHeader>
    <div className="file-bar nodrag nokey" role="toolbar" aria-label={`Prévia de ${String(data.title)}`}>
      <span className="file-group">
        <button type="button" aria-label="Diminuir zoom" title="Diminuir zoom" disabled={!ready} onClick={() => zoom(stepZoom(scale, -1))}>−</button>
        <button type="button" className="file-zoom" aria-label="Zoom 100%" title="Voltar a 100%" disabled={!ready} onClick={() => zoom(1)}>{zoomLabel(scale)}</button>
        <button type="button" aria-label="Aumentar zoom" title="Aumentar zoom" disabled={!ready} onClick={() => zoom(stepZoom(scale, 1))}>+</button>
        <button type="button" className={`file-fit${fitting ? ' on' : ''}`} aria-label="Ajustar à largura" aria-pressed={fitting} title="Ajustar à largura (acompanha o tamanho do card)" disabled={!ready} onClick={fit}>↔</button>
        {format === 'txt' && <button type="button" className={`file-wrap${wrap ? ' on' : ''}`} aria-pressed={wrap} title="Quebrar linhas longas na largura do card (os números de linha continuam os do arquivo)" disabled={!ready} onClick={toggleWrap}>Quebrar linhas</button>}
      </span>
      <span className="file-group">
        <button type="button" aria-label={unitStep(format, -1)} disabled={!ready || !position || position.page <= 1} onClick={() => position && goTo(position.page - 1)}>‹</button>
        <input className="file-page" aria-label={unit} disabled={!ready} inputMode="numeric" value={typedPage ?? String(position?.page ?? '')}
          onChange={event => setTypedPage(event.target.value.replace(/\D/g, ''))} onBlur={() => setTypedPage(null)}
          onKeyDown={event => { if (event.key === 'Enter') { goTo(Number(typedPage)); setTypedPage(null) } else if (event.key === 'Escape') setTypedPage(null) }}/>
        <small className="file-total">/ {position?.total ?? '–'}</small>
        <button type="button" aria-label={unitStep(format, 1)} disabled={!ready || !position || position.page >= position.total} onClick={() => position && goTo(position.page + 1)}>›</button>
      </span>
      <span className="file-group file-search">
        <input type="search" aria-label="Buscar no arquivo" placeholder="Buscar" spellCheck={false} disabled={!ready} value={query} maxLength={512}
          onChange={event => search(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') enter(event.shiftKey); else if (event.key === 'Escape') search('', true) }}/>
        {results && <button type="button" className="file-count" aria-expanded={showResults && panel !== 'comments'} aria-label="Resultados da busca" title="Mostrar a lista de resultados (Enter vai ao próximo)" onClick={() => { setPanel(value => value === 'comments' ? null : value); setShowResults(value => panel === 'comments' || !value) }}>
          {results.matches.length ? `${hit >= 0 ? `${hit + 1}/` : ''}${results.matches.length}${results.truncated ? '+' : ''}` : 'nenhum'}</button>}
      </span>
      <span className="file-group file-actions">
        <button type="button" title="Capturar o último salvamento do arquivo" onClick={() => act('refresh')} disabled={state?.status === 'capturing'}>Atualizar</button>
        <button type="button" title="Abre o original no aplicativo padrão (fora do isolamento da prévia)" onClick={() => act('openExternal')} disabled={!state}>{actionLabel('openExternal', fileFormat)}</button>
        <button type="button" title="Mostra o original no Explorador de Arquivos" onClick={() => act('showInFolder')} disabled={!state}>Mostrar na pasta</button>
        <button type="button" title="Escolher onde o arquivo está agora" onClick={() => act('locate')}>Localizar…</button>
      </span>
      <span className="file-group file-notes">
        <button type="button" ref={toggles.comments} aria-expanded={panel === 'comments'} title="Observações deste arquivo (ficam no staticCore, não no arquivo)" onClick={() => { setShowResults(false); setPanel(value => value === 'comments' ? null : 'comments') }}>Observações ({comments.length})</button>
        <button type="button" ref={toggles.ask} aria-expanded={panel === 'ask'} title="Pedir algo a um agente ligado a este card, com o trecho selecionado" onClick={() => { setShowResults(false); setPanel(value => value === 'ask' ? null : 'ask') }}>Pedir ao agente…</button>
      </span>
    </div>
    <FileProposals proposals={views} revision={state?.revision ?? null} shown={shown?.id ?? null} onShow={setPicked} act={actOnProposal} message={error => proposalError(clean(error))}
      onCell={(proposal, sheet, cell) => { if (shown?.id === proposal && ready) goToTarget({ sheet, cell }); else { pendingCell.current = { proposal, sheet, cell }; setPicked(proposal) } }}/>
    {panel === 'ask' && <FileAsk targets={async () => { await context.settled?.(); return api.fileAgentTargets(ref) }} cards={context.agentCards?.(id)} link={agentId => context.linkAgent?.(id, agentId)} create={() => context.createAgent?.(id)}
selection={anchorHere} unitOnly={unitHere} message={clean} close={() => closePanel('ask')}
      preview={async input => { const result = await untilReady(() => api.fileAgentRequestPreview({ ...ref, ...input })); return { body: result.body, hash: result.hash } }}
      send={input => untilReady(() => api.fileAskAgent({ ...ref, ...input }))}
      onSent={(state, agent) => { setFollowed({ state, agent }); closePanel('ask') }}/>}
    {line && request && <p className={`card-hint file-hint file-request tone-${line.tone}`} role="status">{line.text}
      {line.done && <button className="nodrag" aria-label="Fechar aviso do pedido" onClick={() => closeRequest(request.state.requestId)}>✕</button>}</p>}
    {saved && <p className="card-hint file-hint file-follow" role="group" aria-label="Continuar na cópia salva">Continuar trabalhando na cópia salva ({saved.name})? O card passa a acompanhar o arquivo novo; o original fica como está.
      <button className="nodrag primary" onClick={follow}>Continuar na cópia</button><button className="nodrag" onClick={() => setSaved(null)}>Agora não</button></p>}
    {status?.hint && <p className="card-hint file-hint" role="status">{status.hint}{status.actions.map(action => <button key={action} className="nodrag" onClick={() => act(action)}>{actionLabel(action, fileFormat)}</button>)}</p>}
    {preview && <p className="card-hint file-hint" role="status">{preview.text}<button className="nodrag" onClick={() => act(preview.action)}>{preview.action === 'reload' ? 'Recarregar prévia' : ACTION_LABEL.openExternal}</button></p>}
    {stalled && <p className="card-hint file-hint" role="status">A prévia não abriu.<button className="nodrag" onClick={reload}>Tentar de novo</button></p>}
    {notice && hash && !blocked && !preview && <p className="card-hint file-hint file-format-notice" role="note">{notice.text}{notice.open && <button className="nodrag primary" onClick={() => act('openExternal')}>{notice.open}</button>}</p>}
    {noText && !preview && <p className="card-hint file-hint file-notext" role="status" title="Nenhuma página tem texto: dá para ver as páginas, mas não buscar nem copiar o texto.">Sem texto (digitalizado)</p>}
    {ports}<div className="card-body nodrag nowheel">
      {reservation && <webview key={reservation.binding.viewId} ref={view} className="file-view" partition={reservation.partition} src={reservation.src}/>}
      {!hash && <p className="file-empty">{state ? (status?.hint ?? 'Sem prévia ainda.') : 'Abrindo o arquivo…'}</p>}
      {panel === 'comments' && <FileComments comments={comments} target={anchorBlocked ? null : anchorHere} unitOnly={anchorBlocked ? null : unitHere} blockedReason={anchorBlocked}
        create={createComment} remove={commentId => api.fileCommentDelete({ ...ref, id: commentId })} open={openComment} close={() => closePanel('comments')} message={clean}/>}
      {showResults && results && panel !== 'comments' && <aside className="file-results nowheel" aria-label="Resultados da busca">
        <header><span>{results.matches.length ? `${results.matches.length}${results.truncated ? ' primeiros' : ''} resultados` : 'Nenhum resultado'}</span><button type="button" aria-label="Fechar resultados" onClick={() => setShowResults(false)}>✕</button></header>
        <ol>{results.matches.map((match, index) => <li key={index}><button type="button" className={index === hit ? 'current' : undefined} aria-current={index === hit || undefined} onClick={() => goToMatch(index)}><small>{match.label ?? `${unit} ${match.page}`}</small>{match.text}</button></li>)}</ol>
      </aside>}
      <Shield active={active}/>
    </div>
    <footer className="card-foot"><span title={state?.name}>{state?.name ?? String(data.title)}</span><span>{selected?.cell ? `${selected.sheet ? `${selected.sheet}!` : ''}${selected.cell} · ` : selected ? `${selected.text.length} caracteres selecionados · ` : ''}{shown
      ? `${proposalTitle({ author: shown.author.name })} · ${revisionLabel({ hash: shown.hash, bytes: shown.bytes, verified: true })}`
      : <>{revisionLabel(state?.revision ?? null)}{state?.revision && !state.revision.verified ? ' · não confirmada' : ''}</>}</span></footer>
  </article>
}
export function FileNode({ id, data, selected }: NodeProps) {
  return <FileBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected}/>
}
