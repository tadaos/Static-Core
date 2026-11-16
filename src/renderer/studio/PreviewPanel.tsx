import { useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { COMPONENT_MESSAGE_RAW_BYTES, ComponentEventName, ComponentHandshake, ComponentManifest, ComponentReady, type ComponentLogLevel } from '../../../packages/protocol/components'
import type { StudioPreviewStatus } from '../../../packages/protocol'
import type { StudioFileInfo, StudioPreviewDraftIssue, StudioPreviewExposed } from '../../../packages/protocol/components'
import { NOT_LIVE } from '../menus/component-exposed'
import { ExposedTable } from '../menus/ExposedTable'
import { ComponentTheme } from '../../main/components/theme'
import { api } from '../api'
import { loadTheme } from '../theme'
import { DraftSession, LIVE_KEY, dirtyHash } from './draft'
import { MANIFEST, isBinary, studioErrorMessage } from './files'
import { manifestErrors } from './manifest'
import {
  LEVELS, NO_CONSOLE, SDK_EVENTS, SDK_MESSAGE_EVENT, SDK_METHODS, SIZE_MAX, SIZE_MIN, SIZE_PRESETS, clampSize, consoleReducer, filterLines, lineTime, lintedFile,
  manifestReference, messageLint, presetSize, previewMessageError, requestItems, requestSummary, sizeLabel, tokenSample, type RequestItem, type Size, type SizePreset
} from './preview'

// The studio's preview, part (b) (plan T6, §6.4 §12): the package as saved, in a sandboxed iframe of its own instance
// (kind preview, one per window), with the card's handshake (ready → hello → echo, the hello carrying preview: true).
// A change in the package (files or manifest, by the studio's save or the watcher) reserves again: the same pair keeps
// the session, so its grants survive. Its grants are the session's (memory only): the bar asks, nothing persisted is
// touched. Below it, the console (the SDK's relay) and the reference (SDK, tokens, the manifest's keys).
type Phase = 'none' | 'reserving' | 'loading' | 'connected' | 'error' | 'disconnected'
const PHASES: Record<Phase, string> = { none: 'Sem projeto', reserving: 'Abrindo…', loading: 'Conectando…', connected: 'Conectado', error: 'Falhou', disconnected: 'Desconectado' }
const TONES: Record<Phase, string> = { none: 'muted', reserving: 'progress', loading: 'progress', connected: 'ok', error: 'error', disconnected: 'muted' }
const clean = (error: unknown) => String(error instanceof Error ? error.message : error)
const ERRORS: Record<string, string> = {
  component_not_found: 'Componente não encontrado.',
  component_manifest_invalid: 'O manifesto salvo é inválido: corrija o component.json e salve para abrir a prévia.',
  component_handshake_failed: 'A página não completou a conexão com o app a tempo.',
  component_document_changed: 'O pacote mudou durante a conexão; recarregue.',
  component_transport_failed: 'A conexão com a prévia falhou.',
  component_permission_denied: 'O manifesto atual não pede isso.'
}
const message = (error: unknown) => ERRORS[clean(error).match(/\bcomponent_[a-z_]+/)?.[0] ?? ''] ?? 'A prévia não pôde ser aberta.'
const parseManifest = (text: string | undefined) => {
  if (text === undefined) return null
  try { const result = ComponentManifest.safeParse(JSON.parse(text)); return result.success ? result.data : null } catch { return null }
}

// B2 (acabamentos, decision 8): what the studio drives in the preview's draft. push: Ctrl+Shift+Enter (the dirty text
// buffers now, always sent); mark: taken when a save begins; saved: that save was confirmed (its revision leaves the
// draft, a later edit stays).
export type PreviewDraftControl = { push(): void; mark(): number; saved(name: string, mark: number): void }

export function StudioPreview({ workspaceId, componentId, name, manifestText, files = [], open = [], dirty = [], control, onSave }: {
  workspaceId: string | undefined; componentId: string; name: string
  // The manifest as the editor has it (unsaved edits included), for the reference; undefined when it is not open.
  manifestText: string | undefined
  // The package's files and the editor's open tabs (unsaved edits), for the reference's message lint.
  files?: readonly StudioFileInfo[]; open?: readonly { name: string; text: string }[]
  // B2: the dirty buffers (the draft's source), the studio's handle on the draft and its save (the band's Salvar).
  dirty?: readonly { name: string; text: string }[]; control?: { current: PreviewDraftControl | null }; onSave?(names: string[]): void
}) {
  const [attempt, setAttempt] = useState(0)
  const [reservation, setReservation] = useState<{ instance: string; src: string } | null>(null)
  const [phase, setPhase] = useState<Phase>('reserving')
  const [problem, setProblem] = useState('')
  const [saved, setSaved] = useState<string | undefined>(undefined)
  const [status, setStatus] = useState<StudioPreviewStatus | null>(null)
  const [grantError, setGrantError] = useState('')
  const [preset, setPreset] = useState<SizePreset>('default')
  const [free, setFree] = useState<Size>({ width: 320, height: 240 })
  const [resizing, setResizing] = useState(false)
  const [lines, dispatch] = useReducer(consoleReducer, NO_CONSOLE)
  const [shown, setShown] = useState<ReadonlySet<ComponentLogLevel>>(new Set(LEVELS))
  const [tab, setTab] = useState<'console' | 'exposed' | 'reference'>('console')
  // What this preview's instance exposes (plan decision 9): main's view, kept here only; no agent reads a preview.
  const [exposed, setExposed] = useState<StudioPreviewExposed | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const reservationRef = useRef(reservation); reservationRef.current = reservation
  const panel = useRef<HTMLElement>(null)
  const reload = () => setAttempt(value => value + 1)

  // B2 (decision 8): the draft. Ao vivo is off unless the user turned it on (remembered in this renderer).
  const [live, setLiveState] = useState(() => { try { return localStorage.getItem(LIVE_KEY) === '1' } catch { return false } })
  const setLive = (on: boolean) => { setLiveState(on); try { localStorage.setItem(LIVE_KEY, on ? '1' : '0') } catch { /* kept for this run */ } }
  // held: the names main serves from the draft now (the band); blocked: the draft's manifest issues (nothing runs).
  const [held, setHeld] = useState<string[]>([])
  const heldRef = useRef(held); heldRef.current = held
  const [blocked, setBlocked] = useState<StudioPreviewDraftIssue[] | null>(null)
  const blockedRef = useRef(blocked); blockedRef.current = blocked
  const [draftError, setDraftError] = useState('')
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty
  // The draft session (draft.ts): its answers land here. State setters are stable, so the first render's are enough.
  const session = useRef<DraftSession | null>(null)
  if (!session.current) session.current = new DraftSession({
    draft: (instance, texts) => api.studioPreviewDraft(instance, texts),
    clear: instance => api.studioPreviewDraftClear(instance),
    resume: instance => api.studioPreviewDraftResume(instance)
  }, {
    applied: (reserved, names) => {
      setHeld(names); setBlocked(null); setDraftError('')
      setReservation(reserved); setPhase('loading'); setStatus(null); setProblem(''); setExposed(null)
    },
    // Blocked (decision 6): the instance ended in main; the issues take the frame's place until a valid draft,
    // Descartar or Ver última prévia válida.
    blocked: issues => { setBlocked(issues); setReservation(null); setStatus(null); setExposed(null); setProblem(''); setPhase('error') },
    failed: error => setDraftError(`Rascunho na prévia: ${studioErrorMessage(error)}`)
  }, () => dirtyRef.current)
  const drafts = session.current
  const discard = () => drafts.discard()
  const resumeValid = () => drafts.resume()
  if (control) control.current = { push: () => drafts.push(), mark: () => drafts.mark(), saved: (file, mark) => drafts.saved(file, mark) }
  useEffect(() => () => { drafts.dispose(); if (control) control.current = null }, [])
  // Another project or component: another session in main, without a draft.
  useEffect(() => {
    drafts.reset()
    setHeld([]); setBlocked(null); setDraftError('')
  }, [workspaceId, componentId])
  // Ao vivo: 500 ms after the typing stops, only when the dirty buffers' hash changed since the last draft taken.
  const dirtyKey = useMemo(() => dirtyHash(dirty), [dirty])
  useEffect(() => { drafts.edited(live) }, [live, dirtyKey])

  // Reserve (again at each attempt: the same pair keeps the session) and read the saved manifest for its defaultSize.
  // While the draft blocks the preview, a reservation is refused (main keeps it blocked): the issues stay shown.
  useEffect(() => {
    let alive = true
    setReservation(null); setStatus(null); setProblem(''); setExposed(null)
    if (!workspaceId) { setPhase('none'); return }
    setPhase('reserving')
    void api.studioFileRead(componentId, MANIFEST).then(content => { if (alive && content.encoding === 'utf8') setSaved(content.data) }, () => {})
    void api.studioPreviewReserve(workspaceId, componentId).then(reserved => {
      if (!alive) return
      setReservation(reserved); setPhase('loading')
      // The same pair keeps main's draft; sent again while one is held (a session main ended outside the studio
      // would otherwise lose it while the band still says draft), and a draft refused meanwhile goes now.
      drafts.reserved(reserved.instance, heldRef.current.length > 0)
    }, error => { if (alive) { setPhase('error'); if (!blockedRef.current) setProblem(message(error)) } })
    return () => { alive = false }
  }, [workspaceId, componentId, attempt])
  // A session is per project: leaving this one (another project, the studio closing) ends it.
  useEffect(() => () => { void api.studioPreviewDestroy().catch(() => {}) }, [workspaceId])

  // The handshake, relayed only from this iframe (opaque origin) and only for its instance.
  useEffect(() => {
    if (!reservation) return
    let alive = true
    const current = () => alive && frame.current?.dataset.componentInstance === reservation.instance
    const failed = (error: unknown) => { if (current()) { setPhase('error'); setProblem(message(error)) } }
    const relay = (event: MessageEvent) => {
      const view = frame.current?.contentWindow
      if (!view || event.source !== view || event.origin !== 'null') return
      if (ComponentReady.safeParse(event.data).success) {
        void api.studioPreviewHello(reservation.instance).then(hello => { if (current() && frame.current?.contentWindow === view) view.postMessage(hello, '*') }, failed)
        return
      }
      const echo = ComponentHandshake.safeParse(event.data)
      if (echo.success && echo.data.instance === reservation.instance) void api.studioPreviewEcho(echo.data).then(() => {
        if (!current()) return
        setPhase(phase => phase === 'loading' ? 'connected' : phase)
        void api.studioPreviewStatus().then(next => { if (current() && next.instance === reservation.instance) setStatus(next) }, () => {})
      }, failed)
    }
    window.addEventListener('message', relay)
    return () => { alive = false; window.removeEventListener('message', relay) }
  }, [reservation])

  // Main's events for this window's preview: a package change reloads (files and manifest alike: the grants are the
  // session's, kept by the new reservation); an end outside the studio leaves the page cut off; Esc gives the focus back.
  useEffect(() => {
    const mine = (instance: string) => instance === reservationRef.current?.instance
    const changed = api.onStudioPreviewChanged(event => { if (mine(event.instance)) reload() })
    const revoked = api.onStudioPreviewRevoked(event => {
      if (!mine(event.instance)) return
      setPhase('disconnected'); setProblem('A prévia foi desconectada: a página tentou trocar de endereço, saiu do protocolo da ponte ou o projeto fechou.')
    })
    const escape = api.onStudioPreviewEscape(event => {
      // Only while the page has the focus: an escape() called with the focus elsewhere (the editor) moves nothing.
      if (!mine(event.instance) || document.activeElement !== frame.current) return
      frame.current?.blur()
      panel.current?.focus()
    })
    const log = api.onStudioPreviewLog(line => dispatch({ type: 'add', line }))
    const exposes = api.onStudioPreviewExposed(view => { if (mine(view.instance)) setExposed(view) })
    return () => { changed(); revoked(); escape(); log(); exposes() }
  }, [])

  const items = status ? requestItems(status.grants) : []
  const grant = (item: RequestItem, allowed: boolean) => {
    setGrantError('')
    void api.studioPreviewGrant(item.capability, allowed).then(next => { if (next.instance === reservationRef.current?.instance) setStatus(next) },
      error => setGrantError(`${item.label}: ${message(error)}`))
  }

  const binary = dirty.filter(tab => isBinary(tab.name)).map(tab => tab.name)
  const savedManifest = useMemo(() => parseManifest(saved), [saved])
  const size = presetSize(preset, savedManifest?.defaultSize, free)
  // Livre: the handle drags the frame's size; the page lets the pointer go meanwhile (it would swallow the moves).
  const drag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const start = { x: event.clientX, y: event.clientY }, from = size
    setPreset('free'); setResizing(true)
    const move = (next: PointerEvent) => setFree(clampSize({ width: from.width + next.clientX - start.x, height: from.height + next.clientY - start.y }))
    const up = () => { setResizing(false); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  const nudge = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]
    if (!delta) return
    event.preventDefault()
    setPreset('free'); setFree(clampSize({ width: size.width + delta[0], height: size.height + delta[1] }))
  }

  // Esc then (focus on the panel, outside the editor) closes the studio, as anywhere else in it.
  return <section ref={panel} className="studio-preview" aria-label="Prévia" tabIndex={-1}>
    <div className="studio-preview-bar">
      <h3>Prévia</h3>
      <small className="card-state"><i className={`state-dot tone-${TONES[phase]}`} aria-hidden/>{PHASES[phase]}</small>
      <button type="button" onClick={reload} disabled={!workspaceId}>Recarregar</button>
    </div>
    <div className="studio-preview-bar" role="group" aria-label="Rascunho na prévia">
      <label title="Manda as alterações não salvas à prévia 500 ms depois de parar de digitar"><input type="checkbox" checked={live} onChange={event => setLive(event.target.checked)}/> Ao vivo</label>
      <small className="studio-muted">{live ? 'Ao vivo recarrega a prévia e perde o estado dela.' : 'Ctrl+Shift+Enter manda o não salvo à prévia (recarrega e perde o estado dela).'}</small>
    </div>
    {held.length > 0 && !blocked && <p className="card-hint studio-draft-band" role="status">
      Prévia mostra rascunho não salvo
      <button type="button" onClick={() => onSave?.(held)}>Salvar (Ctrl+S)</button>
      <button type="button" onClick={discard}>Descartar rascunho</button>
    </p>}
    {binary.length > 0 && <p className="card-hint" role="status">{binary.join(', ')}: binário não salvo não vai para a prévia; ela usa o que está no disco.</p>}
    {draftError && <p className="card-hint" role="alert">{draftError}<button type="button" onClick={() => setDraftError('')}>Fechar aviso</button></p>}
    {blocked && <div className="studio-draft-blocked" role="alert">
      <p>O component.json do rascunho é inválido: a prévia não roda até corrigir (Ao vivo ou Ctrl+Shift+Enter manda de novo).</p>
      <ul className="studio-reference-errors">{blocked.map((item, at) => <li key={at}><code>{item.path.join('.') || '(raiz)'}</code> {item.message}</li>)}</ul>
      <button type="button" onClick={resumeValid}>Ver última prévia válida</button>
      <button type="button" onClick={discard}>Descartar rascunho</button>
    </div>}
    <div className="studio-preview-bar" role="group" aria-label="Tamanho da prévia">
      {SIZE_PRESETS.map(each => <button key={each.id} type="button" aria-pressed={preset === each.id} onClick={() => { if (each.id === 'free' && preset !== 'free') setFree(size); setPreset(each.id) }}>{each.label}</button>)}
      <span className="studio-preview-size" aria-live="polite">{sizeLabel(size)}</span>
    </div>
    {items.length > 0 && <div className="studio-requests" role="group" aria-label="Pedidos da prévia nesta sessão">
      <p>{requestSummary(items)} <small>(só nesta sessão do estúdio; as permissões dos cards não mudam)</small></p>
      <ul>{items.map(item => <li key={item.capability}>
        <code>{item.label}</code>
        {item.secret
          ? <label><input type="checkbox" checked={item.decision === 'allowed'} onChange={event => grant(item, event.target.checked)}/> usar chave nesta sessão</label>
          : <span role="group" aria-label={item.label}>
            <button type="button" aria-pressed={item.decision === 'allowed'} onClick={() => grant(item, true)}>Permitir</button>
            <button type="button" aria-pressed={item.decision === 'denied'} onClick={() => grant(item, false)}>Negar</button>
          </span>}
      </li>)}</ul>
      {grantError && <p className="studio-requests-error" role="alert">{grantError}</p>}
    </div>}
    {problem && <p className="card-hint" role="status">{problem}</p>}
    {phase === 'none' && <p className="studio-muted">Abra um projeto para ver a prévia: ela roda no projeto ativo.</p>}
    <div className="studio-stage">
      {reservation && <div className="studio-frame" style={{ width: size.width, height: size.height }} data-resizing={resizing || undefined}>
        <iframe key={reservation.instance} ref={frame} className="component-view" title={`Prévia: ${name}`} sandbox="allow-scripts" allow="" referrerPolicy="no-referrer" src={reservation.src} data-component-instance={reservation.instance}/>
        <div className="studio-frame-handle" role="slider" tabIndex={0} aria-label="Tamanho livre da prévia (setas)" aria-valuemin={SIZE_MIN} aria-valuemax={SIZE_MAX} aria-valuenow={size.width} aria-valuetext={sizeLabel(size)} onPointerDown={drag} onKeyDown={nudge}/>
      </div>}
    </div>
    <div className="studio-dock">
      <div role="tablist" aria-label="Console e referência" className="studio-dock-tabs">
        <button type="button" role="tab" aria-selected={tab === 'console'} onClick={() => setTab('console')}>Console{lines.lines.length ? ` (${lines.lines.length})` : ''}</button>
        <button type="button" role="tab" aria-selected={tab === 'exposed'} onClick={() => setTab('exposed')}>Exposto{phase === 'connected' && exposed?.keys.length ? ` (${exposed.keys.filter(item => item.value !== null).length})` : ''}</button>
        <button type="button" role="tab" aria-selected={tab === 'reference'} onClick={() => setTab('reference')}>Referência</button>
        {tab === 'console' && <span className="studio-dock-tools">
          {LEVELS.map(level => <label key={level}><input type="checkbox" checked={shown.has(level)} onChange={event => setShown(current => {
            const next = new Set(current); if (event.target.checked) next.add(level); else next.delete(level); return next
          })}/> {level}</label>)}
          <button type="button" onClick={() => dispatch({ type: 'clear' })}>Limpar</button>
        </span>}
      </div>
      {tab === 'console' ? <Console lines={filterLines(lines.lines, shown)}/>
        : tab === 'exposed' ? <Exposed view={phase === 'connected' ? exposed : null} instance={phase === 'connected' ? reservation?.instance ?? null : null}/>
          : <Reference componentId={componentId} manifestText={manifestText ?? saved} files={files} open={open}/>}
    </div>
  </section>
}

function Console({ lines }: { lines: ReturnType<typeof filterLines> }) {
  const list = useRef<HTMLOListElement>(null)
  // Follows the newest line while the view is at the bottom.
  const last = lines[lines.length - 1]?.id
  useEffect(() => {
    const element = list.current
    if (element && element.scrollHeight - element.scrollTop - element.clientHeight < 48) element.scrollTop = element.scrollHeight
  }, [last])
  if (!lines.length) return <p className="studio-muted">Nada no console. console.log, erros e rejeições da página aparecem aqui.</p>
  return <ol ref={list} className="studio-console" aria-label="Console da prévia">
    {lines.map(line => <li key={line.id} data-level={line.level}><time>{lineTime(line.at)}</time><b>{line.level}</b><span>{line.text}</span></li>)}
  </ol>
}

// view: the connected preview's (null: no live instance). instance: the connected preview's, for the test message.
function Exposed({ view, instance }: { view: StudioPreviewExposed | null; instance: string | null }) {
  return <div className="studio-exposed">
    <p className="studio-muted">O que a prévia publica com staticcore.expose. Fica neste estúdio: nenhum agente lê a prévia (ela não tem card).</p>
    <TestMessage instance={instance}/>
    {!view ? <p className="studio-muted">{NOT_LIVE}</p>
      : view.keys.length ? <ExposedTable keys={view.keys} label="Valores expostos pela prévia"/>
        : <p className="studio-muted">A prévia ainda não expôs nada.</p>}
  </div>
}

// Enviar mensagem de teste (plan decision 7): only to this window's live preview, by its own route (main checks the
// instance against the window's preview and sends from the reserved test sender, never a real agent). Texto: the
// payload is the string; JSON: main parses it. The result is shown as text.
function TestMessage({ instance }: { instance: string | null }) {
  const [kind, setKind] = useState<'text' | 'json'>('json')
  const [data, setData] = useState('{"contador": 5}')
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setResult(null) }, [instance])
  const submit = () => {
    if (!instance || busy) return
    setBusy(true); setResult(null)
    void api.studioPreviewMessage(instance, kind, data).then(() => setResult({ ok: true, text: 'Entregue à prévia (o app postou; não quer dizer que ela processou).' }),
      error => setResult({ ok: false, text: previewMessageError(error) })).finally(() => setBusy(false))
  }
  return <div className="studio-message-test" role="group" aria-label="Enviar mensagem de teste">
    <strong>Enviar mensagem de teste</strong>
    <small className="studio-muted">Chega em staticcore.on('message') com from {'{'}agentId: 'preview', name: 'Teste'{'}'}; só para esta prévia, nunca para um card.</small>
    <div role="radiogroup" aria-label="Formato da mensagem">
      <label><input type="radio" name="studio-message-kind" checked={kind === 'text'} onChange={() => setKind('text')}/> Texto</label>
      <label><input type="radio" name="studio-message-kind" checked={kind === 'json'} onChange={() => setKind('json')}/> JSON</label>
    </div>
    <textarea aria-label="Conteúdo da mensagem de teste" spellCheck={false} value={data} maxLength={COMPONENT_MESSAGE_RAW_BYTES} onChange={event => setData(event.target.value)}/>
    <div><button type="button" disabled={!instance || busy} onClick={submit}>Enviar</button>
      {!instance && <small className="studio-muted">A prévia precisa estar conectada.</small>}
      {result && <small role="status" className={result.ok ? undefined : 'studio-requests-error'}>{result.text}</small>}</div>
  </div>
}

function Reference({ componentId, manifestText, files, open }: { componentId: string; manifestText: string | undefined; files: readonly StudioFileInfo[]; open: readonly { name: string; text: string }[] }) {
  // The lint reads the scripts and pages: the editor's text for an open tab, the saved one otherwise (read again when
  // the package's files change).
  const [saved, setSaved] = useState<Record<string, string>>({})
  const linted = files.filter(file => file.kind === 'text' && lintedFile(file.name))
  const filesKey = linted.map(file => `${file.name}:${file.bytes}`).join('|')
  useEffect(() => {
    let alive = true
    setSaved({})
    for (const file of linted) void api.studioFileRead(componentId, file.name).then(content => {
      if (alive && content.encoding === 'utf8') setSaved(current => ({ ...current, [file.name]: content.data }))
    }, () => {})
    return () => { alive = false }
  }, [componentId, filesKey])
  const openText = new Map(open.map(tab => [tab.name, tab.text]))
  const sources = [...new Set([...linted.map(file => file.name), ...open.map(tab => tab.name).filter(lintedFile)])].map(each => openText.get(each) ?? saved[each] ?? '')
  // The same derivation main serves as theme.css, from the theme this renderer applied.
  const tokens = useMemo(() => {
    const { name: _name, ...input } = loadTheme()
    const theme = new ComponentTheme(); theme.set(input)
    return Object.entries(theme.tokens())
  }, [])
  const manifest = parseManifest(manifestText)
  const errors = manifestText === undefined ? [] : manifestErrors(manifestText, componentId)
  const declared = manifestReference(manifest)
  const lint = errors.length ? null : messageLint(manifest, sources)
  return <div className="studio-reference">
    <h4>Manifesto</h4>
    {manifestText === undefined ? <p className="studio-muted">Lendo…</p> : errors.length
      ? <ul className="studio-reference-errors">{errors.map((item, at) => <li key={at}><code>{item.path}</code> {item.message}</li>)}</ul>
      : <p className="studio-reference-ok">Manifesto válido.</p>}
    {lint && <p className="studio-reference-warning" role="status"><strong>Aviso:</strong> {lint}</p>}
    <h4>Configurações (settings)</h4>
    {declared.settings.length ? <dl>{declared.settings.map(setting => <div key={setting.key}><dt><code>{setting.key}</code></dt><dd>{setting.type} · {setting.label}{setting.required ? ' · obrigatória' : ''}</dd></div>)}</dl>
      : <p className="studio-muted">Nenhuma declarada.</p>}
    <h4>Chaves (secrets)</h4>
    {declared.secrets.length ? <dl>{declared.secrets.map(secret => <div key={secret.key}><dt><code>{secret.key}</code></dt><dd>{secret.header} · {secret.label} · {secret.origins.join(', ')}{secret.required ? ' · obrigatória' : ''}{secret.fields ? ` · em partes: ${secret.fields.join(', ')}` : ''}</dd></div>)}</dl>
      : <p className="studio-muted">Nenhuma declarada.</p>}
    <h4>Exposes</h4>
    {declared.exposes.length ? <dl>{declared.exposes.map(expose => <div key={expose.key}><dt><code>{expose.key}</code></dt><dd>{expose.label}{expose.description ? ` · ${expose.description}` : ''}</dd></div>)}</dl>
      : <p className="studio-muted">Nenhum declarado (staticcore.expose aceita chaves não declaradas).</p>}
    <h4>Mensagens (messages)</h4>
    {declared.messages ? <p>Aceita mensagens dos agentes ligados ao card: {declared.messages.description}</p>
      : <p className="studio-muted">Não declaradas: nenhum agente consegue enviar mensagens a este componente.</p>}
    <h4>SDK v1 (window.staticcore)</h4>
    <dl>{SDK_METHODS.map(([call, text]) => <div key={call}><dt><code>{call}</code></dt><dd>{text}</dd></div>)}</dl>
    <h4>Eventos (on)</h4>
    <dl>{ComponentEventName.options.map(event => <div key={event}><dt><code>{event}</code></dt><dd>{SDK_EVENTS[event]}</dd></div>)}
      <div><dt><code>message</code></dt><dd>{SDK_MESSAGE_EVENT}</dd></div></dl>
    <h4>Tokens (/__sdk/theme.css)</h4>
    <dl className="studio-tokens">{tokens.map(([token, value]) => {
      const kind = tokenSample(token, value)
      return <div key={token}><dt><code>{token}</code></dt><dd>
        {kind === 'color' && <i className="studio-swatch" style={{ background: value }} aria-hidden/>}
        {kind === 'radius' && <i className="studio-swatch" style={{ borderRadius: value, background: 'transparent' }} aria-hidden/>}
        {kind === 'font' && <span style={{ fontFamily: value }} aria-hidden>Aa </span>}
        <code>{value}</code></dd></div>
    })}</dl>
  </div>
}
