import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { ComponentListing } from '../../../packages/protocol'
import { STUDIO_IMPORT_BYTES, type StudioImportPreview } from '../../../packages/protocol/components'
import { api } from '../api'
import { SECRET_PROMISE } from '../menus/ComponentGrants'
import { Modal } from '../menus/Modal'
import { componentIdError, componentNameError, studioErrorCode, studioErrorMessage, suggestId } from './files'
import { REPLACE_WARNING, importReview } from './import-review'
import type { StudioSwitch, StudioTarget } from './Studio'

// The studio's own chunk (it loads the editor's in turn): the app's start pays for neither.
const Studio = lazy(() => import('./Studio'))

// Where the studio opens from (the Customizados menu, the command palette): one event, handled by the one host the app
// mounts. While the studio is open, a new request is ignored (its overlay covers both anyway).
export type StudioRequest = { kind: 'new' } | { kind: 'pick' } | { kind: 'edit'; component: ComponentListing }
const EVENT = 'stcore:studio'
export function openStudio(request: StudioRequest) { window.dispatchEvent(new CustomEvent<StudioRequest>(EVENT, { detail: request })) }

// workspaceId: the active project, where the preview runs (none open: no preview).
export function StudioHost({ workspaceId, componentOf, ...switching }: { workspaceId: string | undefined; componentOf(workspaceId: string, nodeId: string): string | undefined } & StudioSwitch) {
  const [request, setRequest] = useState<StudioRequest | null>(null)
  const [target, setTarget] = useState<StudioTarget | null>(null)
  const open = useRef(false); open.current = Boolean(target)
  useEffect(() => {
    const listener = (event: Event) => {
      if (open.current) return
      const detail = (event as CustomEvent<StudioRequest>).detail
      // A user package opens at once; a factory one asks first (it is duplicated).
      if (detail.kind === 'edit' && !detail.component.factory) { setRequest(null); setTarget({ componentId: detail.component.id, name: detail.component.name }); return }
      setRequest(detail)
    }
    window.addEventListener(EVENT, listener)
    return () => window.removeEventListener(EVENT, listener)
  }, [])
  const start = (next: StudioTarget) => { setRequest(null); setTarget(next) }
  return <>
    <ImportFlow/>
    {request && <div className="nokey nodrag nowheel">
      {request.kind === 'new' && <NewComponent onClose={() => setRequest(null)} onCreated={start}/>}
      {request.kind === 'pick' && <PickComponent onClose={() => setRequest(null)} onPick={component => component.factory ? setRequest({ kind: 'edit', component }) : start({ componentId: component.id, name: component.name })}/>}
      {request.kind === 'edit' && <DuplicateFactory component={request.component} onClose={() => setRequest(null)} onDuplicated={start}/>}
    </div>}
    {target && <Suspense fallback={<div className="studio studio-loading" role="status">Carregando o estúdio…</div>}>
      <Studio key={target.componentId} target={target} workspaceId={workspaceId} componentOf={componentOf} switching={switching} onClose={() => setTarget(null)}/>
    </Suspense>}
  </>
}

// Importar (plan T7, decision 8): from the Customizados menu and the palette (main's open dialog), or a .json dropped
// on the canvas (its text, read here). Nothing installs before the review: studio:import-inspect validates it and the
// screen shows what it asks for; Instalar only then calls studio:import (replace as the review said).
export type ImportRequest = { kind: 'pick' } | { kind: 'file'; name: string; text: string } | { kind: 'refused'; message: string }
const IMPORT = 'stcore:import'
export function openImport(request: ImportRequest = { kind: 'pick' }) { window.dispatchEvent(new CustomEvent<ImportRequest>(IMPORT, { detail: request })) }
// A file dropped on the canvas: one .json within the raw limit, else why not.
export async function importDropped(files: ArrayLike<File>) {
  const file = files.length === 1 ? files[0] : null
  if (!file || !/\.json$/i.test(file.name)) return openImport({ kind: 'refused', message: 'Solte um único arquivo .json de componente (exportado pelo staticCore).' })
  if (file.size > STUDIO_IMPORT_BYTES) return openImport({ kind: 'refused', message: `${file.name}: passa de 24 MiB, o limite de importação.` })
  try { openImport({ kind: 'file', name: file.name, text: (await file.text()).replace(/^﻿/, '') }) } catch { openImport({ kind: 'refused', message: `${file.name}: não foi possível ler o arquivo.` }) }
}
const importFailure = (error: unknown) => {
  const code = studioErrorCode(error)
  if (code === 'component_import_invalid' || code === 'component_manifest_invalid' || code === 'component_protocol_invalid') return 'O arquivo não é um componente válido do staticCore (formato, manifesto ou arquivos).'
  if (code === 'component_readonly') return 'Esse id é de um componente de fábrica, que não pode ser substituído.'
  if (code === 'component_exists') return 'Um componente com esse id foi instalado enquanto você revisava; importe de novo para revisar a substituição.'
  return studioErrorMessage(error)
}
type ImportState = { kind: 'review'; name: string; text: string; preview: StudioImportPreview } | { kind: 'failed'; message: string } | { kind: 'done'; id: string; name: string; replaced: boolean }
function ImportFlow() {
  const [state, setState] = useState<ImportState | null>(null)
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState('')
  const live = useRef(0)
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<ImportRequest>).detail, turn = ++live.current
      setProblem(''); setBusy(false)
      if (detail.kind === 'refused') return setState({ kind: 'failed', message: detail.message })
      setState(null)
      void (async () => {
        const file = detail.kind === 'file' ? detail : await api.studioImportOpen()
        if (!file || turn !== live.current) return
        try {
          const preview = await api.studioImportInspect(file.text)
          if (turn === live.current) setState({ kind: 'review', name: file.name, text: file.text, preview })
        } catch (error) { if (turn === live.current) setState({ kind: 'failed', message: `${file.name}: ${importFailure(error)}` }) }
      })().catch(error => { if (turn === live.current) setState({ kind: 'failed', message: importFailure(error) }) })
    }
    window.addEventListener(IMPORT, listener)
    return () => window.removeEventListener(IMPORT, listener)
  }, [])
  const close = () => { live.current++; setState(null); setBusy(false); setProblem('') }
  if (!state) return null
  if (state.kind === 'failed') return <div className="nokey nodrag nowheel"><Modal label="Importar componente" onClose={close} onSubmit={close}>
    <p className="modal-error" role="alert">{state.message}</p>
    <div className="modal-actions"><button type="submit">Fechar</button></div>
  </Modal></div>
  if (state.kind === 'done') return <div className="nokey nodrag nowheel"><Modal label="Componente instalado" onClose={close} onSubmit={close}>
    <p>{state.name} (<code>{state.id}</code>) {state.replaced ? 'substituiu o instalado' : 'foi instalado'}. Ele já aparece em Customizados.</p>
    <div className="modal-actions"><button type="button" onClick={() => { close(); openStudio({ kind: 'edit', component: { id: state.id, name: state.name, icon: 'component' } }) }}>Abrir no estúdio</button><button type="submit">Fechar</button></div>
  </Modal></div>
  const review = importReview(state.preview), { text } = state
  const install = () => {
    if (busy) return
    const turn = live.current
    setBusy(true); setProblem('')
    void api.studioImport(text, review.replaces).then(installed => { if (turn === live.current) { setBusy(false); setState({ kind: 'done', id: installed.id, name: review.name, replaced: installed.replaced }) } },
      error => { if (turn === live.current) { setBusy(false); setProblem(importFailure(error)) } })
  }
  return <div className="nokey nodrag nowheel"><Modal label="Importar componente" onClose={close} onSubmit={install}>
    {review.replaces && <p className="import-warning" role="alert"><strong>Atenção:</strong> {REPLACE_WARNING}</p>}
    <div className="import-review">
      <dl>
        <dt>Arquivo</dt><dd>{state.name}</dd>
        <dt>Nome</dt><dd>{review.name}</dd>
        <dt>Id</dt><dd><code>{review.id}</code></dd>
        <dt>Ícone</dt><dd>{review.icon}</dd>
        <dt>Tamanho inicial</dt><dd>{review.size}</dd>
      </dl>
      <h3>Pede acesso a</h3>
      {review.requests.length ? <ul>{review.requests.map(item => <li key={item}>{item}</li>)}</ul> : <p className="modal-note">Nada além de mostrar a página.</p>}
      <p className="modal-note">Cada acesso ainda é permitido ou negado por você, no card, em Permissões.</p>
      {review.origin && <p className="modal-note">{review.origin}</p>}
      {review.secrets.length > 0 && <><h3>Chaves</h3><ul>{review.secrets.map(secret => <li key={secret.key}>
        <strong>{secret.label}</strong> <code>{secret.key}</code><small>header {secret.header}: <code>{secret.format}</code> · para {secret.origins.join(', ')}</small></li>)}</ul>
        <p className="modal-note">{SECRET_PROMISE}</p></>}
      {review.settings.length > 0 && <><h3>Configurações</h3><ul>{review.settings.map(setting => <li key={setting.key}>
        <strong>{setting.label}</strong> <code>{setting.key}</code><small>{setting.type}{setting.detail ? ` · ${setting.detail}` : ''}</small></li>)}</ul></>}
      <h3>Arquivos ({review.files.length}, {review.total})</h3>
      <ul className="import-files">{review.files.map(file => <li key={file.name}><code>{file.name}</code><small>{file.size}</small></li>)}</ul>
    </div>
    {problem && <p className="modal-error" role="alert">{problem}</p>}
    <div className="modal-actions"><button type="button" onClick={close}>Cancelar</button><button type="submit" disabled={busy}>{review.replaces ? 'Substituir e instalar' : 'Instalar'}</button></div>
  </Modal></div>
}

function NewComponent({ onClose, onCreated }: { onClose(): void; onCreated(target: StudioTarget): void }) {
  const [name, setName] = useState(''), [id, setId] = useState(''), [touched, setTouched] = useState(false)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const shownId = touched ? id : suggestId(name)
  return <Modal label="Novo componente" onClose={onClose} onSubmit={() => {
    const refused = componentNameError(name) ?? componentIdError(shownId)
    if (refused) return setError(refused)
    setBusy(true)
    void api.studioCreate(shownId, name.trim()).then(created => onCreated({ componentId: created.id, name: name.trim() }), failure => {
      setBusy(false); setError(studioErrorCode(failure) === 'component_exists' ? 'Já existe um componente com esse id.' : studioErrorMessage(failure))
    })
  }}>
    <label>Nome<input value={name} maxLength={80} onChange={event => { setName(event.target.value); setError('') }}/></label>
    <label>Id<input className="mono" value={shownId} maxLength={64} spellCheck={false} onChange={event => { setTouched(true); setId(event.target.value.trim()); setError('') }}/></label>
    <p className="modal-note">Começa pelo modelo Olá (component.json e index.html), em sua pasta de componentes.</p>
    {error && <p className="modal-error" role="alert">{error}</p>}
    <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit" disabled={busy}>Criar e editar</button></div>
  </Modal>
}

function DuplicateFactory({ component, onClose, onDuplicated }: { component: ComponentListing; onClose(): void; onDuplicated(target: StudioTarget): void }) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  return <Modal label={`Editar ${component.name}`} onClose={onClose} onSubmit={() => {
    setBusy(true)
    void api.studioDuplicate(component.id).then(copy => onDuplicated({
      // C1: the studio says the cards keep the original and offers to switch them (CopyNotice).
      componentId: copy.id, name: `${component.name} (cópia)`.slice(0, 80), copyOf: { id: component.id, name: component.name }
    }), failure => { setBusy(false); setError(studioErrorMessage(failure)) })
  }}>
    <p>{component.name} é de fábrica e não pode ser editado. O estúdio cria uma cópia, <code>{component.id}-copy</code>, para você editar; os cards que já existem continuam usando o original.</p>
    {error && <p className="modal-error" role="alert">{error}</p>}
    <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit" disabled={busy}>Duplicar e editar</button></div>
  </Modal>
}

function PickComponent({ onClose, onPick }: { onClose(): void; onPick(component: ComponentListing): void }) {
  const [items, setItems] = useState<ComponentListing[] | null>(null), [chosen, setChosen] = useState('')
  useEffect(() => {
    void api.componentsList().then(list => { const valid = list.filter(item => !item.error); setItems(valid); setChosen(valid[0]?.id ?? '') }, () => setItems([]))
  }, [])
  return <Modal label="Editar componente" onClose={onClose} onSubmit={() => { const item = items?.find(each => each.id === chosen); if (item) onPick(item) }}>
    {items === null ? <p className="modal-note">Lendo…</p> : !items.length ? <p className="modal-note">Nenhum componente instalado. Use Novo componente.</p>
      : <label>Componente<select value={chosen} onChange={event => setChosen(event.target.value)}>
        {items.map(item => <option key={item.id} value={item.id}>{item.name} ({item.id}){item.factory ? ' · fábrica' : ''}</option>)}</select></label>}
    <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit" disabled={!chosen}>Editar</button></div>
  </Modal>
}
