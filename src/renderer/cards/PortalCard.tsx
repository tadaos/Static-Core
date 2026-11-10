import { useContext, useEffect, useRef, useState } from 'react'
import { useStore, type NodeProps } from '@xyflow/react'
import type { DesktopApi, PortalErrorCode, PortalProgress } from '../../../packages/protocol'
import { api } from '../api'
import { CardTitle } from '../card-title'
import { CardToolbar, useCardMenu } from '../menus/CardToolbar'
import type { MenuEntry } from '../menus/ContextMenu'
import { CardHeader, Context, Ports, Shield, useDropTarget, useVisible, type CardBodyProps } from './context'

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
  portal_shutdown: 'O app está encerrando.',
  portal_forbidden: 'Comando de agente recusado: o terminal não está conectado a este Portal.',
  portal_cancelled: 'Automação interrompida.',
  portal_generation_changed: 'A página mudou durante o comando do agente; ele foi cancelado.',
  portal_timeout: 'O comando do agente excedeu o tempo e foi cancelado.',
  portal_busy: 'Comandos demais na fila do Portal.',
  portal_dialog_open: 'A página abriu um diálogo: responda-o, ou o agente responde com stcore portal dialog.',
  portal_debugger_detached: 'As ferramentas de desenvolvedor tomaram a página: feche-as e clique em Retomar automação.'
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
  // On screen: its workspace shown and, in the grid, the card in a slot (off the grid it stays mounted, hidden).
  const visible = useVisible(id)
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
  // The next card attaches only once this one's instance is attached or destroyed. One that has not attached in 35 s is
  // destroyed by main (its slot freed, then the queue moves on) and the card offers Tentar de novo (attempt).
  const [attempt, setAttempt] = useState(0), [stalled, setStalled] = useState(false)
  useEffect(() => {
    let alive = true
    setStalled(false)
    void oneAtATime(async () => {
      if (!alive) return
      // Main hands a reservation only for a Portal node it has saved.
      await context.settled?.()
      if (!alive) return
      const result = await api.portalCreate(workspaceId, id)
      // Unmounted meanwhile: the cleanup's destroy may have come first, so the late reservation goes here.
      if (!alive) { await api.portalDestroy(workspaceId, id).catch(() => {}); return }
      setAttach(result)
      const settled = () => { const state = known.current; return !!state && state.binding.instance === result.binding.instance && (state.attached || state.destroyed) }
      let destroying = false
      for (const end = Date.now() + 35000; !settled(); await new Promise(resolve => setTimeout(resolve, 100))) {
        if (!alive || Date.now() >= end) {
          if (!destroying) { destroying = true; await api.portalDestroy(workspaceId, id).catch(() => {}); if (alive) { setAttach(null); setStalled(true) } }
          if (!alive) return
        }
      }
    }).catch(error => { if (alive) context.error(clean(error)) })
    return () => { alive = false; void api.portalDestroy(workspaceId, id).catch(() => {}) }
  }, [workspaceId, id, attempt])
  // Where the page is and whether it takes input: sent when the viewport, the card or its state change, at most once
  // per frame, the latest winning (revision). The DOM itself places and clips the <webview>.
  const frame = useRef<HTMLDivElement>(null), view = useRef<HTMLWebViewElement>(null)
  const revision = useRef(0), pending = useRef<number | null>(null)
  const transform = useStore(state => state.transform)
  // Read when the frame runs, not when it was asked for: the latest place and state win, whoever scheduled it.
  const shown = useRef({ visible, active }); shown.current = { visible, active }
  const send = () => {
    if (pending.current !== null) return
    pending.current = requestAnimationFrame(() => {
      pending.current = null
      const state = known.current, element = frame.current, { visible, active } = shown.current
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
  // The footer (prototype §4): the page's host, or the file's name for a local page.
  const host = (() => { try { const url = new URL(progress?.url ?? ''); return url.host || url.pathname.split('/').pop() || null } catch { return null } })()
  const problem = progress?.error ? `${ERRORS[progress.error.code] ?? progress.error.code}${progress.error.mayHaveActed ? ' O agente pode ter agido antes.' : ''}` : null
  // An agent driving the page (B3.3b): main shows it while it acts and for a while after its last command. Interromper
  // revokes the Portal's grants and cancels its queue; Retomar automação is the human's, after DevTools closed.
  const node = { workspaceId, portalId: id }
  const interrupt = () => void api.portalInterrupt(node).catch(fail)
  const recover = () => void api.portalRecover(node).catch(fail)
  const end = { label: 'Remover' as const, confirm: true, run: () => void context.remove(id) }
  // The right-click menu (on the card's header, bar or footer; the page has its own): the page first, as in the Maestri.
  const menu = useCardMenu({ id, title: String(data.title), end, onRename: () => setRenaming(true) })
  const pageEntries: MenuEntry[] = [
    { label: 'Voltar', disabled: !progress?.canGoBack, onSelect: () => history('back') },
    { label: 'Avançar', disabled: !progress?.canGoForward, onSelect: () => history('forward') },
    { label: loading ? 'Parar' : 'Recarregar', disabled: !progress?.attached, onSelect: () => history(loading ? 'stop' : 'reload') },
    { label: 'Copiar endereço', disabled: !progress?.url, onSelect: () => void navigator.clipboard.writeText(progress?.url ?? '').catch(() => {}) }
  ]
  return <article className={`card portal${dropTarget ? ' drop-target' : ''}`} onContextMenu={event => menu.show(event, pageEntries)}>
    {menu.element}
    <CardToolbar id={id} title={String(data.title)} active={active} end={end} onRename={() => setRenaming(true)}/>
    <CardHeader id={id} title={String(data.title)}><span className="card-icon" aria-hidden>◎</span><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/>
      <small className="card-state portal-title" title={progress?.title ?? undefined}><i className={`state-dot tone-${problem || stalled ? 'error' : loading || !progress?.attached ? 'progress' : 'ok'}`} aria-hidden/>{progress?.title || (problem || stalled ? 'erro' : loading || !progress?.attached ? 'carregando' : 'carregado')}</small></CardHeader>
    <form className="portal-bar nodrag nokey" onSubmit={event => { event.preventDefault(); go(address ?? progress?.url ?? '') }}>
      <button type="button" aria-label="Voltar" title="Voltar" disabled={!progress?.canGoBack} onClick={() => history('back')}>←</button>
      <button type="button" aria-label="Avançar" title="Avançar" disabled={!progress?.canGoForward} onClick={() => history('forward')}>→</button>
      <button type="button" aria-label={loading ? 'Parar' : 'Recarregar'} disabled={!progress?.attached} onClick={() => history(loading ? 'stop' : 'reload')}>{loading ? '✕' : '⟳'}</button>
      <input aria-label="Endereço do Portal" placeholder="Endereço (http://localhost:3000, exemplo.com)" spellCheck={false} value={address ?? progress?.url ?? ''} onChange={event => setAddress(event.target.value)} onBlur={() => setAddress(null)}/>
    </form>
    {progress?.driver && <p className={`portal-driver${progress.driving ? ' driving' : ''}`} role="status">Agente dirigindo: {progress.driver.name}{progress.driver.domain && ` · ${progress.driver.domain}`}
      <button className="nodrag" title="Cancela os comandos do agente neste Portal" onClick={interrupt}>Interromper</button></p>}
    {stalled && <p className="card-hint" role="status">O Portal não abriu.<button className="nodrag" onClick={() => setAttempt(value => value + 1)}>Tentar de novo</button></p>}
    {problem && <p className="card-hint" role="status">{problem}{progress?.error?.code === 'portal_debugger_detached' && <button className="nodrag" onClick={recover}>Retomar automação</button>}</p>}
    {ports}<div className="card-body nodrag nowheel" ref={frame}>{attach && <webview ref={view} className="portal-view" src={attach.src} partition={attach.partition}/>}<Shield active={active}/></div>
    {host && <footer className="card-foot"><span title={progress?.url}>{host}</span></footer>}
  </article>
}
export function PortalNode({ id, data, selected, positionAbsoluteX, positionAbsoluteY }: NodeProps) {
  return <PortalBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected} moved={`${positionAbsoluteX},${positionAbsoluteY}`}/>
}
