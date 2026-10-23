import { useState } from 'react'
import type { ComponentListing } from '../../../packages/protocol'
import { api } from '../api'
import type { ToolKind } from '../canvas/DrawLayer'

// The floating menu of components (A1a): choosing a type turns the canvas into its drawing tool. Custom components
// (§6.4) are the packages installed in the app's components folder, read each time the menu opens; a refused package
// is listed, disabled, with why.
export function ComponentMenu({ tool, disabled, choose }: { tool: ToolKind | null; disabled: boolean; choose(tool: ToolKind | null): void }) {
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState<ComponentListing[] | null>(null)
  const pick = (kind: ToolKind) => { setOpen(false); choose(kind) }
  const toggle = () => {
    if (open) return setOpen(false)
    setOpen(true); setCustom(null)
    void api.componentsList().then(setCustom, () => setCustom([]))
  }
  return <div className="component-menu card-menu" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false) }} onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}>
    <button aria-label="Componentes" title="Escolha um componente e desenhe sua área no canvas" aria-haspopup="menu" aria-expanded={open} aria-pressed={Boolean(tool)} disabled={disabled}
      onClick={() => tool ? choose(null) : toggle()}>{tool ? 'Cancelar desenho' : '+ Componente'}</button>
    {open && <div role="menu" aria-label="Componentes">
      <button role="menuitem" onClick={() => pick('terminal')}>Terminal</button>
      <button role="menuitem" onClick={() => pick('note')}>Nota</button>
      <button role="menuitem" onClick={() => pick('portal')}>Portal</button>
      <p>Customizados</p>
      {custom === null ? <p className="component-menu-empty">Lendo…</p>
        : !custom.length ? <p className="component-menu-empty">Nenhum instalado</p>
        : custom.map(item => <button role="menuitem" key={item.id} disabled={Boolean(item.error)} title={item.error ? 'Pacote recusado: manifesto inválido ou id repetido' : undefined}
          onClick={() => pick(`component:${item.id}`)}>{item.name}{item.error && <small>indisponível</small>}</button>)}
    </div>}
  </div>
}
