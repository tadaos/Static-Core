import { useRef, useState } from 'react'
import { ViewportPortal, useReactFlow, useStore } from '@xyflow/react'
import type { CardGroup, Rect } from '../../../packages/protocol'
import { CardTitle } from '../card-title'
import type { MenuEntry } from '../menus/ContextMenu'

type Point = { x: number; y: number }
type MenuEvent = Parameters<ReturnType<typeof import('../menus/ContextMenu').useContextMenu>['open']>[0]
// The named groups' frames (contrato 6.9), under the cards and edges. A frame is not a React Flow node: it is drawn
// around its cards wherever they are, takes no connection, and only its title takes the pointer (a drag moves the
// cards; the pane goes on under the rest). The title grows as the canvas zooms out, so the groups name the overview.
// onMove: each frame of that drag, only shown; onMoved ends it and saves.
export function GroupFrames({ groups, editing, onEditing, onRename, onMove, onMoved, onMenu, entries }: {
  groups: (CardGroup & { frame: Rect })[]; editing: string | null; onEditing(id: string | null): void; onRename(group: CardGroup, title: string): void
  onMove(from: ReadonlyMap<string, Point>, by: Point): void; onMoved(): void; onMenu(event: MenuEvent, label: string, items: MenuEntry[]): void; entries(group: CardGroup): MenuEntry[]
}) {
  const flow = useReactFlow(), scale = useStore(state => Math.min(2.5, Math.max(1, 1 / state.transform[2])))
  const drag = useRef<{ pointer: number; at: Point; from: ReadonlyMap<string, Point>; moved?: true } | null>(null)
  const [dragging, setDragging] = useState(false)
  // The release and the capture lost after it both end it: only the first saves.
  const end = () => { if (drag.current?.moved) onMoved(); drag.current = null; setDragging(false) }
  return <ViewportPortal>{groups.map(group => <section key={group.id} className="group-frame" data-color={group.color} aria-label={`Grupo ${group.title}`}
    style={{ left: group.frame.x, top: group.frame.y, width: group.frame.width, height: group.frame.height }}>
    <header className={`nodrag nopan${dragging ? ' dragging' : ''}`} style={{ transform: `scale(${scale})`, maxWidth: `${100 / scale}%` }} title="Arraste para mover os cards do grupo"
      onContextMenu={event => onMenu(event, `Menu do grupo ${group.title}`, entries(group))}
      onPointerDown={event => {
        if (event.button !== 0 || (event.target as Element).closest('button, input')) return
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { pointer: event.pointerId, at: flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }), from: new Map(group.nodeIds.flatMap(id => { const node = flow.getNode(id); return node ? [[id, node.position] as const] : [] })) }
        setDragging(true)
      }}
      onPointerMove={event => {
        const current = drag.current
        if (current?.pointer !== event.pointerId) return
        const to = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
        current.moved = true
        onMove(current.from, { x: to.x - current.at.x, y: to.y - current.at.y })
      }}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
      <CardTitle label="Nome do grupo" title={group.title} editing={editing === group.id} onEditing={on => onEditing(on ? group.id : null)} onRename={title => onRename(group, title)}/>
      <button aria-label={`Menu do grupo ${group.title}`} title="Cor, selecionar os cards, desfazer o grupo" aria-haspopup="menu" onClick={event => {
        const box = event.currentTarget.getBoundingClientRect()
        onMenu({ clientX: box.left, clientY: box.bottom, preventDefault() {}, stopPropagation() {} }, `Menu do grupo ${group.title}`, entries(group))
      }}>⋯</button>
    </header>
  </section>)}</ViewportPortal>
}
