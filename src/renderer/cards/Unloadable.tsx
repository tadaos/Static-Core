import { useContext, useEffect, useState, useSyncExternalStore, type ComponentType } from 'react'
import type { NodeProps } from '@xyflow/react'
import { api } from '../api'
import { CardTitle } from '../card-title'
import { useCardMenu } from '../menus/CardToolbar'
import { unloadBlock, unloaded } from '../unload'
import { CardHeader, Context, Ports, useDropTarget, useVisible } from './context'
import { useInView } from './on-screen'
import { removeShowcase } from './ShowcaseCard'

// How long a card stays off screen (another workspace shown, off the grid or out of the viewport) before it unloads;
// one that has work then is asked again after the same time.
const IDLE = 10 * 60_000

// F1: a card whose page can go to free its process and come back later. Only for kinds that lose nothing main or the
// site did not save; never a terminal or an agent card, whose process is the work itself.
export function unloadable(Card: ComponentType<NodeProps>, idle: boolean) {
  return function Unloadable(props: NodeProps) {
    const { id } = props
    const { workspace } = useContext(Context)
    const state = useSyncExternalStore(unloaded.subscribe, () => unloaded.all().get(id))
    const [element, setElement] = useState<Element | null>(null)
    useEffect(() => setElement(document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`)), [id])
    const inView = useInView(element, useVisible(id))
    // Only on coming back: a card unloaded while on screen stays so until it leaves and returns.
    useEffect(() => { if (inView && unloaded.all().get(id) === 'return') unloaded.load(id) }, [inView, id])
    useEffect(() => {
      if (!idle || inView || state) return
      let alive = true
      const timer = setInterval(() => void unloadBlock(workspace, id, true).then(reason => { if (alive && reason === null) unloaded.set(id, 'return') }, () => {}), IDLE)
      return () => { alive = false; clearInterval(timer) }
    }, [inView, state, workspace, id])
    return state ? <UnloadedCard {...props}/> : <Card {...props}/>
  }
}

// What stays of an unloaded card: its name, its menus (rename, connections, remove) and the way back.
function UnloadedCard({ id, data, type, selected }: NodeProps) {
  const context = useContext(Context), title = String(data.title), file = type === 'file', showcase = type === 'showcase'
  const [renaming, setRenaming] = useState(false)
  // A File's association and a Vitrine's items are main's: they go first, as in their cards.
  const remove = async () => { try { if (file) await api.fileRemove({ workspaceId: context.workspace, nodeId: id }); else if (showcase) await removeShowcase(context.workspace, id); await context.remove(id) } catch (error) { context.error(String(error)) } }
  const menu = useCardMenu({ id, title, active: selected, end: { label: 'Remover', confirm: true, run: () => void remove() }, onRename: () => setRenaming(true), duplicable: !file && !showcase })
  return <article className={`card unloaded${useDropTarget(id) ? ' drop-target' : ''}`} onContextMenu={event => menu.show(event)}>
    {menu.element}
    <CardHeader id={id} title={title} actions={menu.actions}><CardTitle title={title} editing={renaming} onEditing={setRenaming} onRename={next => context.rename(id, next)}/><small className="card-state"><i className="state-dot tone-muted" aria-hidden/>descarregado</small></CardHeader>
    <Ports/>
    <div className="card-body"><button className="nodrag" onClick={() => unloaded.load(id)}>Descarregado — clique para recarregar</button></div>
  </article>
}
