import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { ComponentListing } from '../../../packages/protocol'
import { api } from '../api'
import { Modal } from '../menus/Modal'
import { componentIdError, componentNameError, studioErrorCode, studioErrorMessage, suggestId } from './files'
import type { StudioTarget } from './Studio'

// The studio's own chunk (it loads the editor's in turn): the app's start pays for neither.
const Studio = lazy(() => import('./Studio'))

// Where the studio opens from (the Customizados menu, the command palette): one event, handled by the one host the app
// mounts. While the studio is open, a new request is ignored (its overlay covers both anyway).
export type StudioRequest = { kind: 'new' } | { kind: 'pick' } | { kind: 'edit'; component: ComponentListing }
const EVENT = 'stcore:studio'
export function openStudio(request: StudioRequest) { window.dispatchEvent(new CustomEvent<StudioRequest>(EVENT, { detail: request })) }

// workspaceId: the active project, where the preview runs (none open: no preview).
export function StudioHost({ workspaceId, componentOf }: { workspaceId: string | undefined; componentOf(workspaceId: string, nodeId: string): string | undefined }) {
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
    {request && <div className="nokey nodrag nowheel">
      {request.kind === 'new' && <NewComponent onClose={() => setRequest(null)} onCreated={start}/>}
      {request.kind === 'pick' && <PickComponent onClose={() => setRequest(null)} onPick={component => component.factory ? setRequest({ kind: 'edit', component }) : start({ componentId: component.id, name: component.name })}/>}
      {request.kind === 'edit' && <DuplicateFactory component={request.component} onClose={() => setRequest(null)} onDuplicated={start}/>}
    </div>}
    {target && <Suspense fallback={<div className="studio studio-loading" role="status">Carregando o estúdio…</div>}>
      <Studio key={target.componentId} target={target} workspaceId={workspaceId} componentOf={componentOf} onClose={() => setTarget(null)}/>
    </Suspense>}
  </>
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
      componentId: copy.id, name: `${component.name} (cópia)`.slice(0, 80),
      notice: `Esta é uma cópia de ${component.name} (${component.id}). Os cards que já existem continuam usando o original.`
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
