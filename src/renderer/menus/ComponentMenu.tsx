import { useState } from 'react'
import type { ToolKind } from '../canvas/DrawLayer'

// The floating menu of components (A1a): choosing a type turns the canvas into its drawing tool. Portal arrives with
// B3 and custom components with B2; until then they are listed but not offered.
export function ComponentMenu({ tool, disabled, choose }: { tool: ToolKind | null; disabled: boolean; choose(tool: ToolKind | null): void }) {
  const [open, setOpen] = useState(false)
  const pick = (kind: ToolKind) => { setOpen(false); choose(kind) }
  return <div className="component-menu card-menu" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false) }} onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}>
    <button aria-label="Componentes" title="Escolha um componente e desenhe sua área no canvas" aria-haspopup="menu" aria-expanded={open} aria-pressed={Boolean(tool)} disabled={disabled}
      onClick={() => tool ? choose(null) : setOpen(value => !value)}>{tool ? 'Cancelar desenho' : '+ Componente'}</button>
    {open && <div role="menu" aria-label="Componentes">
      <button role="menuitem" onClick={() => pick('terminal')}>Terminal</button>
      <button role="menuitem" onClick={() => pick('note')}>Nota</button>
      <button role="menuitem" disabled title="Disponível em uma próxima versão">Portal<small>em breve</small></button>
      <p>Customizados</p>
      <p className="component-menu-empty">Nenhum instalado</p>
    </div>}
  </div>
}
