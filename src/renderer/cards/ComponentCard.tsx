import { useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { NodeProps } from '@xyflow/react'
import { ComponentHandshake, ComponentReady, componentConfigApplies, type ComponentMissing } from '../../../packages/protocol/components'
import { missingSummary, takeFreshComponent } from './component-fresh'
import type { ComponentStatus } from '../../../packages/protocol'
import { api } from '../api'
import { ComponentDialog, capabilityLabel, type ComponentDialogTab } from '../menus/ComponentGrants'
import { askText } from '../menus/action-grants-view'
import { studioErrorMessage } from '../studio/files'
import { cardIndicators } from '../menus/component-exposed'
import { CardTitle } from '../card-title'
import { useCardMenu } from '../menus/CardToolbar'
import type { MenuEntry } from '../menus/ContextMenu'
import { Modal } from '../menus/Modal'
import { SWITCH_WARNING, switchOptions } from '../menus/component-switch'
import { CardHeader, Context, Ports, Shield, useDropTarget, useVisible, type CardBodyProps } from './context'
import { useOnScreen } from './on-screen'
import { ActionBand } from './ActionBand'

const clean = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
// What the card says for each closed code (§6.4 §5); anything else is shown as a generic failure, never raw text.
const ERRORS: Record<string, string> = {
  component_not_found: 'Componente não encontrado neste projeto.',
  component_manifest_invalid: 'Pacote do componente ausente ou inválido na pasta de componentes.',
  component_handshake_failed: 'O componente não completou a conexão com o app a tempo.',
  component_document_changed: 'O documento do componente mudou durante a conexão.',
  component_transport_failed: 'A conexão com o componente falhou.'
}
const message = (error: unknown) => ERRORS[clean(error).match(/\bcomponent_[a-z_]+/)?.[0] ?? ''] ?? 'O componente não pôde ser aberto.'
// component:switch's codes (C1), in words.
const SWITCH_ERRORS: Record<string, string> = {
  component_switch_denied: 'Esse componente não é o original nem uma cópia deste.',
  component_manifest_invalid: 'O pacote de destino está ausente ou com manifesto inválido.',
  component_document_changed: 'O card ou o componente mudou enquanto trocava; tente de novo.',
  component_not_found: 'O card não está mais neste projeto.'
}
const switchError = (error: unknown) => SWITCH_ERRORS[clean(error).match(/\bcomponent_[a-z_]+/)?.[0] ?? ''] ?? 'A troca falhou; o card continua como estava.'
type Phase = 'reserving' | 'loading' | 'connected' | 'error' | 'manifest' | 'disconnected'
// The page's state, never a link to an agent: Conectado would read as connected to the AI.
const PHASES: Record<Phase, string> = { reserving: 'Abrindo…', loading: 'Carregando…', connected: 'Pronto', error: 'Falhou', manifest: 'Manifesto mudou', disconnected: 'Desconectado' }
const TONES: Record<Phase, string> = { reserving: 'progress', loading: 'progress', connected: 'ok', error: 'error', manifest: 'warn', disconnected: 'muted' }

// A custom component (§6.4, B2 part 1): its package's page in a sandboxed iframe (scripts only, an opaque origin), from
// the instance main reserved for this card. The page says ready; the card asks main for the hello and passes it in;
// the page's echo goes back to main, which hands the port to the preload, and the preload to this iframe alone. The
// card only relays the handshake, checking the message comes from its own iframe. Like any card it takes input only
// while active (the shield covers it otherwise) and never takes the focus by itself; Esc inside the page gives it up.
// A change in the package reloads it (files) or waits for the user (the manifest: its permissions are reviewed first).
// Permissions (B2 part 2): once connected the card says what the manifest asks for that was never decided; Permissões
// opens the dialog with this instance's proof frozen. The card never opens it by itself.
export function ComponentBody({ id, data, dropTarget, ports, active = true }: CardBodyProps) {
  const context = useContext(Context)
  const visible = useVisible(id)
  const workspaceId = context.workspace
  const [attempt, setAttempt] = useState(0)
  const [reservation, setReservation] = useState<{ instance: string; src: string } | null>(null)
  const [phase, setPhase] = useState<Phase>('reserving')
  const [problem, setProblem] = useState<string | null>(null)
  const [renaming, setRenaming] = useState(false)
  const frame = useRef<HTMLIFrameElement>(null)
  // B2 part 2: the connected instance's permissions, read again when its dialog closes.
  const [status, setStatus] = useState<ComponentStatus | null>(null)
  // The component's dialog (T7): Permissões with the status it froze, Configurações and Chaves with no proof.
  const [dialog, setDialog] = useState<{ tab: ComponentDialogTab; status: ComponentStatus | null } | null>(null)
  const fail = (error: unknown) => { setPhase('error'); setProblem(message(error)) }
  const componentId = typeof data.componentId === 'string' ? data.componentId : null
  // C1: the factory id main saved when the card switched to a copy (Voltar ao original once the copy is gone).
  const recordedOrigin = typeof data.componentOrigin === 'string' ? data.componentOrigin : undefined
  // The switch being confirmed (decision 5): the target and whether it goes back to the original.
  const [switching, setSwitching] = useState<{ id: string; name: string; back: boolean; busy?: boolean; problem?: string } | null>(null)
  const instance = phase === 'connected' ? reservation?.instance : undefined
  // U3: whether this card is on screen as the host sees it (never what the iframe says): its workspace shown and, in the
  // grid, on it (useVisible), inside the canvas viewport (IntersectionObserver honours the canvas's clipping) and the
  // window not hidden or minimized. Main lets a visible card with the usage grant hold the usage service's reading.
  const onScreen = useOnScreen(frame, visible && !!instance)
  useEffect(() => {
    if (!instance) return
    void api.componentVisible(workspaceId, id, instance, onScreen).catch(() => {})
  }, [instance, onScreen])
  const readStatus = () => { if (instance) void api.componentStatus(workspaceId, id, instance).then(setStatus, () => setStatus(null)) }
  useEffect(() => { setStatus(null); readStatus() }, [instance])
  const undecided = status?.grants.filter(grant => grant.decision === 'undecided') ?? []
  // T1: the required settings and secrets still without a value (read again when the dialog closes). A card this window
  // just created opens the dialog on the right tab by itself, once; any card says Falta configurar while it lasts.
  const [missing, setMissing] = useState<ComponentMissing | null>(null)
  const [missingRead, setMissingRead] = useState(0)
  useEffect(() => {
    if (!componentId) return
    let alive = true
    void api.componentMissing(workspaceId, componentId).then(next => {
      if (!alive) return
      setMissing(next)
      const summary = missingSummary(next)
      if (takeFreshComponent(id) && summary) setDialog(current => current ?? { tab: summary.tab, status: null })
    }, () => { if (alive) setMissing(null) })
    return () => { alive = false }
  }, [workspaceId, componentId, missingRead, attempt])
  // Saved elsewhere (another card of this component, the studio) or the manifest changed (required can appear): read again.
  useEffect(() => api.onComponentConfigChanged(change => { if (componentConfigApplies(change, workspaceId, componentId)) setMissingRead(value => value + 1) }), [workspaceId, componentId])
  useEffect(() => api.onComponentChanged(change => { if (change.node.workspaceId === workspaceId && change.node.nodeId === id) setMissingRead(value => value + 1) }), [workspaceId, id])
  const lacking = missingSummary(missing)
  useEffect(() => {
    let alive = true
    setReservation(null); setPhase('reserving'); setProblem(null)
    // Main reserves only for a component node it has saved.
    void (async () => {
      await context.settled?.()
      if (!alive) return
      const reserved = await api.componentReserve(workspaceId, id)
      if (alive) { setReservation({ instance: reserved.binding.instance, src: reserved.src }); setPhase('loading') }
    })().catch(error => { if (alive) fail(error) })
    return () => { alive = false }
    // A switch (C1) changes componentId: main ended the old instance, the card reserves the new package.
  }, [workspaceId, id, attempt, componentId])
  useEffect(() => () => { void api.componentDestroy(workspaceId, id).catch(() => {}) }, [workspaceId, id])
  useEffect(() => {
    if (!reservation) return
    // A late answer for an instance this card already left (reloaded, revoked, unmounted) changes nothing.
    let alive = true
    const current = () => alive && frame.current?.dataset.componentInstance === reservation.instance
    const failed = (error: unknown) => { if (current()) fail(error) }
    const relay = (event: MessageEvent) => {
      const view = frame.current?.contentWindow
      if (!view || event.source !== view || event.origin !== 'null') return
      if (ComponentReady.safeParse(event.data).success) {
        void api.componentHello(workspaceId, id, reservation.instance).then(hello => { if (current() && frame.current?.contentWindow === view) view.postMessage(hello, '*') }, failed)
        return
      }
      const echo = ComponentHandshake.safeParse(event.data)
      if (echo.success && echo.data.instance === reservation.instance) void api.componentEcho(workspaceId, id, echo.data).then(() => { if (current()) setPhase(phase => phase === 'loading' ? 'connected' : phase) }, failed)
    }
    window.addEventListener('message', relay)
    return () => { alive = false; window.removeEventListener('message', relay) }
  }, [reservation])
  // Main ended this instance on its own (the page tried to navigate, a protocol error): the page stays on screen but
  // is cut off; Recarregar opens a new one.
  useEffect(() => api.onComponentRevoked(revoked => {
    if (revoked.node.workspaceId !== workspaceId || revoked.node.nodeId !== id || revoked.instance !== reservation?.instance) return
    setPhase('disconnected'); setProblem('O componente foi desconectado: ele tentou trocar de página ou saiu do protocolo da ponte.')
  }), [workspaceId, id, reservation])
  useEffect(() => api.onComponentChanged(change => {
    if (change.node.workspaceId !== workspaceId || change.node.nodeId !== id) return
    if (change.reason === 'files') setAttempt(value => value + 1)
    else { setPhase('manifest'); setProblem('O manifesto do componente mudou: recarregue para revisar o que ele pede.') }
  }), [workspaceId, id])
  // Given up (another card, the pane, Esc in the page): the page lets the keys go.
  useEffect(() => { if (!active && document.activeElement === frame.current) frame.current?.blur() }, [active])
  const title = String(data.title)
  const end = { label: 'Remover' as const, confirm: true, run: () => void context.remove(id) }
  // Opções opens the component's dialog (T7): Configurações first; Permissões only while connected (its proof).
  const openDialog = (tab: ComponentDialogTab) => setDialog({ tab, status })
  const onOptions = componentId ? () => openDialog('settings') : undefined
  // A1 (acabamentos, decision 2): what main's summary says about this card (counts only), as real buttons that never
  // start a drag and open the dialog on Agentes.
  const indicators = cardIndicators(context.cardSummary?.(id))
  // v2 V3: the oldest pending action proposal of this card (main's data), shown as the host's band over the page.
  const pendingAction = context.actionFor?.(id)
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation()
  const indicatorEvents = { onPointerDown: stop, onMouseDown: stop, onClick: (event: { stopPropagation(): void }) => { event.stopPropagation(); openDialog('agents') } }
  // Exportar (T7): main writes the share file where the user chose (never settings, secrets or grants).
  const exportFile = () => { if (componentId) void api.studioExportSave(componentId).catch(error => context.error(`Exportar ${title}: ${studioErrorMessage(error)}`)) }
  const actions = componentId ? [{ label: 'Exportar', title: 'Salva o componente num arquivo para compartilhar (sem configurações, chaves nem permissões)', run: exportFile }] : []
  // The right-click menu (outside its page, which has its own): Recarregar and Permissões, then the card's actions.
  const menu = useCardMenu({ id, title, active, end, onRename: () => setRenaming(true), onOptions, actions, own: () => ownEntries() })
  // C1 (decision 5): Usar cópia… (a submenu with more than one) on a factory card, Voltar ao original on a copy; what
  // is installed is read when the menu opens, and main checks the relation again.
  const ask = (target: { id: string; name: string }, back: boolean) => setSwitching({ id: target.id, name: target.name, back })
  const switchEntries = async (): Promise<MenuEntry[]> => {
    if (!componentId || !context.switchComponent) return []
    const { copies, original } = switchOptions(await api.componentsList().catch(() => []), componentId, recordedOrigin)
    if (original) return [{ label: 'Voltar ao original', hint: `Volta a usar ${original.name} (${original.id})`, onSelect: () => ask(original, true) }]
    if (copies.length === 1) return [{ label: 'Usar cópia…', hint: `Passa a usar ${copies[0].name} (${copies[0].id})`, onSelect: () => ask(copies[0], false) }]
    if (copies.length > 1) return [{ label: 'Usar cópia…', children: copies.map(copy => ({ label: `${copy.name} (${copy.id})`, onSelect: () => ask(copy, false) })) }]
    return []
  }
  const ownEntries = async (): Promise<MenuEntry[]> => {
    const switches = await switchEntries().catch(() => [])
    return [
      { label: 'Recarregar', onSelect: () => setAttempt(value => value + 1) },
      ...(status && status.grants.length > 0 ? [{ label: 'Permissões…', onSelect: () => openDialog('grants') }] : []),
      ...(componentId ? [{ label: 'Configurações e chaves…', onSelect: () => openDialog('settings') }, { label: 'Agentes…', onSelect: () => openDialog('agents') }] : []),
      ...switches
    ]
  }
  const showMenu = (event: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }) => {
    event.preventDefault(); event.stopPropagation()
    const at = { clientX: event.clientX, clientY: event.clientY, preventDefault() {}, stopPropagation() {} }
    void ownEntries().then(first => menu.show(at, first))
  }
  const confirmSwitch = () => {
    if (!switching || switching.busy || !context.switchComponent) return
    const target = switching
    setSwitching({ ...target, busy: true, problem: undefined })
    void context.switchComponent(id, target.id).then(() => setSwitching(null), error => setSwitching({ ...target, busy: false, problem: switchError(error) }))
  }
  return <article className={`card component${dropTarget ? ' drop-target' : ''}`} data-phase={phase} onContextMenu={showMenu}>
    {menu.element}
    <CardHeader id={id} title={title} actions={menu.actions}><span className="card-icon" aria-hidden>▥</span><CardTitle title={title} editing={renaming} onEditing={setRenaming} onRename={next => context.rename(id, next)}/><small className="card-state"><i className={`state-dot tone-${TONES[phase]}`} aria-hidden/>{PHASES[phase]}</small>
      {componentId && indicators.exposed && <button className="nodrag component-indicator" aria-label={indicators.exposed} title={indicators.exposed} {...indicatorEvents}><span aria-hidden>◈</span></button>}
      {componentId && indicators.messages && <button className="nodrag component-indicator" aria-label={indicators.messages} title={indicators.messages} {...indicatorEvents}><span aria-hidden>✉</span></button>}
      {status && status.grants.length > 0 && <button className="nodrag component-grants-open" onClick={() => openDialog('grants')}>Permissões</button>}</CardHeader>
    {problem && <p className="card-hint" role="status">{problem}<button className="nodrag" onClick={() => setAttempt(value => value + 1)}>Recarregar</button>
      {phase === 'error' && recordedOrigin && context.switchComponent && <button className="nodrag" title={`Volta a usar ${recordedOrigin}`} onClick={() => ask({ id: recordedOrigin, name: recordedOrigin }, true)}>Voltar ao original</button>}</p>}
    {lacking && <p className="card-hint" role="status">{lacking.text}<button className="nodrag" onClick={() => openDialog(lacking.tab)}>Configurar</button></p>}
    {!problem && status && undecided.length > 0 && <p className="card-hint" role="status">{askText(status.grants, capabilityLabel)}<button className="nodrag" onClick={() => openDialog('grants')}>Revisar</button></p>}
    {dialog && componentId && createPortal(<div className="nokey nodrag nowheel"><ComponentDialog workspaceId={workspaceId} componentId={componentId} name={dialog.status?.name ?? title} tab={dialog.tab}
      card={dialog.status ? { nodeId: id, initial: dialog.status } : undefined} node={id} onClose={() => { setDialog(null); readStatus(); setMissingRead(value => value + 1) }}/></div>, document.body)}
    {switching && createPortal(<div className="nokey nodrag nowheel"><Modal label={switching.back ? 'Voltar ao original' : 'Usar cópia'} onClose={() => setSwitching(null)} onSubmit={confirmSwitch}>
      <p>O card <strong>{title}</strong> passa a usar <strong>{switching.name}</strong> (<code>{switching.id}</code>). {SWITCH_WARNING}</p>
      {!switching.back && <p className="modal-note">O componente pede de novo o que ainda não foi concedido a ele.</p>}
      {switching.problem && <p className="modal-error" role="alert">{switching.problem}</p>}
      <div className="modal-actions"><button type="button" onClick={() => setSwitching(null)}>Cancelar</button><button type="submit" disabled={switching.busy}>{switching.back ? 'Voltar ao original' : 'Trocar'}</button></div>
    </Modal></div>, document.body)}
    {ports}<div className="card-body nodrag nowheel">
      {reservation && <iframe key={reservation.instance} ref={frame} className="component-view" title={title} sandbox="allow-scripts" allow="" referrerPolicy="no-referrer" src={reservation.src} data-component-instance={reservation.instance}/>}
      <Shield active={active && visible}/>
      {pendingAction && context.decideAction && <ActionBand key={pendingAction.id} proposal={pendingAction} component={title}
        onApprove={() => context.decideAction!(pendingAction, true)} onDeny={() => context.decideAction!(pendingAction, false)}/>}</div>
    {typeof data.componentId === 'string' && <footer className="card-foot"><span>{data.componentId}</span></footer>}
  </article>
}
export function ComponentNode({ id, data, selected }: NodeProps) {
  return <ComponentBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected}/>
}
