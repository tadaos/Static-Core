import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { STUDIO_FILE_BYTES, type StudioFileInfo } from '../../../packages/protocol/components'
import { api } from '../api'
import { ComponentDialog } from '../menus/ComponentGrants'
import { SWITCH_WARNING } from '../menus/component-switch'
import { Modal } from '../menus/Modal'
import type { StudioEditor } from './editor'
import { MANIFEST, fileNameError, imageType, isBinary, studioErrorCode, studioErrorMessage, toBase64 } from './files'
import { manifestErrors, type ManifestError } from './manifest'
import { StudioPreview, type PreviewDraftControl } from './PreviewPanel'
import { NO_TABS, dirty, dirtyTabs, tabsReducer } from './tabs'

// The component studio, part (a) (plan T5): a full-screen modal over the app with the package's files on the left, the
// editor in the middle and the preview's place on the right (the preview itself is T6). Its keys stay its own: nothing
// typed here reaches the canvas, React Flow, the palette or a terminal; Ctrl+S saves the open file, Esc closes the
// studio only when the focus is outside the editor (inside, it is the editor's: the search panel, Esc then Tab).
// copyOf (C1, decision 5): the factory component Editar just copied this one from; the studio then says the canvas
// cards still use it and offers to switch the active workspace's ones.
export type StudioTarget = { componentId: string; name: string; notice?: string; copyOf?: { id: string; name: string } }
export type StudioSwitch = { cardsUsing(componentId: string): number; switchCards(from: string, to: string): Promise<{ switched: number; failed: number }> }
type Dialog = { kind: 'new' } | { kind: 'rename'; name: string } | { kind: 'delete'; name: string } | { kind: 'discard'; name: string } | { kind: 'close' } | { kind: 'component' }
const FOCUSABLE = 'button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[contenteditable="true"],[tabindex="0"]'
const LIMITS = { left: [140, 480], right: [200, 900] } as const
const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`

export default function Studio({ target, workspaceId, componentOf, switching, onClose }: { target: StudioTarget; workspaceId: string | undefined; componentOf(workspaceId: string, nodeId: string): string | undefined; switching?: StudioSwitch; onClose(): void }) {
  const { componentId } = target
  const [files, setFiles] = useState<StudioFileInfo[] | null>(null)
  const [state, dispatch] = useReducer(tabsReducer, NO_TABS)
  const stateRef = useRef(state); stateRef.current = state
  const [selected, setSelected] = useState<string | null>(null)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const dialogRef = useRef(dialog); dialogRef.current = dialog
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(target.notice ?? '')
  const [widths, setWidths] = useState({ left: 220, right: 420 })
  const [errors, setErrors] = useState<ManifestError[]>([])
  const [editorError, setEditorError] = useState('')
  const [ready, setReady] = useState(false)
  const root = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null), picker = useRef<HTMLInputElement>(null)
  const editor = useRef<StudioEditor | null>(null)
  const componentOfRef = useRef(componentOf); componentOfRef.current = componentOf
  // Files being written: a disk read meanwhile is the write's own, not someone else's change.
  const saving = useRef(new Set<string>())
  // The size each thumbnail was read at: read again only when it changed.
  const thumbSizes = useRef(new Map<string, number>())
  // B2: the preview's draft (Ctrl+Shift+Enter, Ao vivo, the band); a save confirmed takes its revision out of it.
  const draft = useRef<PreviewDraftControl | null>(null)

  // The package as it is on disk now: the list, each open tab (a clean one reloads, a dirty one may conflict) and the
  // thumbnails. One at a time; a call while one runs makes it run once more at the end.
  const refreshing = useRef<{ running: boolean; again: boolean }>({ running: false, again: false })
  const refresh = useCallback(async (): Promise<StudioFileInfo[] | null> => {
    if (refreshing.current.running) { refreshing.current.again = true; return null }
    refreshing.current.running = true
    let list: StudioFileInfo[] | null = null
    try {
      do {
        refreshing.current.again = false
        try { list = await api.studioFilesList(componentId) } catch (failure) { setError(studioErrorMessage(failure)); return null }
        setFiles(list)
        const names = new Set(list.map(file => file.name))
        for (const tab of stateRef.current.tabs) {
          if (saving.current.has(tab.name)) continue
          if (!names.has(tab.name)) { dispatch({ type: 'deleted', name: tab.name }); continue }
          try {
            const content = await api.studioFileRead(componentId, tab.name)
            if (content.encoding === 'utf8') dispatch({ type: 'disk', name: tab.name, content: content.data })
          } catch (failure) { if (studioErrorCode(failure) === 'component_not_found') dispatch({ type: 'deleted', name: tab.name }) }
        }
        for (const name of [...thumbSizes.current.keys()]) if (!names.has(name)) thumbSizes.current.delete(name)
        setThumbs(current => Object.fromEntries(Object.entries(current).filter(([name]) => names.has(name))))
        for (const file of list) {
          const type = imageType(file.name)
          if (!type || thumbSizes.current.get(file.name) === file.bytes) continue
          thumbSizes.current.set(file.name, file.bytes)
          void api.studioFileRead(componentId, file.name).then(content => {
            const data = content.encoding === 'base64' ? content.data : toBase64(new TextEncoder().encode(content.data))
            setThumbs(current => ({ ...current, [file.name]: `data:${type};base64,${data}` }))
          }, () => thumbSizes.current.delete(file.name))
        }
      } while (refreshing.current.again)
    } finally { refreshing.current.running = false }
    return list
  }, [componentId])

  const openFile = async (file: StudioFileInfo, focus = true) => {
    setSelected(file.name)
    if (file.kind === 'binary') return
    if (stateRef.current.tabs.some(tab => tab.name === file.name)) dispatch({ type: 'activate', name: file.name })
    else {
      try {
        const content = await api.studioFileRead(componentId, file.name)
        if (content.encoding !== 'utf8') return setError(`${file.name} não é UTF-8: não abre no editor.`)
        dispatch({ type: 'open', name: file.name, content: content.data })
      } catch (failure) { return setError(`${file.name}: ${studioErrorMessage(failure)}`) }
    }
    if (focus) requestAnimationFrame(() => editor.current?.focus())
  }
  // Writes the buffer as it is now; a file deleted on disk meanwhile (Manter o meu) is created again.
  const save = async (name: string) => {
    const tab = stateRef.current.tabs.find(each => each.name === name)
    if (!tab || saving.current.has(name)) return false
    // The draft's revisions taken until now are what this save covers (the disk has them or newer).
    const mark = draft.current?.mark() ?? 0
    // Clean already: the disk has this buffer, so a draft entry taken before now is stale.
    if (!dirty(tab) && !tab.conflict) { draft.current?.saved(name, mark); return true }
    const text = tab.text
    saving.current.add(name)
    try {
      try { await api.studioFileWrite(componentId, name, 'utf8', text) } catch (failure) {
        if (studioErrorCode(failure) !== 'component_not_found' || name === MANIFEST) throw failure
        await api.studioFileCreate(componentId, name, 'utf8', text)
      }
      dispatch({ type: 'saved', name, text }); setError('')
      // Only after the write was confirmed, and only for the revision written.
      draft.current?.saved(name, mark)
      return true
    } catch (failure) {
      setError(`${name}: ${studioErrorMessage(failure)}`)
      return false
    } finally {
      saving.current.delete(name)
      void refresh()
    }
  }
  const requestClose = () => {
    if (dialogRef.current) return
    if (dirtyTabs(stateRef.current).length) setDialog({ kind: 'close' })
    else onClose()
  }
  const closeTab = (name: string) => {
    const tab = stateRef.current.tabs.find(each => each.name === name)
    if (tab && dirty(tab)) setDialog({ kind: 'discard', name })
    else dispatch({ type: 'close', name })
  }
  // The window-level keys read the latest handlers through this.
  const latest = useRef({ save, requestClose, search: () => {} })
  latest.current = { save, requestClose, search: () => { if (stateRef.current.active) editor.current?.search() } }

  // Open: the package is read and its page (or else its manifest) opens; the preview reserves its own instance (its
  // reservation ends any other of this window, so no destroy here: it would run after the child's reserve). Close: the
  // preview ends, and the focus goes back where it was.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    void refresh().then(list => {
      const first = list?.find(file => file.name === 'index.html') ?? list?.find(file => file.name === MANIFEST)
      if (first) void openFile(first, false)
    })
    root.current?.querySelector<HTMLElement>('.studio-files button')?.focus()
    return () => { void api.studioPreviewDestroy().catch(() => {}); previous?.focus() }
  }, [])
  // The editor's chunk (CodeMirror), loaded on the first opening only.
  useEffect(() => {
    let cancelled = false
    void import('./editor').then(({ createEditor }) => {
      if (cancelled || !host.current) return
      editor.current = createEditor(host.current, (name, text) => dispatch({ type: 'edit', name, text }))
      setReady(true)
    }, failure => setEditorError(`O editor não carregou: ${String(failure)}`))
    return () => { cancelled = true; editor.current?.destroy(); editor.current = null }
  }, [])
  // A closed tab's editor state goes (a file opened again later starts fresh); then the active tab is shown.
  const known = useRef<string[]>([])
  useEffect(() => {
    const names = state.tabs.map(tab => tab.name)
    for (const name of known.current) if (!names.includes(name)) editor.current?.forget(name)
    known.current = names
  }, [state.tabs])
  const active = state.tabs.find(tab => tab.name === state.active)
  useEffect(() => { if (ready && active) editor.current?.show(active.name, active.text, active.version) }, [ready, active?.name, active?.version])
  // The manifest's errors, 300 ms after the typing stops.
  const manifestText = state.tabs.find(tab => tab.name === MANIFEST)?.text
  useEffect(() => {
    if (manifestText === undefined) { setErrors([]); return }
    const timer = setTimeout(() => setErrors(manifestErrors(manifestText, componentId)), 300)
    return () => clearTimeout(timer)
  }, [manifestText, componentId])
  // Changes on disk (an agent editing the folder): a card of this component tells it (component:changed), the preview
  // too once T6 has one, and coming back to the window reads the package again.
  useEffect(() => {
    const changed = api.onComponentChanged(event => { if (componentOfRef.current(event.node.workspaceId, event.node.nodeId) === componentId) void refresh() })
    const preview = api.onStudioPreviewChanged(() => void refresh())
    const focus = () => void refresh()
    window.addEventListener('focus', focus)
    return () => { changed(); preview(); window.removeEventListener('focus', focus) }
  }, [componentId, refresh])

  const focusables = () => [...(root.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(element => element.getClientRects().length > 0)
  // Taken first, on the window: Ctrl+S anywhere, Ctrl+F outside the editor (it opens the editor's search), and any key
  // while the focus is outside the studio (the body, after a click on nothing): Esc closes, Tab comes back in, the
  // rest goes nowhere. An open dialog of the studio handles its own keys (Modal).
  useEffect(() => {
    const capture = (event: KeyboardEvent) => {
      if (dialogRef.current) return
      const node = event.target instanceof Element ? event.target : null
      const inside = Boolean(node && root.current?.contains(node)), inEditor = Boolean(node?.closest('.cm-editor'))
      const letter = event.key.toLowerCase(), command = (event.ctrlKey || event.metaKey) && !event.altKey
      if (command && event.shiftKey && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); draft.current?.push(); return }
      if (command && letter === 's') { event.preventDefault(); event.stopPropagation(); const name = stateRef.current.active; if (name) void latest.current.save(name); return }
      if (command && letter === 'f' && !inEditor) { event.preventDefault(); event.stopPropagation(); latest.current.search(); return }
      if (inside) return
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); latest.current.requestClose() }
      else if (event.key === 'Tab') { event.preventDefault(); focusables()[0]?.focus() }
    }
    window.addEventListener('keydown', capture, true)
    return () => window.removeEventListener('keydown', capture, true)
  }, [])
  // Inside the studio, after the editor had its turn (it prevents what it handled: Tab indents, Esc closes its search):
  // nothing goes further up (the canvas, React Flow, the window's listeners), Esc outside the editor closes, Tab cycles
  // inside the studio.
  const keyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation()
    if (dialogRef.current || event.defaultPrevented) return
    const inEditor = event.target instanceof Element && Boolean(event.target.closest('.cm-editor'))
    if (event.key === 'Escape' && !inEditor) { event.preventDefault(); requestClose(); return }
    if (event.key !== 'Tab') return
    const items = focusables(), at = items.indexOf(document.activeElement as HTMLElement)
    if (!items.length) return
    if (event.shiftKey && at <= 0) { event.preventDefault(); items[items.length - 1].focus() }
    else if (!event.shiftKey && (at < 0 || at === items.length - 1)) { event.preventDefault(); items[0].focus() }
  }

  // The zones' widths: drag the separators, or focus one and use the arrows.
  const clamp = (side: 'left' | 'right', value: number) => Math.round(Math.min(side === 'right' ? Math.min(LIMITS.right[1], window.innerWidth * 0.5) : LIMITS.left[1], Math.max(LIMITS[side][0], value)))
  const drag = (side: 'left' | 'right') => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const start = event.clientX, from = widths[side]
    const move = (next: PointerEvent) => { const delta = next.clientX - start; setWidths(current => ({ ...current, [side]: clamp(side, from + (side === 'left' ? delta : -delta)) })) }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  const nudge = (side: 'left' | 'right') => (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0
    if (!step) return
    event.preventDefault()
    setWidths(current => ({ ...current, [side]: clamp(side, current[side] + (side === 'left' ? step : -step)) }))
  }

  const names = (files ?? []).map(file => file.name)
  const add = async (file: File | undefined) => {
    if (!file) return
    const problem = fileNameError(file.name, names)
    if (problem) return setError(`${file.name}: ${problem}`)
    if (file.size > STUDIO_FILE_BYTES) return setError(`${file.name}: passa de 2 MiB, o limite por arquivo.`)
    try {
      await api.studioFileCreate(componentId, file.name, 'base64', toBase64(new Uint8Array(await file.arrayBuffer())))
      setError(''); setSelected(file.name)
    } catch (failure) { setError(`${file.name}: ${studioErrorMessage(failure)}`) }
    void refresh()
  }
  // Exportar (T7): what is saved on disk; main writes the file where the user chose.
  const exportFile = () => {
    const unsaved = dirtyTabs(state).length > 0
    void api.studioExportSave(componentId).then(result => {
      if (result.saved) setNotice(unsaved ? 'Exportado o que está gravado no disco; as alterações não salvas ficaram de fora.' : 'Exportado.')
    }, failure => setError(`Exportar: ${studioErrorMessage(failure)}`))
  }
  const tabOf = (name: string) => state.tabs.find(tab => tab.name === name)
  const dirtyNow = useMemo(() => dirtyTabs(state), [state.tabs])
  const deleted = active?.conflict?.kind === 'deleted'

  return <div ref={root} className="studio nokey nodrag nowheel" role="dialog" aria-modal="true" aria-label={`Estúdio: ${target.name}`} onKeyDown={keyDown}>
    <header className="studio-head">
      <h2>Estúdio <b>{target.name}</b> <code>{componentId}</code></h2>
      <span className="studio-keys">Ctrl+S salva · Ctrl+Shift+Enter rascunho na prévia · Ctrl+F busca · Esc fora do editor fecha</span>
      <button type="button" disabled={!workspaceId} title={workspaceId ? 'Configurações e chaves deste componente no projeto aberto' : 'Abra um projeto para definir configurações e chaves'}
        onClick={() => setDialog({ kind: 'component' })}>Configurações e chaves</button>
      <button type="button" title="Salva o componente (o que está gravado no disco) num arquivo para compartilhar, sem configurações, chaves nem permissões" onClick={exportFile}>Exportar</button>
      <button type="button" onClick={requestClose}>Fechar</button>
    </header>
    {notice && <p className="studio-notice" role="status">{notice}<button type="button" onClick={() => setNotice('')}>Entendi</button></p>}
    {target.copyOf && switching && <CopyNotice copy={componentId} original={target.copyOf} workspaceId={workspaceId} switching={switching}/>}
    {error && <p className="studio-error" role="alert">{error}<button type="button" onClick={() => setError('')}>Fechar aviso</button></p>}
    <div className="studio-body" style={{ gridTemplateColumns: `${widths.left}px 6px minmax(240px,1fr) 6px ${widths.right}px` }}>
      <aside className="studio-files" aria-label="Arquivos do componente">
        <div className="studio-actions">
          <button type="button" onClick={() => setDialog({ kind: 'new' })}>Novo arquivo</button>
          <button type="button" onClick={() => picker.current?.click()}>Adicionar arquivo</button>
          <input ref={picker} type="file" hidden tabIndex={-1} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void add(file) }}/>
        </div>
        {files === null ? <p className="studio-muted">Lendo…</p> : <ul>
          {files.map(file => <li key={file.name}>
            <button type="button" className="studio-file" aria-current={selected === file.name || undefined} onClick={() => void openFile(file)}
              title={file.kind === 'binary' ? 'Binário: não abre no editor' : `Abrir ${file.name}`}>
              {thumbs[file.name] ? <img src={thumbs[file.name]} alt=""/> : <span className="studio-file-icon" aria-hidden="true">{file.name === MANIFEST ? '{}' : isBinary(file.name) ? '◆' : '‹›'}</span>}
              <span className="studio-file-name">{file.name}</span>
              {tabOf(file.name) && dirty(tabOf(file.name)!) && <span className="studio-dirty" aria-label="não salvo">●</span>}
              <small>{size(file.bytes)}</small>
            </button>
          </li>)}
        </ul>}
        {selected && selected !== MANIFEST && names.includes(selected) && <div className="studio-actions">
          <button type="button" onClick={() => setDialog({ kind: 'rename', name: selected })}>Renomear</button>
          <button type="button" onClick={() => setDialog({ kind: 'delete', name: selected })}>Excluir</button>
        </div>}
      </aside>
      <div className="studio-split" role="separator" aria-orientation="vertical" aria-label="Largura da lista de arquivos" tabIndex={0} onPointerDown={drag('left')} onKeyDown={nudge('left')}/>
      <section className="studio-center" aria-label="Editor">
        <div role="tablist" aria-label="Arquivos abertos" className="studio-tabs">
          {state.tabs.map(tab => <div key={tab.name} className="studio-tab" data-active={tab.name === state.active || undefined}>
            <button type="button" role="tab" aria-selected={tab.name === state.active} onClick={() => { dispatch({ type: 'activate', name: tab.name }); setSelected(tab.name) }}>
              {tab.name}{dirty(tab) && <span className="studio-dirty" aria-label="não salvo">●</span>}</button>
            <button type="button" className="studio-tab-close" aria-label={`Fechar ${tab.name}`} onClick={() => closeTab(tab.name)}>×</button>
          </div>)}
        </div>
        {active?.conflict && <div className="studio-conflict" role="alert">
          <span>{deleted ? `${active.name} foi excluído no disco; suas alterações não estão salvas.` : `${active.name} mudou no disco e você tem alterações não salvas.`}</span>
          <button type="button" onClick={() => dispatch({ type: 'keep', name: active.name })}>Manter o meu</button>
          <button type="button" onClick={() => dispatch({ type: 'reload', name: active.name })}>{deleted ? 'Descartar o meu' : 'Recarregar'}</button>
        </div>}
        <div ref={host} className="studio-editor" hidden={!active}/>
        {!active && <p className="studio-empty">{editorError || (ready ? 'Escolha um arquivo de texto à esquerda.' : 'Carregando o editor…')}</p>}
        {active?.name === MANIFEST && <div className="studio-problems" role="status" aria-label="Erros do manifesto">
          {errors.length ? <ul>{errors.map((item, at) => <li key={at}><code>{item.path}</code> {item.message}</li>)}</ul> : <p>Manifesto válido.</p>}
        </div>}
      </section>
      <div className="studio-split" role="separator" aria-orientation="vertical" aria-label="Largura da prévia" tabIndex={0} onPointerDown={drag('right')} onKeyDown={nudge('right')}/>
      <StudioPreview workspaceId={workspaceId} componentId={componentId} name={target.name} manifestText={manifestText}
        files={files ?? []} open={state.tabs} dirty={dirtyNow} control={draft}
        onSave={names => { void (async () => { for (const each of names) await save(each) })() }}/>
    </div>
    {dialog?.kind === 'new' && <FileName label="Novo arquivo" initial="" existing={names} onClose={() => setDialog(null)} submit={async name => {
      if (isBinary(name)) return 'Imagens e fontes entram por Adicionar arquivo.'
      try { await api.studioFileCreate(componentId, name) } catch (failure) { return studioErrorMessage(failure) }
      setDialog(null)
      // A refresh already running gives no list (it reads again at its end): the new file is empty text either way.
      const list = await refresh()
      void openFile(list?.find(each => each.name === name) ?? { name, bytes: 0, kind: 'text' })
      return null
    }}/>}
    {dialog?.kind === 'rename' && <FileName label={`Renomear ${dialog.name}`} initial={dialog.name} existing={names} renaming={dialog.name} onClose={() => setDialog(null)} submit={async name => {
      const from = dialog.name
      if (name === from) { setDialog(null); return null }
      if (isBinary(from) !== isBinary(name)) return 'Um binário continua binário (e um texto, texto): mantenha o tipo.'
      try { await api.studioFileRename(componentId, from, name) } catch (failure) { return studioErrorMessage(failure) }
      editor.current?.rename(from, name)
      dispatch({ type: 'renamed', from, to: name }); setSelected(name); setDialog(null)
      void refresh()
      return null
    }}/>}
    {dialog?.kind === 'delete' && <Modal label={`Excluir ${dialog.name}`} onClose={() => setDialog(null)} onSubmit={() => {
      const name = dialog.name
      void api.studioFileDelete(componentId, name).then(() => { dispatch({ type: 'close', name }); setSelected(null); setDialog(null); void refresh() },
        failure => { setError(`${name}: ${studioErrorMessage(failure)}`); setDialog(null) })
    }}>
      <p>{dialog.name} sai do pacote. Não dá para desfazer.{tabOf(dialog.name) && dirty(tabOf(dialog.name)!) ? ' As alterações não salvas se perdem.' : ''}</p>
      <div className="modal-actions"><button type="button" onClick={() => setDialog(null)}>Cancelar</button><button type="submit">Excluir</button></div>
    </Modal>}
    {dialog?.kind === 'discard' && <Modal label={`Fechar ${dialog.name}`} onClose={() => setDialog(null)} onSubmit={() => {
      const name = dialog.name
      void save(name).then(ok => { setDialog(null); if (ok) dispatch({ type: 'close', name }) })
    }}>
      <p>{dialog.name} tem alterações não salvas.</p>
      <div className="modal-actions"><button type="button" onClick={() => setDialog(null)}>Voltar</button>
        <button type="button" onClick={() => { dispatch({ type: 'close', name: dialog.name }); setDialog(null) }}>Descartar</button><button type="submit">Salvar e fechar</button></div>
    </Modal>}
    {dialog?.kind === 'close' && <Modal label="Fechar o estúdio" onClose={() => setDialog(null)} onSubmit={() => {
      void (async () => {
        let ok = true
        for (const tab of dirtyTabs(stateRef.current)) ok = await save(tab.name) && ok
        if (ok) onClose(); else setDialog(null)
      })()
    }}>
      <p>Há alterações não salvas em {dirtyTabs(state).map(tab => tab.name).join(', ')}.</p>
      <div className="modal-actions"><button type="button" onClick={() => setDialog(null)}>Voltar</button>
        <button type="button" onClick={onClose}>Descartar e fechar</button><button type="submit">Salvar e fechar</button></div>
    </Modal>}
    {dialog?.kind === 'component' && workspaceId && <ComponentDialog workspaceId={workspaceId} componentId={componentId} name={target.name} tab="settings" onClose={() => setDialog(null)}/>}
  </div>
}

// C1 (acabamentos, decision 5): not modal. The canvas cards keep the factory original; the button switches the active
// workspace's ones after a short confirmation in place (never "não perguntar"), one by one through main.
function CopyNotice({ copy, original, workspaceId, switching }: { copy: string; original: { id: string; name: string }; workspaceId: string | undefined; switching: StudioSwitch }) {
  const [phase, setPhase] = useState<'idle' | 'confirm' | 'busy' | 'hidden'>('idle')
  const [result, setResult] = useState('')
  const count = workspaceId ? switching.cardsUsing(original.id) : 0
  if (phase === 'hidden') return null
  const run = () => {
    setPhase('busy')
    void switching.switchCards(original.id, copy).then(({ switched, failed }) => {
      setPhase('idle')
      setResult(`${switched === 1 ? '1 card passou' : `${switched} cards passaram`} a usar ${copy}.${failed ? ` ${failed} não ${failed === 1 ? 'pôde' : 'puderam'} ser trocado${failed === 1 ? '' : 's'}; tente pelo menu do card.` : ''}`)
    }, () => { setPhase('idle'); setResult('A troca falhou; os cards continuam como estavam.') })
  }
  return <p className="studio-notice" role="status">
    {phase === 'confirm' ? <>Trocar {count === 1 ? '1 card' : `${count} cards`} deste projeto para {copy}? {SWITCH_WARNING}</>
      : <>Você está editando <code>{copy}</code>. Os cards do canvas continuam usando <code>{original.id}</code>.{result && ` ${result}`}</>}
    {phase === 'confirm' ? <><button type="button" onClick={run}>Trocar</button><button type="button" onClick={() => setPhase('idle')}>Cancelar</button></>
      : <>{count > 0 && <button type="button" disabled={phase === 'busy'} onClick={() => { setResult(''); setPhase('confirm') }}>Trocar {count === 1 ? '1 card' : `${count} cards`} neste workspace</button>}
        <button type="button" onClick={() => setPhase('hidden')}>Entendi</button></>}
  </p>
}

// A file's name for Novo arquivo and Renomear: checked as it is typed (the host's rules), then by the host on submit.
function FileName({ label, initial, existing, renaming, onClose, submit }: { label: string; initial: string; existing: string[]; renaming?: string; onClose(): void; submit(name: string): Promise<string | null> }) {
  const [name, setName] = useState(initial), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const problem = name && name !== renaming ? fileNameError(name, existing, renaming) : null
  return <Modal label={label} onClose={onClose} onSubmit={() => {
    const refused = name === renaming ? null : fileNameError(name, existing, renaming)
    if (refused) return setError(refused)
    setBusy(true)
    void submit(name).then(failure => { setBusy(false); if (failure) setError(failure) })
  }}>
    <label>Nome<input className="mono" value={name} autoFocus spellCheck={false} onChange={event => { setName(event.target.value.trim()); setError('') }}/></label>
    <p className="modal-note">Sem pastas; .html, .js, .css, .svg como texto; .png, .jpg, .webp, .woff2 entram por Adicionar arquivo.</p>
    {(error || problem) && <p className="modal-error" role="alert">{error || problem}</p>}
    <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit" disabled={busy}>{renaming ? 'Renomear' : 'Criar'}</button></div>
  </Modal>
}
