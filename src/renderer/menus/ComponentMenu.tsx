import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { ComponentListing } from '../../../packages/protocol'
import { api } from '../api'
import type { ToolKind } from '../canvas/DrawLayer'
import { studioErrorMessage } from '../studio/files'
import { openImport, openStudio } from '../studio/StudioHost'
import { CredentialManager } from './ComponentGrants'
import { Modal } from './Modal'

// The floating menu of components (A1a): choosing a type turns the canvas into its drawing tool. Custom components
// (§6.4) are the packages installed in the app's components folder, read each time the menu opens; a refused package
// is listed, disabled, with why. Credenciais… opens the credential manager (B2 part 2) with no component, the same
// dialog as from a component's permissions.
export function ComponentMenu({ tool, disabled, choose }: { tool: ToolKind | null; disabled: boolean; choose(tool: ToolKind | null): void }) {
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState<ComponentListing[] | null>(null)
  const [credentials, setCredentials] = useState(false)
  const [deleting, setDeleting] = useState<ComponentListing | null>(null)
  const pick = (kind: ToolKind) => { setOpen(false); choose(kind) }
  const toggle = () => {
    if (open) return setOpen(false)
    setOpen(true); setCustom(null)
    void api.componentsList().then(setCustom, () => setCustom([]))
  }
  // The prototype's dock (top centre of the canvas): one icon per built-in kind, then, past a rule, the full menu.
  return <nav className="component-dock" aria-label="Adicionar componente">
    {QUICK.map(([kind, icon, name]) => <button key={kind} aria-label={`Adicionar ${name}`} title={`Adicionar ${name}: desenhe sua área no canvas`} aria-pressed={tool === kind} disabled={disabled}
      onClick={() => { setOpen(false); choose(tool === kind ? null : kind) }}>{icon}</button>)}
    <div className="component-menu card-menu" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false) }} onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}>
    <button aria-label="Componentes" title={tool ? 'Cancelar desenho' : 'Todos os componentes: escolha um e desenhe sua área no canvas'} aria-haspopup="menu" aria-expanded={open} aria-pressed={Boolean(tool)} disabled={disabled}
      onClick={() => tool ? choose(null) : toggle()}>{tool ? '✕' : '▥ +'}</button>
    {open && <div role="menu" aria-label="Componentes">
      <button role="menuitem" onClick={() => pick('terminal')}>Terminal</button>
      <button role="menuitem" onClick={() => pick('note')}>Nota</button>
      <button role="menuitem" onClick={() => pick('portal')}>Portal</button>
      <button role="menuitem" onClick={() => pick('agent')}>Agente</button>
      <button role="menuitem" onClick={() => pick('file')}>Arquivo (PDF, Word, Excel, PowerPoint, TXT)</button>
      <p>Customizados</p>
      {custom === null ? <p className="component-menu-empty">Lendo…</p>
        : !custom.length ? <p className="component-menu-empty">Nenhum instalado</p>
        : custom.map(item => <div className="component-menu-row" key={item.id}>
          <button role="menuitem" disabled={Boolean(item.error)} title={item.error ? 'Pacote recusado: manifesto inválido ou id repetido' : undefined}
            onClick={() => pick(`component:${item.id}`)}>{item.name}{item.error && <small>indisponível</small>}</button>
          {!item.error && <button role="menuitem" className="component-menu-edit" aria-label={`Editar ${item.name}`} title={item.factory ? 'De fábrica: edita uma cópia' : 'Abrir no estúdio'}
            onClick={() => { setOpen(false); openStudio({ kind: 'edit', component: item }) }}>Editar</button>}
          {!item.factory && <button role="menuitem" className="component-menu-edit" aria-label={`Excluir ${item.name}`} title="Excluir este componente seu (pede confirmação)"
            onClick={() => { setOpen(false); setDeleting(item) }}>Excluir</button>}
        </div>)}
      <button role="menuitem" onClick={() => { setOpen(false); openStudio({ kind: 'new' }) }}>Novo componente…</button>
      <button role="menuitem" onClick={() => { setOpen(false); openImport() }}>Importar componente…</button>
      <button role="menuitem" onClick={() => { setOpen(false); setCredentials(true) }}>Credenciais…</button>
    </div>}
    {credentials && createPortal(<div className="nokey nodrag nowheel"><CredentialManager back="Fechar" onBack={() => setCredentials(false)}/></div>, document.body)}
    {deleting && createPortal(<div className="nokey nodrag nowheel"><DeleteComponent component={deleting} onClose={() => setDeleting(null)}/></div>, document.body)}
    </div>
  </nav>
}
// Excluir (T7): only a user package (a refused one too, so a broken package can go), never a factory one; main
// invalidates its cards (they show the component missing) and forgets its permissions and credential choices.
function DeleteComponent({ component, onClose }: { component: ComponentListing; onClose(): void }) {
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState('')
  return <Modal label={`Excluir ${component.name}`} onClose={onClose} onSubmit={() => {
    if (busy) return
    setBusy(true); setProblem('')
    void api.studioDelete(component.id).then(onClose, error => { setBusy(false); setProblem(studioErrorMessage(error)) })
  }}>
    <p>Excluir <strong>{component.name}</strong> (<code>{component.id}</code>) da sua pasta de componentes? Não dá para desfazer; para guardar uma cópia, use Exportar no card ou no estúdio antes.</p>
    <p className="modal-note">Os cards dele, em todos os projetos, passam a mostrar que o componente não foi encontrado (o card continua no canvas). As permissões dele são esquecidas.</p>
    {problem && <p className="modal-error" role="alert">{problem}</p>}
    <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit" disabled={busy}>Excluir</button></div>
  </Modal>
}
const QUICK: [ToolKind, string, string][] = [['terminal', '>_', 'Terminal'], ['note', '≡', 'Nota'], ['portal', '◎', 'Portal'], ['file', '▤', 'Arquivo'], ['agent', '✦', 'Agente']]
