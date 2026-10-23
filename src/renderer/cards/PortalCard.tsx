import { useContext, useEffect, useRef, useState } from 'react'
import { useStore, type NodeProps } from '@xyflow/react'
import type { DesktopApi, PortalErrorCode, PortalProgress } from '../../../packages/protocol'
import { api } from '../api'
import { CardTitle } from '../card-title'
import { CardToolbar } from '../menus/CardToolbar'
import { Context, Ports, Shield, useDropTarget, type CardBodyProps } from './context'

type Attach = Awaited<ReturnType<DesktopApi['portalCreate']>>
const clean = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
// One <webview> attaches at a time (§6.3): main pairs each attach with the reservation it is waiting for, so the next
// card mounts its element only once the previous one's progress said attached (or destroyed).
let attaching: Promise<unknown> = Promise.resolve()
function oneAtATime(task: () => Promise<void>): Promise<void> {
  const run = attaching.then(task, task)
  attaching = run.catch(() => {})
  return run
}
// Main's progress is ordered by (epoch, seq) per card, across its instances; an older event is ignored.
const newer = (event: PortalProgress, known: PortalProgress | null) => !known || event.epoch > known.epoch || (event.epoch === known.epoch && event.seq > known.seq)
const ERRORS: Partial<Record<PortalErrorCode, string>> = {
  portal_navigation_denied: 'Endereço recusado pela política de rede do Portal.',
  portal_permission_denied: 'O Portal negou um pedido da página (janela, download ou permissão).',
  portal_transport_failed: 'A página não carregou.',
  portal_not_ready: 'O Portal ainda está abrindo.',
  portal_shutdown: 'O app está encerrando.'
}
// What the URL bar takes: a full http(s) address, or a host (localhost and loopback over http, others over https).
export function portalAddress(typed: string): string {
  const value = typed.trim()
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value
  return `${/^(localhost|127\.|\[::1\])/i.test(value) ? 'http' : 'https'}://${value}`
}

// A Portal card (§6.3, B3.3a): a web page in the canvas, in its workspace's partition, under main's navigation policy.
// The page is main's: its <webview> attaches with the single-use reservation main gave, its URL is what main reports
// (and saves as data.url), and the bar's navigation and history go through main. Like any card it takes input only
// while active: the shield covers the page otherwise, and main gives the focus back to the app when it stops being
// active or visible; it never takes the focus by itself. A hidden workspace keeps its page running (A4).
export function PortalBody({ id, data, dropTarget, ports, active = true, moved = '' }: CardBodyProps & { moved?: string }) {
  const context = useContext(Context)
  const visible = context.visible !== false
  const workspaceId = context.workspace
  const [attach, setAttach] = useState<Attach | null>(null)
  const [progress, setProgress] = useState<PortalProgress | null>(null)
  const known = useRef<PortalProgress | null>(null)
  const [address, setAddress] = useState<string | null>(null)
  const [renaming, setRenaming] = useState(false)
  useEffect(() => {
    known.current = null
    const accept = (event: PortalProgress) => {
      if (event.binding.workspaceId !== workspaceId || event.binding.portalId !== id || !newer(event, known.current)) return
      known.current = event; setProgress(event)
    }
    const off = api.onPortalProgress(accept)
    void api.portalState(workspaceId, id).then(state => { if (state) accept(state) }, () => {})
    return off
  }, [workspaceId, id])
  useEffect(() => {
    let alive = true
    void oneAtATime(async () => {
      if (!alive) return
      // Main hands a reservation only for a Portal node it has saved.
      await context.settled?.()
      const result = await api.portalCreate(workspaceId, id)
      if (!alive) return
      setAttach(result)
      for (const end = Date.now() + 35000; alive && Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) {
        const state = known.current
        if (state && state.binding.instance === result.binding.instance && (state.attached || state.destroyed)) return
      }
    }).catch(error => { if (alive) context.error(clean(error)) })
    return () => { alive = false; void api.portalDestroy(workspaceId, id).catch(() => {}) }
  }, [workspaceId, id])
  // Where the page is and whether it takes input: sent when the viewport, the card or its state change, at most once
  // per frame, the latest winning (revision). The DOM itself places and clips the <webview>.
  const frame = useRef<HTMLDivElement>(null), view = useRef<HTMLWebViewElement>(null)
  const revision = useRef(0), pending = useRef<number | null>(null)
  const transform = useStore(state => state.transform)
  const send = () => {
    if (pending.current !== null) return
    pending.current = requestAnimationFrame(() => {
      pending.current = null
      const state = known.current, element = frame.current
      if (!state || !state.attached || state.destroyed || !element) return
      const box = element.getBoundingClientRect(), area = element.closest('.workspace-canvas')?.getBoundingClientRect() ?? box
      const rect = { x: box.x, y: box.y, width: Math.min(20000, box.width), height: Math.min(20000, box.height) }
      const left = Math.max(box.left, area.left), top = Math.max(box.top, area.top)
      const clip = { x: left, y: top, width: Math.min(20000, Math.max(0, Math.min(box.right, area.right) - left)), height: Math.min(20000, Math.max(0, Math.min(box.bottom, area.bottom) - top)) }
      void api.portalBounds({ binding: state.binding, revision: ++revision.current, rect, clip, visible, active: active && visible }).catch(() => {})
    })
  }
  useEffect(send, [transform, moved, visible, active, progress?.attached, progress?.binding.generation, progress?.binding.instance])
  useEffect(() => {
    const element = frame.current
    if (!element) return
    const observer = new ResizeObserver(send); observer.observe(element)
    return () => { observer.disconnect(); if (pending.current !== null) cancelAnimationFrame(pending.current); pending.current = null }
  }, [attach])
  // Given up (another card, the pane, Esc): the page lets the keys go.
  useEffect(() => { if (!active) view.current?.blur() }, [active])
  // A refusal main reports in the progress (portal_*) shows on the card; anything else (an address the bar cannot take)
  // goes to the app's alert.
  const fail = (error: unknown) => { const message = clean(error); if (!/\bportal_[a-z_]+$/.test(message)) context.error(message) }
  const go = (typed: string) => {
    if (!typed.trim()) return
    setAddress(null)
    void api.portalNavigate({ workspaceId, portalId: id, url: portalAddress(typed) }).catch(fail)
  }
  const history = (action: 'back' | 'forward' | 'reload' | 'stop') => void api.portalHistory({ workspaceId, portalId: id, action }).catch(fail)
  const loading = progress?.loading === true
  const problem = progress?.error ? ERRORS[progress.error.code] ?? progress.error.code : null
  return <article className={`card portal${dropTarget ? ' drop-target' : ''}`}>
    <CardToolbar id={id} title={String(data.title)} active={active} end={{ label: 'Remover', confirm: true, run: () => void context.remove(id) }} onRename={() => setRenaming(true)}/>
    <header><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/>
      {progress?.title && <small className="portal-title" title={progress.title}>{progress.title}</small>}</header>
    <form className="portal-bar nodrag nokey" onSubmit={event => { event.preventDefault(); go(address ?? progress?.url ?? '') }}>
      <button type="button" aria-label="Voltar" disabled={!progress?.canGoBack} onClick={() => history('back')}>←</button>
      <button type="button" aria-label="Avançar" disabled={!progress?.canGoForward} onClick={() => history('forward')}>→</button>
      <button type="button" aria-label={loading ? 'Parar' : 'Recarregar'} disabled={!progress?.attached} onClick={() => history(loading ? 'stop' : 'reload')}>{loading ? '✕' : '⟳'}</button>
      <input aria-label="Endereço do Portal" placeholder="Endereço (http://localhost:3000, exemplo.com)" spellCheck={false} value={address ?? progress?.url ?? ''} onChange={event => setAddress(event.target.value)} onBlur={() => setAddress(null)}/>
    </form>
    {/* Reserved for B3.2: the agent driving this page, and Interromper (the data arrive with the broker). */}
    {progress?.driver && <p className="portal-driver" role="status">Agente dirigindo: {progress.driver.name} · {progress.driver.domain}<button className="nodrag" disabled title="Disponível com o broker (B3.2)">Interromper</button></p>}
    {problem && <p className="card-hint" role="status">{problem}</p>}
    {ports}<div className="card-body nodrag nowheel" ref={frame}>{attach && <webview ref={view} className="portal-view" src={attach.src} partition={attach.partition}/>}<Shield active={active}/></div>
  </article>
}
export function PortalNode({ id, data, selected, positionAbsoluteX, positionAbsoluteY }: NodeProps) {
  return <PortalBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected} moved={`${positionAbsoluteX},${positionAbsoluteY}`}/>
}
