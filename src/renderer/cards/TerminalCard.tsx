import { useContext, useState } from 'react'
import type { NodeProps } from '@xyflow/react'
import { api } from '../api'
import { CardTitle } from '../card-title'
import { CardToolbar, useCardMenu } from '../menus/CardToolbar'
import type { MenuEntry } from '../menus/ContextMenu'
import { CardHeader, Context, Ports, Shield, useDropTarget, useVisible, type CardBodyProps } from './context'
import { WorktreeBadge } from '../worktrees'
import { useTerminalView } from './use-terminal-view'

export function TerminalBody({ id, data, dropTarget, ports, active = true }: CardBodyProps) {
  const context = useContext(Context)
  const [working, setWorking] = useState(false)
  const sessionId = String(data.sessionId)
  // A hidden workspace's canvas keeps its selection (A4), and a card off the grid stays mounted (B1): it takes no keys
  // there (an IME or paste still pending when the user switched never reaches the PTY); focus reports still pass.
  const visible = useVisible(id)
  const { container, xterm, state, ended, onMenu, clipboard } = useTerminalView(sessionId, context.error, active && visible)
  const act = async (action: () => Promise<void>) => { setWorking(true); try { await action() } finally { setWorking(false) } }
  const [renaming, setRenaming] = useState(false)
  const reopen = () => void act(() => context.reopen(id))
  // The header's dot (prototype §4): the process (exit 0 is neutral).
  const exit = /\((-?\d+)\)/.exec(state)?.[1]
  const stateTone = ended ? (exit && exit !== '0' ? 'error' : 'muted') : state === 'Ativo' ? 'ok' : 'neutral'
  const cwd = typeof data.cwd === 'string' && data.cwd ? data.cwd : undefined
  // A running terminal closes (its session ends, the card stays); an ended one is removed with its connections.
  const end = ended
    ? { label: 'Remover' as const, run: () => void act(() => context.remove(id)) }
    : { label: 'Fechar' as const, run: () => void api.stop(sessionId).catch(error => context.error(String(error))) }
  const own = ended ? [] : [{ label: 'Limpar', title: 'Limpa a tela deste terminal (o histórico do shell fica)', run: () => { xterm.current?.clear(); xterm.current?.focus() } }]
  // The right-click menu: the clipboard first (Copiar with the selection the right press found), as in the Maestri.
  const menu = useCardMenu({ id, title: String(data.title), end, onRename: () => setRenaming(true), actions: own })
  const reclaim = () => requestAnimationFrame(() => xterm.current?.focus())
  const clipboardEntries = (selection: string | null): MenuEntry[] => ended ? [{ label: 'Reabrir', disabled: working, onSelect: reopen }] : [
    { label: 'Copiar', disabled: !selection, onSelect: () => { clipboard.current?.copy(selection!); reclaim() } },
    { label: 'Colar', onSelect: () => { clipboard.current?.paste(); reclaim() } },
    { label: 'Selecionar tudo', onSelect: () => { xterm.current?.selectAll(); reclaim() } }
  ]
  onMenu.current = (event, selection) => menu.show(event, clipboardEntries(selection))
  return <article className={`card terminal${dropTarget ? ' drop-target' : ''}`} onContextMenu={event => menu.show(event, clipboardEntries(null))}>
    {menu.element}
    <CardToolbar id={id} title={String(data.title)} active={active} end={end} onRename={() => setRenaming(true)} actions={own}/>
    <CardHeader id={id} title={String(data.title)}><span className="card-icon" aria-hidden>$_</span><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/>
      <WorktreeBadge workspace={context.workspace} cwd={data.cwd}/>
      <small className="card-state"><i className={`state-dot tone-${stateTone}`} aria-hidden/>{state}</small>
      {ended && <button className="nodrag" disabled={working} title="Abre o terminal de novo e roda o seu comando de inicialização" onClick={reopen}>Reabrir</button>}</CardHeader>
    {ports}<div className="card-body"><div className="terminal-body nodrag nowheel" ref={container}/><Shield active={active}/></div>
    <footer className="card-foot" title={cwd ?? 'Pasta do workspace'}><span>⌂ {cwd ?? 'pasta do workspace'}</span></footer>
  </article>
}
export function TerminalNode({ id, data, selected }: NodeProps) {
  return <TerminalBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected}/>
}
