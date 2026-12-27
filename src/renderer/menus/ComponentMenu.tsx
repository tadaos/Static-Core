import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { ComponentListing } from '../../../packages/protocol'
import { api } from '../api'
import type { ToolKind } from '../canvas/DrawLayer'
import { studioErrorMessage } from '../studio/files'
import { openImport, openStudio } from '../studio/StudioHost'
import { Modal } from './Modal'

// The floating menu of components (A1a): choosing a type turns the canvas into its drawing tool. Custom components
// (§6.4) are the packages installed in the app's components folder, read each time the menu opens; a refused package
// is listed, disabled, with why.
export function ComponentMenu({ tool, disabled, choose }: { tool: ToolKind | null; disabled: boolean; choose(tool: ToolKind | null): void }) {
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState<ComponentListing[] | null>(null)
  const [deleting, setDeleting] = useState<ComponentListing | null>(null)
  const pick = (kind: ToolKind) => { setOpen(false); choose(kind) }
  const toggle = () => {
    if (open) return setOpen(false)
    setOpen(true); setCustom(null)
    void api.componentsList().then(setCustom, () => setCustom([]))
  }
  const row = (item: ComponentListing) => <div className="component-menu-row" key={item.id}>
    <button role="menuitem" disabled={Boolean(item.error)} title={item.error ? 'Pacote recusado: manifesto inválido ou id repetido' : undefined}
      onClick={() => pick(`component:${item.id}`)}>{item.name}{item.error && <small>indisponível</small>}</button>
    {!item.error && <button role="menuitem" className="component-menu-edit" aria-label={`Editar ${item.name}`} title={item.factory ? 'De fábrica: edita uma cópia' : 'Abrir no estúdio'}
      onClick={() => { setOpen(false); openStudio({ kind: 'edit', component: item }) }}>Editar</button>}
    {!item.factory && <button role="menuitem" className="component-menu-edit" aria-label={`Excluir ${item.name}`} title="Excluir este componente seu (pede confirmação)"
      onClick={() => { setOpen(false); setDeleting(item) }}>Excluir</button>}
  </div>
  const ready = custom?.filter(item => item.factory).sort((a, b) => rank(a) - rank(b)) ?? [], own = custom?.filter(item => !item.factory) ?? []
  // The dock (top centre of the canvas): icon and name of each built-in kind, then, past a rule, the full menu.
  return <nav className="component-dock" aria-label="Adicionar componente">
    {QUICK.map(([kind, icon, name, hint]) => <button key={kind} aria-label={`Adicionar ${name}`} title={`${hint}. Clique e desenhe a área no canvas`} aria-pressed={tool === kind} disabled={disabled}
      onClick={() => { setOpen(false); choose(tool === kind ? null : kind) }}><span aria-hidden>{icon}</span>{name}</button>)}
    <div className="component-menu card-menu" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false) }} onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}>
    <button aria-label="Componentes" title={tool ? 'Cancelar desenho' : 'Tarefas, Receitas e outros componentes: escolha um e desenhe sua área no canvas'} aria-haspopup="menu" aria-expanded={open} aria-pressed={Boolean(tool)} disabled={disabled}
      onClick={() => tool ? choose(null) : toggle()}>{tool ? <><span aria-hidden>✕</span>Cancelar</> : <><span aria-hidden>▥</span>Componentes</>}</button>
    {/* The accessible names Agente and Portal are what scripts/smoke.mjs clicks. */}
    {open && <div role="menu" aria-label="Componentes">
      <button role="menuitem" onClick={() => pick('file')}>Arquivo (PDF, Word, Excel, PowerPoint, TXT)</button>
      <button role="menuitem" aria-label="Agente" onClick={() => pick('agent')}>Agente de IA</button>
      <button role="menuitem" onClick={() => pick('note')}>Nota</button>
      <button role="menuitem" aria-label="Portal" onClick={() => pick('portal')}>Site (Portal)</button>
      <button role="menuitem" onClick={() => pick('terminal')}>Terminal</button>
      <p>Prontos para usar</p>
      {custom === null ? <p className="component-menu-empty">Lendo…</p> : ready.length ? ready.map(row) : <p className="component-menu-empty">Nenhum instalado</p>}
      <p>Criados por você</p>
      {custom !== null && (own.length ? own.map(row) : <p className="component-menu-empty">Nenhum ainda</p>)}
      <button role="menuitem" onClick={() => { setOpen(false); openStudio({ kind: 'new' }) }}>Novo componente…</button>
      <button role="menuitem" onClick={() => { setOpen(false); openImport() }}>Importar componente…</button>
    </div>}
    {deleting && createPortal(<div className="nokey nodrag nowheel"><DeleteComponent component={deleting} onClose={() => setDeleting(null)}/></div>, document.body)}
    </div>
  </nav>
}
// Excluir (T7): only a user package (a refused one too, so a broken package can go), never a factory one; main
// invalidates its cards (they show the component missing) and forgets its permissions.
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
const QUICK: [ToolKind, string, string, string][] = [
  ['file', '▤', 'Arquivo', 'Abre um PDF, Word, Excel, PowerPoint ou TXT'],
  ['agent', '✦', 'Agente de IA', 'Uma conversa com a IA'],
  ['note', '≡', 'Nota', 'Um texto seu, que os agentes ligados a ela leem'],
  ['portal', '◎', 'Site', 'Um site dentro do canvas (Portal)'],
  ['terminal', '>_', 'Terminal', 'Uma linha de comando na pasta do projeto']
]
// The factory components in the menu's order; one not listed here goes last.
const READY = ['tasks', 'prompts', 'trello', 'git', 'usage', 'hello']
const rank = (item: ComponentListing) => { const at = READY.indexOf(item.id); return at < 0 ? READY.length : at }
