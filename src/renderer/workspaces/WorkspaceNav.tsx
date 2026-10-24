import { useState } from 'react'
import type { Workspace } from '../../../packages/protocol'
import { useAgentCounts } from '../agent-count'

// The sidebar (spec §8, 208 px, collapsed from the topbar): the open projects, each with its components and active
// agents, and a hidden one with how many terminals keep running in it (A4); the closed ones, which open again or are
// removed from here; settings (theme, credentials) at the foot. A double click opens the project's modal, where it
// is renamed.
export function WorkspaceNav({ workspaces, active, live, onSelect, onCreate, onReopen, onRemove, onRename, onTheme, onCredentials }: { workspaces: Workspace[]; active: string; live: Record<string, number>; onSelect(id: string): void; onCreate(): void; onReopen(id: string): void; onRemove(id: string): void; onRename(id: string): void; onTheme(): void; onCredentials(): void }) {
  const open = workspaces.filter(w => !w.closed), closed = workspaces.filter(w => w.closed)
  const agents = useAgentCounts()
  const [settings, setSettings] = useState(false)
  return <aside className="sidebar">
    <header className="sidebar-head"><span>Workspaces</span><button aria-label="Abrir projeto" title="Abrir projeto (uma pasta)" onClick={onCreate}>+</button></header>
    <nav>{open.map(w => {
      const running = active !== w.id ? live[w.id] ?? 0 : 0, holding = agents[w.id] ?? 0
      // The project's name stays the button's name; the count of running terminals is its description.
      const described = `live-${w.id}`, says = `${running} ${running === 1 ? 'terminal rodando' : 'terminais rodando'}`
      return <button className={active === w.id ? 'active' : ''} key={w.id} onClick={() => onSelect(w.id)} onDoubleClick={() => onRename(w.id)} title={`${w.cwd}\nDuplo clique: renomear`} aria-label={w.name} aria-current={active === w.id ? 'page' : undefined} aria-describedby={running > 0 ? described : undefined}>
        <span className="sidebar-name">{w.name}{running > 0 && <span id={described} className="live-count" title={says}><span aria-hidden="true">{running}</span><span className="sr-only">{says}</span></span>}</span>
        <small aria-hidden="true">{w.layout.nodes.length} {w.layout.nodes.length === 1 ? 'componente' : 'componentes'} · <i className={`state-dot tone-${holding ? 'ok' : 'muted'}`}/>{holding}</small></button>
    })}</nav>
    {closed.length > 0 && <details className="closed-workspaces"><summary>Fechados ({closed.length})</summary>
      <ul>{closed.map(w => <li key={w.id}><span title={w.cwd}>{w.name}</span><button onClick={() => onReopen(w.id)}>Abrir</button><button aria-label={`Remover ${w.name}`} onClick={() => onRemove(w.id)}>Remover…</button></li>)}</ul>
    </details>}
    <footer className="sidebar-foot card-menu" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSettings(false) }} onKeyDown={event => { if (event.key === 'Escape') setSettings(false) }}>
      <small title="Fechar o app encerra os terminais; recarregar a interface mantém as sessões.">layout salvo automaticamente</small>
      <button aria-label="Configurações" title="Configurações" aria-haspopup="menu" aria-expanded={settings} onClick={() => setSettings(value => !value)}>⚙</button>
      {settings && <div role="menu" aria-label="Configurações">
        <button role="menuitem" onClick={() => { setSettings(false); onTheme() }}>Editor de tema…</button>
        <button role="menuitem" onClick={() => { setSettings(false); onCredentials() }}>Credenciais…</button>
      </div>}
    </footer>
  </aside>
}
