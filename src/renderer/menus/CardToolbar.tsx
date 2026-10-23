import { useContext, useState } from 'react'
import { NodeToolbar, Position } from '@xyflow/react'
import { CardMenu, type CardMenuItem } from '../card-title'
import { Context } from '../cards/context'

// The active card's floating menu (A2b), the actions the old bar and the "⋯" menu had: Conectar (the cards it can be
// linked to; dragging from a handle onto a card still works), Renomear, Opções (the modal of A1b) and the card's end:
// a running terminal closes, an ended one is removed, a note asks first. nokey: its keys stay its own (React Flow's
// node would move the card on an arrow and deselect it on the Escape that closes Conectar).
// dev: the development-only actions (a delivery fixture's capture), in a menu of their own when there are any.
export function CardToolbar({ id, title, active, end, onRename, dev = [] }: { id: string; title: string; active: boolean; end: { label: 'Fechar' | 'Remover'; run(): void; confirm?: boolean }; onRename(): void; dev?: CardMenuItem[] }) {
  const context = useContext(Context)
  const [confirming, setConfirming] = useState(false)
  const links = active ? context.links(id) : []
  // In the grid (B1) the edges are not drawn: Conexões lists the card's, each with its permissions and Remover.
  const connections = active && context.grid ? context.connections?.(id) ?? [] : null
  return <NodeToolbar isVisible={active} position={Position.Top} align="start" offset={8}>
    <div className="card-toolbar nodrag nokey" role="toolbar" aria-label={`Ações de ${title}`}>
      <CardMenu label="Conectar" name="Conectar" hint={context.grid ? 'Liga a outro card' : 'Liga a outro card (ou arraste de uma alça até ele)'} items={links.length ? links : [{ label: 'Nenhum outro card neste projeto', disabled: true }]}/>
      {connections && <CardMenu label="Conexões" name="Conexões" hint="As conexões deste card e suas permissões" items={connections.length ? connections : [{ label: 'Nenhuma conexão', disabled: true }]}/>}
      <button onClick={onRename}>Renomear</button>
      <button onClick={() => context.options(id)}>Opções</button>
      {dev.length > 0 && <CardMenu label="Dev" name="Dev" hint="Ações de desenvolvimento" items={dev}/>}
      {confirming
        ? <><button onClick={() => { setConfirming(false); end.run() }}>Confirmar remoção</button><button onClick={() => setConfirming(false)}>Manter</button></>
        : <button onClick={() => end.confirm ? setConfirming(true) : end.run()}>{end.label}</button>}
    </div>
  </NodeToolbar>
}
