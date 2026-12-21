import type { Workspace } from '../../../packages/protocol'
import { useAgentCounts, useAttention } from '../agent-count'

const NOTICE = { waiting: 'Um agente deste projeto espera a sua resposta', reply: 'Resposta nova de um agente deste projeto', pending: 'Pedido pendente para um agente deste projeto' } as const

// The sidebar (spec §8, 208 px, collapsed from the topbar): the open projects, each with its components and active
// agents, and a hidden one with how many terminals keep running in it (A4); the closed ones, which open again or are
// removed from here; Configurações (§10) at the foot. A double click opens the project's modal, where it
// is renamed.
export function WorkspaceNav({ workspaces, active, live, onSelect, onCreate, onReopen, onRemove, onRename, onSettings }: { workspaces: Workspace[]; active: string; live: Record<string, number>; onSelect(id: string): void; onCreate(): void; onReopen(id: string): void; onRemove(id: string): void; onRename(id: string): void; onSettings(): void }) {
  const open = workspaces.filter(w => !w.closed), closed = workspaces.filter(w => w.closed)
  const agents = useAgentCounts(), attention = useAttention()
  return <aside className="sidebar">
    <header className="sidebar-head"><span>Workspaces</span><button aria-label="Abrir projeto" title="Abrir projeto (uma pasta)" onClick={onCreate}>+</button></header>
    <nav>{open.map(w => {
      const running = active !== w.id ? live[w.id] ?? 0 : 0, holding = agents[w.id] ?? 0, notice = active !== w.id ? attention[w.id] ?? null : null
      // The project's name stays the button's name; the count of running terminals is its description.
      const described = `live-${w.id}`, says = `${running} ${running === 1 ? 'terminal rodando' : 'terminais rodando'}`
      return <button className={active === w.id ? 'active' : ''} key={w.id} onClick={() => onSelect(w.id)} onDoubleClick={() => onRename(w.id)} title={`${w.cwd}\nDuplo clique: renomear`} aria-label={w.name} aria-current={active === w.id ? 'page' : undefined} aria-describedby={running > 0 ? described : undefined}>
        <span className="sidebar-name">{w.name}{notice && <span className={`attention-dot attention-${notice}`} role="img" aria-label={NOTICE[notice]} title={NOTICE[notice]}/>}{running > 0 && <span id={described} className="live-count" title={says}><span aria-hidden="true">{running}</span><span className="sr-only">{says}</span></span>}</span>
        <small aria-hidden="true">{w.layout.nodes.length} {w.layout.nodes.length === 1 ? 'componente' : 'componentes'} · <i className={`state-dot tone-${holding ? 'ok' : 'muted'}`}/>{holding}</small></button>
    })}</nav>
    {closed.length > 0 && <details className="closed-workspaces"><summary>Fechados ({closed.length})</summary>
      <ul>{closed.map(w => <li key={w.id}><span title={w.cwd}>{w.name}</span><button onClick={() => onReopen(w.id)}>Abrir</button><button aria-label={`Remover ${w.name}`} onClick={() => onRemove(w.id)}>Remover…</button></li>)}</ul>
    </details>}
    <footer className="sidebar-foot">
      <small title="Fechar o app encerra os terminais; recarregar a interface mantém as sessões.">layout salvo automaticamente</small>
      <button aria-label="Configurações" title="Configurações" aria-haspopup="dialog" onClick={onSettings}>⚙</button>
    </footer>
  </aside>
}
