import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { ReactFlow, ReactFlowProvider, Background, Controls, ControlButton, MiniMap, ConnectionMode, NodeResizer, Panel, ViewportPortal, applyNodeChanges, useReactFlow, useStore, useStoreApi, useUpdateNodeInternals, type NodeProps, type Viewport } from '@xyflow/react'
import { GRID_PRESETS, addEmpty, gridLinks, linkTags, neighbor, swap, type GridLink, placeNew, removeCell, takeOut, type Grid, type Side, applyPreset, dropOn, dropZone, equalize, type DropZone, type GridCellRect, layoutTree, placeFromOut, reconcile, resize, splitAt, type CanvasNode, type Gutter, type Tree, type GridPresetKey, type CardGroup, type Layout, type LayoutView, type Preset, type Rect } from '../../../packages/protocol'
import { CardGroups, Context, GridBar, GridTags, Maximize, OffGrid, Ports } from '../cards/context'
import { HEADER_CONTROLS, maximizedRect } from './maximize'
import { arrange, frameOf, intersects, regroup, shownGroups } from './arrange'
import { GroupFrames } from './Groups'
import { NOTE_COLORS } from '../menus/NoteOptions'
import { cleanName, nameError, uniqueName } from '../../../packages/protocol/card-names'
import { snapViewport, wholePosition } from './snap'
import { canvasCommands } from '../menus/CommandPalette'
import { TOPBAR_SLOT } from '../menus/Toolbar'
import { createPortal } from 'react-dom'
import { ComponentMenu } from '../menus/ComponentMenu'
import { DEFAULT_SIZE, DrawLayer, type Area, type ToolKind } from './DrawLayer'
import { useContextMenu, type MenuEntry } from '../menus/ContextMenu'
import { NoteNode } from '../cards/NoteCard'
import { TerminalNode } from '../cards/TerminalCard'
import { PortalNode } from '../cards/PortalCard'
import { AgentNode } from '../cards/AgentCard'
import { FileNode } from '../cards/FileCard'
import { ComponentNode } from '../cards/ComponentCard'
import { unloadable } from '../cards/Unloadable'
import { api } from '../api'
import { importDropped } from '../studio/StudioHost'
import { cascade, dropError, routeDrop, trackFileDrags } from './file-drop'
import { ActivityContext, CapabilityEdge, busyPair } from './CapabilityEdge'

const osFiles = (event: { dataTransfer: DataTransfer }) => event.dataTransfer.types.includes('Files')
const onCard = (event: { target: EventTarget }) => event.target instanceof Element && !!event.target.closest('.react-flow__node')
const fileDrag = (event: { dataTransfer: DataTransfer; target: EventTarget }) => osFiles(event) && !onCard(event)
function UnknownNode({ data }: NodeProps) { return <article className="card"><header>{String(data.title)}</header><p>Módulo indisponível. Configuração preservada.</p><Ports/></article> }
// D9: every card resizes on the canvas from its edges and corners, down to its kind's minimum; the new size is saved
// with the layout like a move. In the grid the size is the cell's, so the handles are off.
const GridMode = createContext(false)
// Several cards selected (6.9): React Flow drags them together, but none is the active card.
const Several = createContext(false)
function resizable(Card: ComponentType<NodeProps>, minWidth: number, minHeight: number) {
  return function Resizable(props: NodeProps) {
    const grid = useContext(GridMode), maximized = useContext(Maximize)?.maximized ?? null, several = useContext(Several)
    // While resizing, pages (a Portal's webview, a component's iframe) let the pointer through so the drag never stalls.
    return <><NodeResizer isVisible={!grid && maximized === null}minWidth={minWidth} minHeight={minHeight}
      onResizeStart={() => document.body.classList.add('card-resizing')} onResizeEnd={() => document.body.classList.remove('card-resizing')}/><Card {...props} selected={props.selected && !several}/></>
  }
}
// Internal registry only; no external plugin execution.
const MINIMUM = { terminal: [320, 180], note: [200, 140], portal: [320, 200], file: [300, 240], component: [220, 140], agent: [300, 260], unknown: [200, 100] } as const
const nodeTypes = { terminal: resizable(TerminalNode, ...MINIMUM.terminal), note: resizable(NoteNode, ...MINIMUM.note), portal: resizable(unloadable(PortalNode, true), ...MINIMUM.portal), file: resizable(unloadable(FileNode, false), ...MINIMUM.file), component: resizable(unloadable(ComponentNode, true), ...MINIMUM.component), agent: resizable(AgentNode, ...MINIMUM.agent), unknown: resizable(UnknownNode, ...MINIMUM.unknown) }
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const edgeTypes = { capability: CapabilityEdge }
// React Flow's own buttons and regions, named in the app's language (the zoom buttons are icons only).
const ARIA = { 'controls.ariaLabel': 'Zoom', 'controls.zoomIn.ariaLabel': 'Aumentar zoom', 'controls.zoomOut.ariaLabel': 'Diminuir zoom', 'controls.fitView.ariaLabel': 'Ajustar ao conteúdo', 'minimap.ariaLabel': 'Minimapa' }
// Esc where the keys belong to something else (a terminal, a field, a menu, a modal) is theirs, not the canvas's.
const OWNS_ESCAPE = '.xterm, input, textarea, select, [role=menu], [role=dialog], .card-menu'
// The grid's area (G4): below the component panel and above the bottom bar (the active card's menu lives in that bar,
// the off-grid list in a menu of the selector), the full width.
const GRID_TOP = 56, GRID_BOTTOM = 52, MINIMAP = 'stcore.minimap'

// The infinite canvas of one workspace: its cards and their connections, mounted while the workspace is open (A4). A
// card with a drawn area fills it ('sized'). A2a: the active card is React Flow's selection, one at a time and never
// saved: only it takes the keyboard and shows its menu; a click on the pane or Esc ends it, Esc in a Portal's page or a
// custom component too (main says so: the page has the keys).
// Grid mode (B1, plano §4.6) is the same React Flow with the same nodes, each one placed in its quadrant at zoom 1: no
// card remounts, so terminals and Portals go on as they were, and the canvas positions are never touched.
// The canvas minimap (prototype §6, 180 × 112, bottom right): cards and the visible area; a click centers the view
// there at the current zoom, a drag pans. React Flow's MiniMap draws no edges.
function Minimap() {
  const flow = useReactFlow()
  return <MiniMap className="minimap" style={{ width: 180, height: 112 }} position="bottom-right" pannable ariaLabel="Minimapa"
    nodeColor={node => node.selected ? 'color-mix(in srgb, var(--sc-accent) 30%, transparent)' : 'color-mix(in srgb, var(--sc-accent2) 22%, transparent)'}
    nodeStrokeColor={node => node.selected ? 'var(--sc-accent)' : 'var(--sc-accent2)'} nodeStrokeWidth={1} nodeBorderRadius={0}
    maskColor="color-mix(in srgb, var(--sc-bg) 45%, transparent)" maskStrokeColor="var(--sc-text)" maskStrokeWidth={1.2}
    onClick={(_event, position) => void flow.setCenter(position.x, position.y, { zoom: flow.getZoom() })}/>
}
// Zoom (prototype §6): −, 100%, +, ajustar, and the minimap's toggle (D33: hidden unless asked, it covered cards).
// React Flow's Controls keep their buttons (and classes).
function Zoom({ minimap, onMinimap }: { minimap: boolean; onMinimap(shown: boolean): void }) {
  const flow = useReactFlow(), zoom = useStore(state => state.transform[2])
  return <Controls className="zoom-bar" position="bottom-right" orientation="horizontal" showFitView={false} showInteractive={false}>
    <ControlButton className="zoom-reset" title="Voltar a 100%" onClick={() => void flow.zoomTo(1)}>{Math.round(zoom * 100)}%</ControlButton>
    <ControlButton className="zoom-fit" title="Enquadrar tudo" onClick={() => void flow.fitView()}>ajustar</ControlButton>
    <ControlButton className="zoom-map" title={minimap ? 'Ocultar minimapa' : 'Mostrar minimapa'} aria-pressed={minimap} onClick={() => onMinimap(!minimap)}>mapa</ControlButton>
  </Controls>
}
const LINK_FLASH = 1800
export function Canvas(props: { workspace: string; layout: Layout; onChange(layout: Layout): void; connect(source: string | null, target: string | null): void; create(tool: ToolKind, area: Area, preset?: Preset): void }) {
  return <ReactFlowProvider><Flow {...props}/></ReactFlowProvider>
}
function Flow({ workspace, layout, onChange, connect, create }: { workspace: string; layout: Layout; onChange(layout: Layout): void; connect(source: string | null, target: string | null): void; create(tool: ToolKind, area: Area, preset?: Preset): void }) {
  const [tool, setTool] = useState<ToolKind | null>(null)
  const [active, setActive] = useState<string | null>(null)
  // Maximizar (plano-maximizar-card): the card risen over the canvas, in memory only, never saved. `maximizedRef` is
  // the effective one (below), for listeners.
  const [maximizedId, setMaximized] = useState<string | null>(null)
  const maximizedRef = useRef<string | null>(null)
  const toggleMaximized = useCallback((nodeId: string) => { if (maximizedRef.current === nodeId) setMaximized(null); else { setActive(nodeId); setMaximized(nodeId) } }, [])
  // Remembered in this renderer's localStorage, like the sidebar.
  const [minimap, setMinimap] = useState(() => { try { return localStorage.getItem(MINIMAP) === '1' } catch { return false } })
  const showMinimap = (shown: boolean) => { setMinimap(shown); try { localStorage.setItem(MINIMAP, shown ? '1' : '0') } catch { /* kept for this run */ } }
  const cancel = useCallback(() => setTool(null), [])
  // The multiple selection (6.9): never saved, never one card (that is the active one), never beside an active card.
  const [picked, setPicked] = useState<readonly string[]>([])
  const select = (ids: readonly string[]) => { setActive(ids.length === 1 ? ids[0] : null); setPicked(ids.length > 1 ? ids : []) }
  // The pairs each terminal reports as busy (session ids), with its agent's invocation id, so every pair is read in
  // card ids for the edges.
  const [busy, setBusy] = useState<Record<string, { agent: string | null; pairs: readonly string[] }>>({})
  const report = useCallback((card: string, agent: string | null, pairs: readonly string[]) => setBusy(current => current[card]?.agent === agent && (current[card]?.pairs ?? []).join() === pairs.join() ? current : { ...current, [card]: { agent, pairs } }), [])
  // L2: main's link activity (one event per message on a connection, ids of nodes or cards' sessions) lights the pair
  // for 1.8 s, renewed by the next; only this workspace's. Kept as 'from>to' in session ids, like the Filas' pairs.
  const [flashed, setFlashed] = useState<readonly string[]>([])
  const nodesNow = useRef(layout.nodes)
  nodesNow.current = layout.nodes
  useEffect(() => {
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const sessionFor = (id: string) => { const node = nodesNow.current.find(node => node.id === id); return node ? String(node.data.sessionId ?? node.id) : id }
    const stop = api.onLinkActivity?.(event => {
      if (event.workspace !== workspace) return
      const key = `${sessionFor(event.from)}>${sessionFor(event.to)}`
      clearTimeout(timers.get(key))
      timers.set(key, setTimeout(() => { timers.delete(key); setFlashed(current => current.filter(other => other !== key)) }, LINK_FLASH))
      setFlashed(current => current.includes(key) ? current : [...current, key])
    })
    return () => { stop?.(); for (const timer of timers.values()) clearTimeout(timer); setFlashed([]) }
  }, [workspace])
  const activity = useMemo(() => {
    const cardOf = new Map(Object.entries(busy).flatMap(([card, { agent }]) => agent ? [[agent, card] as const] : []))
    const normalize = (id: string) => cardOf.get(id) ?? id
    return { live: new Set([...Object.values(busy).flatMap(({ pairs }) => pairs.map(pair => pair.split('>').map(normalize).join('>'))), ...flashed]), report }
  }, [busy, report, flashed])
  useEffect(() => {
    // The canvas's Esc: a maximized card is restored first (and stays active), the next Esc lets it go.
    const leave = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (event.target instanceof Element && event.target.closest(OWNS_ESCAPE))) return
      if (maximizedRef.current !== null) setMaximized(null); else { setActive(null); setPicked([]) }
    }
    window.addEventListener('keydown', leave)
    // Esc in a Portal's page or a component's iframe also restores that card when it is the maximized one.
    const portal = api.onPortalDeactivate(node => { setActive(current => current === node.portalId ? null : current); setMaximized(current => current === node.portalId ? null : current) })
    const component = api.onComponentEscape(node => { setActive(current => current === node.nodeId ? null : current); setMaximized(current => current === node.nodeId ? null : current) })
    return () => { window.removeEventListener('keydown', leave); portal(); component() }
  }, [])
  // In the grid a kind from the component bar is made at once for the selected cell (decision 2: an empty one is
  // filled, beside an occupied one a new cell; none: the first empty, else a new column), never drawn.
  const choose = (kind: ToolKind | null) => {
    if (grid && kind) { const cell = selectedCell; setMaximized(null); setTool(null); createIn(kind, cell); return }
    setMaximized(null); select([]); setTool(kind)
  }
  // The canvas's right-click menu (like the Maestri's): Adicionar puts the card at the clicked point in its default
  // size (a preset's Terminal is created at once, Novo terminal… opens its options), then the view's own toggles.
  const flow = useReactFlow()
  // The saved layout carries no `measured` (the main drops it): a node handed to React Flow without it loses its
  // handle bounds, and they are measured again only when the card's size changes. Until then its handles stay on
  // screen but no connection starts from them. After every render, a shown node without them is measured again.
  const store = useStoreApi(), updateInternals = useUpdateNodeInternals()
  useEffect(() => {
    const lost = [...store.getState().nodeLookup.values()].filter(node => !node.hidden && !node.internals.handleBounds).map(node => node.id)
    if (lost.length) updateInternals(lost)
  })
  // F3: documents dropped from the Explorer open as File cards through main (the renderer gets each path from the
  // preload and sends it; main trusts none of it and validates it as it does the picker's); main announces each card
  // (canvas:card). A single .json is still the
  // component import. The hint over a card is moved by hand (dragover comes every few ms; no render for it).
  const cardContext = useContext(Context)
  const hint = useRef<HTMLDivElement>(null), hintTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const dropHint = (x: number | null, y?: number) => {
    const element = hint.current
    if (!element) return
    clearTimeout(hintTimer.current)
    if (x === null) { element.hidden = true; return }
    element.hidden = false; element.style.left = `${x + 16}px`; element.style.top = `${(y ?? 0) + 16}px`
    hintTimer.current = setTimeout(() => { element.hidden = true }, 300)
  }
  useEffect(() => trackFileDrags(), [])
  const dropFiles = async (files: File[], at: { x: number; y: number }) => {
    const route = routeDrop(files)
    if (route.kind === 'import') return importDropped(files)
    if (route.kind === 'refused') return cardContext.error(route.message)
    if (route.refused.length) cardContext.error(`Não abrem no card de Arquivo: ${route.refused.join(', ')}.`)
    if (route.extra) cardContext.error(`Só os ${route.open.length} primeiros arquivos foram abertos; solte os demais depois.`)
    await cardContext.settled?.()
    const size = DEFAULT_SIZE.file
    for (const [index, file] of route.open.entries()) {
      const path = api.filePathForDrop(file)
      if (!path) { cardContext.error(`${file.name}: o arquivo não tem um caminho local.`); continue }
      try { await api.fileOpenDropped({ workspaceId: workspace, position: cascade(at, index), width: size.width, height: size.height, path }) }
      catch (error) { cardContext.error(`${file.name}: ${dropError(error)}`) }
    }
  }
  const paneMenu = useContextMenu()
  const openPane = (event: React.MouseEvent | MouseEvent) => {
    select([])
    const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
    const area = (kind: string) => ({ x: at.x, y: at.y, ...(DEFAULT_SIZE[kind] ?? DEFAULT_SIZE.component) })
    paneMenu.open(event, 'Menu do canvas', [
      { label: 'Adicionar', children: [
        { label: 'Terminal', children: async () => {
          const presets = (await api.presets().catch(() => ({ presets: [] }))).presets
          return [{ label: 'Novo terminal…', onSelect: () => create('terminal', area('terminal')) }, ...(presets.length ? ['separator' as const] : []),
            ...presets.map(preset => ({ label: preset.label, hint: preset.startup || 'Só o PowerShell', onSelect: () => create('terminal', area('terminal'), preset) }))]
        } },
        { label: 'Nota', onSelect: () => create('note', area('note')) },
        { label: 'Portal', onSelect: () => create('portal', area('portal')) },
        { label: 'Agente', hint: 'Claude ou Codex pelo motor de agentes', onSelect: () => create('agent', area('agent')) },
        { label: 'Arquivo…', hint: 'PDF, TXT, Word ou PowerPoint da máquina', onSelect: () => create('file', area('file')) },
        { label: 'Componente', children: async () => (await api.componentsList().catch(() => [])).map(item => ({ label: item.name, onSelect: () => create(`component:${item.id}`, area('component')) })) }
      ] },
      'separator',
      { label: 'Arrumar cards', hint: 'Sem sobreposição, com os cards ligados juntos', disabled: layout.nodes.length < 2, onSelect: () => tidy() },
      ...(untidy ? [{ label: 'Desfazer arrumação', onSelect: undoTidy }] : []),
      { label: 'Enquadrar tudo', onSelect: () => void flow.fitView() },
      { label: minimap ? 'Ocultar minimapa' : 'Mostrar minimapa', onSelect: () => showMinimap(!minimap) }
    ])
  }
  // The grid (plano-modo-grade G1): the layout's tree, reconciled with its cards (a new card takes the first empty cell
  // or a new column; only `out` stays off it). Saved when reconciling changes it (main reconciles again and agrees).
  const grid = layout.view?.mode === 'grid'
  // G4: a card created for a cell (its empty-cell shortcut, the component bar with a cell selected) goes to that cell:
  // the first card that appears and was not there when it was asked (placeNew; reconcile's rule when it can't).
  const intent = useRef<{ cell: string; known: Set<string> } | null>(null)
  const reconciled = useMemo(() => {
    if (!grid) return layout
    const wanted = intent.current, shownGrid = layout.grid
    if (wanted && shownGrid) {
      const fresh = layout.nodes.find(node => !wanted.known.has(node.id))
      if (fresh) { intent.current = null; const placed = placeNew(shownGrid, fresh.id, wanted.cell); if (placed) return reconcile({ ...layout, grid: placed }) }
    }
    return reconcile(layout)
  }, [grid, layout])
  useEffect(() => { if (reconciled !== layout) onChange(reconciled) }, [reconciled, layout])
  const out = grid ? reconciled.grid?.out ?? [] : []
  const domNode = useStore(state => state.domNode)
  const width = useStore(state => state.width), height = useStore(state => state.height)
  // G4: the grid takes the whole height below the component panel, less the bottom bar's.
  const area = { x: 0, y: GRID_TOP, width: Math.max(0, width), height: Math.max(0, height - GRID_TOP - GRID_BOTTOM) }
  // G2: while a gap is dragged the tree lives here (the cards follow); it is saved on release, dropped on Esc.
  const [sizing, setSizing] = useState<Tree | null>(null)
  const root = grid ? sizing ?? reconciled.grid?.root : undefined
  // Each card's cell in whole pixels, 8 px apart and 4 px from the area's edge (as B1's quadrants), and the gaps.
  const { cells, gutters, all, inner } = useMemo(() => {
    const byNode: Record<string, Rect & { id: string }> = {}
    const inner = { x: area.x + 4, y: area.y + 4, width: Math.max(0, area.width - 8), height: Math.max(0, area.height - 8) }
    if (!root) return { cells: byNode, gutters: [] as Gutter[], all: [] as GridCellRect[], inner }
    const shown = layoutTree(root, inner, 8)
    for (const cell of shown.cells) if (cell.nodeId) byNode[cell.nodeId] = cell
    return { cells: byNode, gutters: shown.gutters, all: shown.cells, inner }
  }, [root, area.x, area.y, area.width, area.height])
  // G3: a header dragged (or a card of the list) onto a zone of the grid. Pointer events on the window; once it moves
  // 6 px a cover over every card body (iframes and xterm keep their events otherwise) shows the zone's preview.
  const [moving, setMoving] = useState<{ zone: DropZone | null } | null>(null)
  const live = useRef({ all, inner, grid: reconciled.grid, onChange, layout: reconciled })
  live.current = { all, inner, grid: reconciled.grid, onChange, layout: reconciled }
  const press = useRef<{ source: { cell: string } | { node: string }; pointer: number; x: number; y: number; element: Element; active: boolean; cleanup(): void } | null>(null)
  const startMove = (event: React.PointerEvent, source: { cell: string } | { node: string }) => {
    if (event.button !== 0 || press.current || maximizedRef.current !== null) return
    const at = { x: event.clientX, y: event.clientY }, pointer = event.pointerId, element = event.currentTarget
    const zoneAt = (clientX: number, clientY: number) => {
      const box = domNode?.getBoundingClientRect()
      return box ? dropZone({ x: clientX - box.left, y: clientY - box.top }, live.current.all, live.current.inner) : null
    }
    const move = (next: PointerEvent) => {
      const current = press.current
      if (!current || next.pointerId !== pointer) return
      if (!current.active) {
        if (Math.hypot(next.clientX - at.x, next.clientY - at.y) < 6) return
        current.active = true
        try { element.setPointerCapture(pointer) } catch { /* the element may be gone */ }
      }
      setMoving({ zone: zoneAt(next.clientX, next.clientY) })
    }
    const finish = (next: PointerEvent | null) => {
      const current = press.current
      if (!current || (next && next.pointerId !== pointer)) return
      current.cleanup()
      if (!next || !current.active) return
      const zone = zoneAt(next.clientX, next.clientY), { grid: shownGrid, layout: base, onChange: save } = live.current
      // The click that follows a drag (a list item) must not also act.
      window.addEventListener('click', swallow, { capture: true, once: true }); setTimeout(() => window.removeEventListener('click', swallow, true), 0)
      if (!zone || !shownGrid) return
      const next2 = dropOn(shownGrid, current.source, zone)
      if (next2 !== shownGrid) save({ ...base, grid: next2 })
    }
    const swallow = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault() }
    const up = (next: PointerEvent) => finish(next), cancel = (next: PointerEvent) => { if (next.pointerId === pointer) finish(null) }
    const escape = (key: KeyboardEvent) => { if (key.key === 'Escape' && press.current?.active) { key.preventDefault(); key.stopPropagation(); finish(null) } }
    press.current = { source, pointer, x: at.x, y: at.y, element, active: false, cleanup: () => {
      press.current = null; setMoving(null)
      try { if (element.hasPointerCapture(pointer)) element.releasePointerCapture(pointer) } catch { /* gone */ }
      window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', cancel, true); window.removeEventListener('keydown', escape, true)
    } }
    window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', cancel, true); window.addEventListener('keydown', escape, true)
  }
  useEffect(() => () => press.current?.cleanup(), [])
  // A header press in the grid (not on its buttons or fields) may start a move of that card's cell.
  const headerPress = (event: React.PointerEvent) => {
    if (!grid || maximized !== null) return
    const target = event.target as HTMLElement, header = target.closest?.('.react-flow__node.in-grid header')
    if (!header || target.closest('button, input, textarea, select, a, [contenteditable="true"], [role="menu"]')) return
    const nodeId = header.closest('.react-flow__node')?.getAttribute('data-id'), cell = nodeId ? cells[nodeId] : undefined
    if (cell) startMove(event, { cell: cell.id })
  }
  const saveRoot = (next: Tree) => { if (reconciled.grid && next !== reconciled.grid.root) onChange({ ...reconciled, grid: { ...reconciled.grid, root: next } }) }
  const saveGrid = (next: Grid) => { if (reconciled.grid && next !== reconciled.grid) onChange({ ...reconciled, grid: next }) }
  // G4: the selected cell: the active card's, or an empty one picked (never saved, like the active card).
  const [emptySelected, selectEmpty] = useState<string | null>(null)
  useEffect(() => { if (active !== null) { selectEmpty(null); setPicked([]) } }, [active])
  const selectedCell = !grid ? null : active !== null ? cells[active]?.id ?? null : emptySelected !== null && all.some(cell => cell.id === emptySelected && cell.nodeId === null) ? emptySelected : null
  // A card made from the grid: on the canvas it goes right of the others (its grid place is the cell).
  const canvasArea = (kind: ToolKind): Area => {
    const right = layout.nodes.reduce((edge, node) => Math.max(edge, node.position.x + (node.width ?? 300)), 0)
    return { x: Math.round(right + 40), y: 0, ...(DEFAULT_SIZE[kind.startsWith('component:') ? 'component' : kind] ?? DEFAULT_SIZE.component) }
  }
  const createIn = (kind: ToolKind, cell: string | null, preset?: Preset) => {
    intent.current = cell ? { cell, known: new Set(layout.nodes.map(node => node.id)) } : null
    create(kind, canvasArea(kind), preset)
  }
  const [bar, setBar] = useState<HTMLElement | null>(null)
  const cellAction = (run: (gridNow: Grid, cell: string) => { grid: Grid; select: string | null }) => {
    if (!reconciled.grid || selectedCell === null) return
    const result = run(reconciled.grid, selectedCell)
    saveGrid(result.grid); setActive(null); selectEmpty(result.select)
  }
  // A card that leaves the grid (a smaller preset, a swap) stops being the active one, and its body knows it is off
  // screen (useVisible): a Portal is no longer announced visible, a terminal takes no keys.
  const offKey = grid ? layout.nodes.filter(node => !cells[node.id]).map(node => node.id).join() : ''
  const off = useMemo(() => new Set(offKey ? offKey.split(',') : []), [offKey])
  useEffect(() => { if (active !== null && off.has(active)) setActive(null) }, [active, off])
  const shownWorkspace = useContext(Context).visible !== false
  // The effective maximized card: none while its workspace is hidden, once it is removed or, in the grid, off it; the
  // state follows (restored for good), and so does switching canvas ↔ grade.
  const maximized = maximizedId !== null && shownWorkspace && layout.nodes.some(node => node.id === maximizedId) && (!grid || cells[maximizedId] !== undefined) ? maximizedId : null
  maximizedRef.current = maximized
  useEffect(() => { if (maximizedId !== null && maximized === null) setMaximized(null) }, [maximizedId, maximized])
  const shownGrid = useRef(grid)
  useEffect(() => { if (shownGrid.current !== grid) { shownGrid.current = grid; setMaximized(null) } }, [grid])
  // G5: links in the grid are the canvas's edges (the same permission in main); the grid only shows them, drawn from
  // the cells in use (a gap being dragged included), and tags each header. "Enviar para…" picks another occupied cell
  // and connects through the canvas's own path (connect, with the Portal's confirmation). Gone while maximized.
  const linking = grid && maximized === null
  const titleOf = (nodeId: string) => String(layout.nodes.find(node => node.id === nodeId)?.data.title ?? 'Card')
  const links = useMemo(() => linking ? gridLinks(layout.edges, cells, all) : [], [linking, layout.edges, cells, all])
  const tags = useMemo(() => linking ? (nodeId: string) => cells[nodeId] ? linkTags(layout.edges, nodeId, titleOf) : [] : null, [linking, layout.edges, layout.nodes, cells])
  const [sending, setSending] = useState<string | null>(null)
  const sendFrom = sending !== null && linking && cells[sending] ? sending : null
  useEffect(() => { if (sending !== null && sendFrom === null) setSending(null) }, [sending, sendFrom])
  useEffect(() => {
    if (sendFrom === null) return
    const escape = (key: KeyboardEvent) => { if (key.key === 'Escape') { key.preventDefault(); key.stopPropagation(); setSending(null) } }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [sendFrom])
  const sessionOf = (nodeId: string) => String(layout.nodes.find(node => node.id === nodeId)?.data.sessionId ?? nodeId)
  // L2: the two cards of a lit link wear an accent outline while it lasts (its ends read even when not neighbours).
  const lit = new Set(links.flatMap(link => busyPair(activity.live, sessionOf(link.source), sessionOf(link.target)) ? [link.source, link.target] : []))
  // G6: a cell chosen by keys or the palette: its card becomes the active one and takes the focus (a terminal its
  // typing, by its own activation); an empty one is selected.
  const selectCell = (cellId: string) => {
    const nodeId = all.find(cell => cell.id === cellId)?.nodeId ?? null
    if (nodeId === null) { setActive(null); selectEmpty(cellId); return }
    setActive(nodeId)
    requestAnimationFrame(() => {
      const element = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${nodeId}"]`)
      if (element && !element.contains(document.activeElement) && !element.querySelector('.xterm')) element.focus()
    })
  }
  const addEdge = (edge: Side) => { if (!reconciled.grid) return; const added = addEmpty(reconciled.grid, { edge }); saveGrid(added.grid); setActive(null); selectEmpty(added.cell) }
  // Ctrl+Alt+arrows select the neighbouring cell; with Shift the selected cell swaps with it (the selection follows
  // it). Taken on the window, in capture, before the xterm's textarea: never typed into the PTY. Not over a modal or
  // the palette, nor with a card maximized (linking is false then), nor for a hidden workspace.
  useEffect(() => {
    if (!linking || !shownWorkspace) return
    const key = (event: KeyboardEvent) => {
      const side = ({ ArrowLeft: 'l', ArrowRight: 'r', ArrowUp: 't', ArrowDown: 'b' } as Record<string, Side | undefined>)[event.key]
      if (!side || !event.ctrlKey || !event.altKey || event.metaKey || document.querySelector('[aria-modal="true"], .palette, .studio')) return
      event.preventDefault(); event.stopPropagation()
      if (selectedCell === null) { if (all[0]) selectCell(all[0].id); return }
      const to = neighbor(all, selectedCell, side)
      if (to === null) return
      if (!event.shiftKey) { selectCell(to); return }
      if (reconciled.grid) saveGrid({ ...reconciled.grid, root: swap(reconciled.grid.root, selectedCell, to) })
      if (active === null) selectEmpty(to)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  // Grid or maximized: the view is fixed at zoom 1 and nothing moves, connects or zooms.
  const fixed = grid || maximized !== null
  const chosen = fixed ? [] : picked.filter(id => layout.nodes.some(node => node.id === id)), several = chosen.length > 1
  useEffect(() => { if (picked.length && !several) select(chosen) }, [picked.length, several])
  // Ctrl or Shift+click on a card adds it to the selection or takes it out. Inside the active card they are its own (a
  // terminal's selection and links), except on its header.
  const pickable = (event: React.MouseEvent) => {
    const target = event.target as Element, nodeId = target.closest?.('.react-flow__node')?.getAttribute('data-id')
    return fixed || tool || event.button !== 0 || !nodeId || !(event.ctrlKey || event.metaKey || event.shiftKey) || target.closest(HEADER_CONTROLS) || (nodeId === active && !target.closest('header')) ? null : nodeId
  }
  // The press is taken too, so it neither reaches the card's body (a terminal) nor moves the focus into it; whatever
  // had the keyboard lets it go.
  const pressPick = (event: React.MouseEvent) => {
    if (!pickable(event)) return startLasso(event)
    event.preventDefault(); event.stopPropagation()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }
  const pick = (event: React.MouseEvent) => {
    const nodeId = pickable(event)
    if (!nodeId) return
    event.preventDefault(); event.stopPropagation()
    const before = active !== null ? [active] : chosen
    select(before.includes(nodeId) ? before.filter(id => id !== nodeId) : [...before, nodeId])
  }
  const boxOf = (node: CanvasNode): Rect => {
    const measured = flow.getNode(node.id)?.measured, size = DEFAULT_SIZE[node.type] ?? DEFAULT_SIZE.component
    return { ...node.position, width: node.width ?? measured?.width ?? size.width, height: node.height ?? measured?.height ?? size.height }
  }
  // Shift+drag on the pane selects the cards it touches; stopped here, before React Flow's own pan (its mousedown).
  const [lasso, setLasso] = useState<Rect | null>(null)
  const startLasso = (event: React.MouseEvent) => {
    if (fixed || tool || event.button !== 0 || !event.shiftKey || !(event.target as Element).classList?.contains('react-flow__pane')) return
    event.preventDefault(); event.stopPropagation(); select([])
    const box = domNode!.getBoundingClientRect(), from = { x: event.clientX, y: event.clientY }
    const area = (to: MouseEvent): Rect => ({ x: Math.min(from.x, to.clientX), y: Math.min(from.y, to.clientY), width: Math.abs(to.clientX - from.x), height: Math.abs(to.clientY - from.y) })
    const move = (to: MouseEvent) => { const shown = area(to); setLasso({ ...shown, x: shown.x - box.left, y: shown.y - box.top }) }
    const up = (to: MouseEvent) => {
      window.removeEventListener('mousemove', move, true); window.removeEventListener('mouseup', up, true); setLasso(null)
      const shown = area(to), zoom = flow.getZoom(), rect = { ...flow.screenToFlowPosition(shown), width: shown.width / zoom, height: shown.height / zoom }
      select(nodesNow.current.filter(node => intersects(boxOf(node), rect)).map(node => node.id))
      // The click that follows the drag must not end the selection.
      const swallow = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault() }
      window.addEventListener('click', swallow, { capture: true, once: true }); setTimeout(() => window.removeEventListener('click', swallow, true), 0)
    }
    window.addEventListener('mousemove', move, true); window.addEventListener('mouseup', up, true)
  }
  // Named groups (Layout.groups): made from the selection, the name open for editing at once.
  const groups = fixed ? [] : shownGroups(layout).map(group => ({ ...group, frame: frameOf(layout.nodes.filter(node => group.nodeIds.includes(node.id)).map(boxOf)) }))
  const [naming, setNaming] = useState<string | null>(null)
  const createGroup = (ids: readonly string[]) => {
    const group: CardGroup = { id: crypto.randomUUID(), title: uniqueName('Grupo', groups.map(each => each.title)), nodeIds: [] }
    onChange(regroup(layout, ids, group)); select([]); setNaming(group.id)
  }
  const changeGroup = (id: string, change: Partial<CardGroup>) => onChange({ ...layout, groups: shownGroups(layout).map(group => group.id === id ? { ...group, ...change } : group) })
  const renameGroup = (group: CardGroup, input: string) => { const title = cleanName(input), error = nameError(title); if (error) cardContext.error(error); else changeGroup(group.id, { title }) }
  const groupEntries = (group: CardGroup): MenuEntry[] => [
    { label: 'Renomear', onSelect: () => setNaming(group.id) },
    { label: 'Cor', children: NOTE_COLORS.map(([color, label]) => ({ label: `${label}${(group.color ?? '') === color ? ' ✓' : ''}`, onSelect: () => changeGroup(group.id, { color: color || undefined }) })) },
    { label: 'Selecionar os cards', onSelect: () => select(group.nodeIds) },
    'separator',
    { label: 'Desfazer grupo', hint: 'Os cards ficam onde estão', onSelect: () => onChange(regroup(layout, group.nodeIds)) }
  ]
  // Cards without a group dropped with their center inside a frame join it. The drop itself goes
  // in the same write: this render's layout is from before it.
  const dropInGroup = (dragged: readonly { id: string; position: CanvasNode['position'] }[]) => {
    const dropped = { ...layout, nodes: applyNodeChanges(dragged.map(({ id, position }) => ({ type: 'position' as const, id, position: wholePosition(position), dragging: false })), layout.nodes) as CanvasNode[] }
    let next: Layout = dropped
    for (const { id } of dragged) {
      const node = dropped.nodes.find(node => node.id === id)
      if (!node || groups.some(group => group.nodeIds.includes(id))) continue
      const { x, y, width, height } = boxOf(node)
      const group = groups.find(({ frame }) => intersects(frame, { x: x + width / 2, y: y + height / 2, width: 0, height: 0 }))
      if (group) next = regroup(next, [id], group)
    }
    if (next !== dropped) onChange(next)
  }
  const cardGroups = (nodeId: string) => {
    const mine = groups.find(group => group.nodeIds.includes(nodeId))
    return [...(mine ? [{ label: `Tirar de ${mine.title}`, onSelect: () => onChange(regroup(layout, [nodeId])) }] : []),
      ...groups.filter(group => group !== mine).map(group => ({ label: `Pôr em ${group.title}`, onSelect: () => onChange(regroup(layout, [nodeId], group)) })),
      { label: 'Novo grupo', onSelect: () => createGroup([nodeId]) }]
  }
  // Arrumar (arrange.ts): every card, or the selected ones clear of the others. The places before it stay in memory, and
  // are offered back only while the cards are the same and where it left them (a later move is never undone with it).
  const [tidied, setTidied] = useState<{ before: Record<string, CanvasNode['position']>; after: Record<string, CanvasNode['position']> } | null>(null)
  const untidy = tidied && Object.keys(tidied.after).length === layout.nodes.length && layout.nodes.every(({ id, position }) => tidied.after[id]?.x === position.x && tidied.after[id].y === position.y) ? tidied.before : null
  useEffect(() => { if (tidied && !untidy) setTidied(null) }, [tidied, untidy])
  const place = (at: Record<string, CanvasNode['position']>) => onChange({ ...layout, nodes: layout.nodes.map(node => at[node.id] ? { ...node, position: at[node.id] } : node) })
  const tidy = (ids: readonly string[] = layout.nodes.map(node => node.id)) => {
    const wanted = layout.nodes.filter(node => ids.includes(node.id))
    const others = [...layout.nodes.filter(node => !ids.includes(node.id)).map(boxOf), ...groups.filter(group => !group.nodeIds.some(id => ids.includes(id))).map(group => group.frame)]
    const at = arrange(wanted.map(node => ({ ...boxOf(node), id: node.id, hub: node.type === 'agent' || node.type === 'terminal' })), layout.edges, groups.filter(group => group.nodeIds.every(id => ids.includes(id))), others)
    if (wanted.some(node => node.position.x !== at[node.id].x || node.position.y !== at[node.id].y)) {
      const places = Object.fromEntries(layout.nodes.map(node => [node.id, node.position]))
      setTidied({ before: places, after: { ...places, ...at } }); place(at)
    }
    void flow.fitView({ nodes: wanted.map(node => ({ id: node.id })), maxZoom: 1, duration: 200 })
  }
  const undoTidy = () => { if (untidy) place(untidy); setTidied(null) }
  const placed = (n: CanvasNode) => {
    const shown = { ...n, type: n.type in nodeTypes ? n.type : 'unknown', selected: n.id === active || chosen.includes(n.id) }
    if (!grid) return { ...shown, className: n.width && n.height ? 'sized' : undefined }
    const cell = cells[n.id]
    // Off the grid, a card stays mounted but out of sight (its terminal or page goes on, like a hidden workspace's).
    if (!cell) return { ...shown, draggable: false, className: 'off-grid' }
    return { ...shown, position: { x: cell.x, y: cell.y }, width: cell.width, height: cell.height, draggable: false, className: lit.has(n.id) ? 'sized in-grid link-lit' : 'sized in-grid' }
  }
  // Maximized: that card takes the central rectangle at zoom 1, above the backdrop (zIndex on the node: React Flow
  // writes it inline); the others stay mounted and alive but inert. The saved place and size are never touched.
  const nodes = layout.nodes.map(n => {
    const node = placed(n)
    if (maximized === null) return node
    if (n.id !== maximized) return { ...node, draggable: false, domAttributes: { inert: true } }
    const rect = maximizedRect({ x: 0, y: 0, width, height }, MINIMUM[node.type as keyof typeof MINIMUM] ?? MINIMUM.unknown)
    return { ...node, position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height, draggable: false, zIndex: 2000, className: 'sized maximized' }
  })
  // Focus goes to the maximized card and comes back where it was on restore; the change is announced.
  const [announced, setAnnounced] = useState('')
  useEffect(() => {
    if (maximized === null) return
    const before = document.activeElement, title = (id: string) => String(layout.nodes.find(node => node.id === id)?.data.title ?? 'Card')
    const element = domNode?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(maximized)}"]`)
    if (!element?.contains(before)) element?.focus({ preventScroll: true })
    setAnnounced(`${title(maximized)} maximizado`)
    const shown = maximized
    return () => {
      setAnnounced(`${title(shown)} restaurado`)
      if (before instanceof HTMLElement && before !== document.body && before.isConnected && !before.closest('[inert]')) before.focus({ preventScroll: true })
      else element?.focus({ preventScroll: true })
    }
  }, [maximized])
  // The palette's viewport commands restore first and act once the canvas's viewport is back (GridViewport's effect,
  // a child's, runs before this one).
  const afterRestore = useRef<(() => void) | null>(null)
  const restoreThen = (action: () => void) => { if (maximizedRef.current === null) return action(); afterRestore.current = action; setMaximized(null) }
  useEffect(() => { const run = afterRestore.current; if (run && maximized === null) { afterRestore.current = null; run() } })
  const maximize = useMemo(() => ({ maximized, toggle: toggleMaximized }), [maximized, toggleMaximized])
  const view = (next: LayoutView) => { setTool(null); onChange({ ...layout, view: next }) }
  // The palette's canvas actions, for the visible workspace only (re-registered on each render, so never stale).
  // The component menu and the mode switch live in the topbar, for the visible workspace only.
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  useEffect(() => { setSlot(shownWorkspace ? document.getElementById(TOPBAR_SLOT) : null) }, [shownWorkspace])
  useEffect(() => {
    if (!shownWorkspace) return
    canvasCommands.current = {
      cards: () => layout.nodes.map(node => ({ id: node.id, title: String(node.data.title ?? node.type) })), grid,
      // In the grid the viewport stays put: a card off it comes into a cell.
      focus: nodeId => restoreThen(() => { const node = flow.getNode(nodeId); if (!node) return; if (grid) { if (cells[nodeId]) setActive(nodeId); else bring(nodeId); return } setActive(nodeId); void flow.fitView({ nodes: [{ id: nodeId }], maxZoom: 1, duration: 200 }) }),
      fit: () => restoreThen(() => void flow.fitView()), toggleView: () => view({ mode: grid ? 'canvas' : 'grid' }), add: choose,
      // The maximized card, else the active one when it can rise (in the grid, only in a cell).
      maximizable: () => {
        const id = maximized ?? (active !== null && (!grid || cells[active] !== undefined) ? active : null)
        const node = id === null ? undefined : layout.nodes.find(item => item.id === id)
        return node ? { id: node.id, title: String(node.data.title ?? node.type), maximized: node.id === maximized } : null
      },
      toggleMaximize: toggleMaximized,
      tidyCommands: () => fixed ? [] : [
        ...(layout.nodes.length > 1 ? [{ id: 'tidy', label: 'Arrumar cards', run: () => tidy() }] : []), ...(untidy ? [{ id: 'tidy:undo', label: 'Desfazer arrumação', run: undoTidy }] : []),
        ...(several ? [{ id: 'tidy:selection', label: 'Arrumar seleção', run: () => tidy(chosen) }, { id: 'group:new', label: 'Agrupar seleção', run: () => createGroup(chosen) }] : []),
        ...groups.map(group => ({ id: `group:${group.id}`, label: `Ir para grupo: ${group.title}`, run: () => void flow.fitView({ nodes: group.nodeIds.map(id => ({ id })), maxZoom: 1, duration: 200 }) }))
      ],
      // G6: in the grid (not maximized), a command per cell, then the grid's own actions as the topbar and bar have them.
      gridCommands: () => {
        if (!linking) return []
        let empties = 0
        const list = all.map(cell => ({ id: `cell:${cell.id}`, label: `Ir para célula: ${cell.nodeId !== null ? titleOf(cell.nodeId) : `vazia ${++empties}`}`, run: () => selectCell(cell.id) }))
        list.push({ id: 'grid:col', label: '+ coluna', run: () => addEdge('r') }, { id: 'grid:row', label: '+ linha', run: () => addEdge('b') })
        if (active !== null && cells[active] && reconciled.grid) { const from = cells[active].id; list.push({ id: 'grid:out', label: `Tirar da grade: ${titleOf(active)}`, run: () => { if (reconciled.grid) { saveGrid(takeOut(reconciled.grid, from)); setActive(null); selectEmpty(from) } } }) }
        for (const key of Object.keys(GRID_PRESETS) as GridPresetKey[]) list.push({ id: `grid:preset:${key}`, label: `Layout ${GRID_PRESETS[key].label}`, run: () => preset(key) })
        return list
      }
    }
    return () => { canvasCommands.current = null }
  })
  // A card from the list takes the active card's cell (that one leaves the grid) or, with none active, the first empty
  // one, else the last.
  const bring = (nodeId: string) => {
    if (!reconciled.grid) return
    onChange({ ...reconciled, grid: placeFromOut(reconciled.grid, nodeId, active !== null ? cells[active]?.id ?? null : null) }); setActive(nodeId)
  }
  // The four old divisions are presets: the cards keep their reading order, the ones left over go off the grid.
  const preset = (key: GridPresetKey) => {
    const base = reconcile({ ...layout, view: { mode: 'grid' } })
    setTool(null); onChange({ ...base, grid: applyPreset(base.grid!, key) })
  }
  return <Several.Provider value={several}><CardGroups.Provider value={fixed ? null : cardGroups}><GridMode.Provider value={grid}><GridBar.Provider value={grid && maximized === null ? bar : null}><GridTags.Provider value={tags}><OffGrid.Provider value={off}><Maximize.Provider value={maximize}><ActivityContext.Provider value={activity}><ReactFlow ariaLabelConfig={ARIA} minZoom={0.25} maxZoom={2} nodes={nodes} edges={layout.edges.map(edge => ({ ...edge, type: 'capability', hidden: fixed }))} nodeTypes={nodeTypes} edgeTypes={edgeTypes} deleteKeyCode={null}
    panOnDrag={!tool && !fixed} zoomOnScroll={false} panOnScroll={!fixed} zoomOnPinch={!fixed} zoomOnDoubleClick={!fixed} nodesDraggable={!fixed} nodesConnectable={!fixed}
    // A pan or zoom that ends between device pixels leaves every card's page resampled (blurred text): put the
    // translation on the pixel grid. Null when it already is, so the move this asks for does not ask for another.
    onMoveEnd={(_, viewport) => { if (fixed) return; const snapped = snapViewport(viewport, window.devicePixelRatio); if (snapped) void flow.setViewport(snapped) }}
    multiSelectionKeyCode={null} selectionKeyCode={null} onPaneClick={() => { select([]); selectEmpty(null) }} onPointerDownCapture={headerPress}
    onClickCapture={pick} onMouseDownCapture={pressPick} onNodeDragStop={(_, _node, dragged) => dropInGroup(dragged)} onNodeClick={(_, node) => { if (several) setActive(node.id) }}
    onContextMenuCapture={event => {
      if (!several || !chosen.includes((event.target as Element).closest?.('.react-flow__node')?.getAttribute('data-id') ?? '')) return
      paneMenu.open(event, 'Menu da seleção', [{ label: 'Agrupar', onSelect: () => createGroup(chosen) }, { label: 'Arrumar seleção', onSelect: () => tidy(chosen) }])
    }}
    className={[grid && 'grid-mode', maximized !== null && 'maximizing'].filter(Boolean).join(' ') || undefined}
    // T7 and F3: an OS file drag (the connection drag is React Flow's pointer events, not HTML drag and drop) dropped
    // on the canvas's empty area is routed by extension: one .json opens the component import review, documents
    // open as File cards at the drop point. Over a card nothing drops; a hint says to drop outside the cards.
    onDragOver={event => {
      if (!osFiles(event)) return
      event.preventDefault()
      if (onCard(event)) { event.dataTransfer.dropEffect = 'none'; dropHint(event.clientX, event.clientY); return }
      dropHint(null); event.dataTransfer.dropEffect = 'copy'
    }}
    onDrop={event => {
      if (!osFiles(event)) return
      event.preventDefault(); dropHint(null)
      if (!fileDrag(event)) return
      void dropFiles(Array.from(event.dataTransfer.files), flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
    }}
    onPaneContextMenu={event => { if (grid || tool) event.preventDefault(); else openPane(event) }}
    onKeyDownCapture={event => {
      // §11: the focused card itself (not a terminal or field inside it) moves by arrows, 8 px or 32 with Shift, and
      // resizes with Alt down to its kind's D9 minimum; saved like a drag or a NodeResizer change.
      const step = ARROWS[event.key], target = event.target as HTMLElement
      // The canvas's first Esc on a maximized card restores and keeps it active: taken here, before React Flow's node
      // wrapper (its Esc unselects) and the window listener; Esc owned by a terminal, field or menu stays theirs.
      if (event.key === 'Escape' && maximized !== null && !target.closest?.(OWNS_ESCAPE)) { event.preventDefault(); event.stopPropagation(); setMaximized(null); return }
      if (fixed || !step || !target.classList?.contains('react-flow__node') || event.ctrlKey || event.metaKey) return
      const nodeId = target.getAttribute('data-id'), node = layout.nodes.find(item => item.id === nodeId)
      if (!node) return
      event.preventDefault(); event.stopPropagation()
      const by = event.shiftKey ? 32 : 8, [dx, dy] = [step[0] * by, step[1] * by]
      if (!event.altKey) {
        const moving = chosen.includes(node.id) ? chosen : [node.id]
        return place(Object.fromEntries(layout.nodes.filter(item => moving.includes(item.id)).map(item => [item.id, { x: item.position.x + dx, y: item.position.y + dy }])))
      }
      const measured = flow.getNode(node.id)?.measured, [minWidth, minHeight] = MINIMUM[node.type as keyof typeof MINIMUM] ?? MINIMUM.unknown
      const width = node.width ?? measured?.width ?? minWidth, height = node.height ?? measured?.height ?? minHeight
      const next = { ...node, width: Math.max(minWidth, Math.round(width + dx)), height: Math.max(minHeight, Math.round(height + dy)) }
      onChange({ ...layout, nodes: layout.nodes.map(item => item.id === node.id ? next : item) })
    }}
    onNodesChange={changes => {
      for (const change of changes) if (change.type === 'select') {
        setActive(current => change.selected ? change.id : current === change.id ? null : current)
        if (!change.selected) setPicked(current => current.includes(change.id) ? current.filter(id => id !== change.id) : current)
      }
      // In the grid (or maximized) the nodes' place and size are the view's: only the canvas's changes are saved.
      // Card positions stay whole (snap.ts): a dragged card never rests on a fraction of a pixel.
      const kept = fixed ? [] : changes.filter(change => change.type !== 'select').map(change => change.type === 'position' && change.position ? { ...change, position: wholePosition(change.position) } : change)
      if (kept.length) onChange({ ...layout, nodes: applyNodeChanges(kept, layout.nodes) as CanvasNode[] })
    }}
    connectionMode={ConnectionMode.Loose} connectionRadius={40}
    onConnect={connection => connect(connection.source, connection.target)}
    onConnectEnd={(event, connection) => {
      // Dropped on a card but off its handles: the whole card is the target; the direction is plannedEdges' call.
      if (connection.isValid || !connection.fromNode) return
      const point = 'changedTouches' in event ? event.changedTouches[0] : event
      const nodeId = document.elementFromPoint(point.clientX, point.clientY)?.closest('.react-flow__node')?.getAttribute('data-id')
      if (nodeId && nodeId !== connection.fromNode.id) connect(connection.fromNode.id, nodeId)
    }}>
    <GridViewport identity={fixed}/>
    {paneMenu.element}
    {groups.length > 0 && <GroupFrames groups={groups} editing={naming} onEditing={setNaming} onRename={renameGroup} onMenu={paneMenu.open} entries={groupEntries}
      onMove={(from, by) => place(Object.fromEntries([...from].map(([id, at]) => [id, wholePosition({ x: at.x + by.x, y: at.y + by.y })])))}/>}
    {lasso && <div className="draw-rect lasso" style={{ left: lasso.x, top: lasso.y, width: lasso.width, height: lasso.height }}/>}
    {several && <Panel position="bottom-center" className="grid-bar nodrag nopan"><div role="toolbar" aria-label="Cards selecionados">
      <span className="grid-bar-name">{chosen.length} cards selecionados</span>
      <button onClick={() => createGroup(chosen)}>Agrupar</button>
      <button onClick={() => tidy(chosen)}>Arrumar seleção</button>
      <button onClick={() => select([])}>Limpar seleção</button>
    </div></Panel>}
    {/* The backdrop lives in the viewport (zoom 1 here, so screen coordinates), between the other cards and the maximized
        one; .maximizing lifts the renderer over the panels. A click restores and never reaches the pane. */}
    {maximized !== null && <ViewportPortal><div className="maximize-backdrop nopan" aria-hidden="true" style={{ width, height }}
      onMouseDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation() }}
      onClick={event => { event.stopPropagation(); setMaximized(null) }}/></ViewportPortal>}
    <p className="sr-only" role="status" aria-live="polite">{announced}</p>
    {createPortal(<div ref={hint} className="drop-hint" role="status" hidden>Solte fora dos cards para abrir o arquivo</div>, document.body)}
    {!fixed && <><Background gap={24} size={2} color="var(--sc-dot)"/><Zoom minimap={minimap} onMinimap={showMinimap}/>{minimap && <Minimap/>}</>}
    <Panel position="top-center" className="component-panel" inert={maximized !== null}><ComponentMenu tool={tool} disabled={false} choose={choose}/></Panel>
    {linking && <ViewportPortal><GridLinks links={links} width={width} height={height} sessionOf={sessionOf}/></ViewportPortal>}
    {sendFrom !== null && <ViewportPortal><GridSend from={cells[sendFrom]} targets={all.filter(cell => cell.nodeId !== null && cell.nodeId !== sendFrom).map(cell => ({ ...cell, nodeId: cell.nodeId!, title: titleOf(cell.nodeId!) }))}
      width={width} height={height} domNode={domNode} onPick={nodeId => { setSending(null); connect(sendFrom, nodeId) }}/></ViewportPortal>}
    {grid && root && maximized === null && <ViewportPortal><GridGutters root={root} gutters={gutters} onSizing={setSizing} onSave={saveRoot}/></ViewportPortal>}
    {grid && moving && <ViewportPortal><div className="grid-drag-cover nodrag nopan" aria-hidden="true" style={{ width, height }}>
      {moving.zone && <div className={`grid-drop-preview ${moving.zone.kind}`} style={{ left: moving.zone.preview.x, top: moving.zone.preview.y, width: moving.zone.preview.width, height: moving.zone.preview.height }}/>}
    </div></ViewportPortal>}
    {grid && root && maximized === null && <ViewportPortal><GridEmpty cells={all} selected={selectedCell} onSelect={cell => { setActive(null); selectEmpty(cell) }} onCreate={(kind, cell, chosen) => { selectEmpty(cell); createIn(kind, cell, chosen) }}/></ViewportPortal>}
    {/* G4: the bottom bar, for the selected cell: new empty cells around it, Tirar da grade, Remover célula, and the
        active card's own menu (CardToolbar renders into it). */}
    {grid && maximized === null && selectedCell !== null && <Panel position="bottom-center" className="grid-bar nodrag nopan">
      <div role="toolbar" aria-label="Célula da grade" title="Ctrl+Alt+setas: célula vizinha · Ctrl+Alt+Shift+setas: trocar com ela"
        aria-keyshortcuts="Control+Alt+ArrowLeft Control+Alt+ArrowRight Control+Alt+ArrowUp Control+Alt+ArrowDown Control+Alt+Shift+ArrowLeft Control+Alt+Shift+ArrowRight Control+Alt+Shift+ArrowUp Control+Alt+Shift+ArrowDown">
        <span className="grid-bar-name">{active !== null && cells[active] ? String(layout.nodes.find(node => node.id === active)?.data.title ?? 'Card') : 'célula vazia'}</span>
        <span className="grid-bar-group" role="group" aria-label="Nova célula vazia">{([['l', '←', 'à esquerda'], ['t', '↑', 'acima'], ['b', '↓', 'abaixo'], ['r', '→', 'à direita']] as [Side, string, string][]).map(([side, arrow, where]) =>
          <button key={side} aria-label={`Nova célula ${where}`} title={`Nova célula vazia ${where}`} onClick={() => cellAction((gridNow, cell) => { const added = addEmpty(gridNow, { cell, side }); return { grid: added.grid, select: added.cell ?? cell } })}>{arrow}</button>)}</span>
        {active !== null && cells[active] && <button onClick={() => cellAction((gridNow, cell) => ({ grid: takeOut(gridNow, cell), select: cell }))}>Tirar da grade</button>}
        <button onClick={() => cellAction((gridNow, cell) => ({ grid: removeCell(gridNow, cell), select: null }))}>Remover célula</button>
        {active !== null && cells[active] && (sendFrom === active
          ? <><span className="grid-bar-hint" role="status">Escolha a célula de destino</span><button onClick={() => setSending(null)}>Cancelar</button></>
          : all.some(cell => cell.nodeId !== null && cell.nodeId !== active) && <button title="Conectar este card a outra célula" onClick={() => setSending(active)}>Enviar para…</button>)}
        <div className="grid-bar-card" ref={setBar}/>
      </div>
    </Panel>}
    {slot && !fixed && layout.nodes.length > 1 && createPortal(<><button title="Reorganiza os cards sem sobreposição, com os ligados juntos" onClick={() => tidy()}>Arrumar</button>
      {untidy && <button title="Volta os cards para onde estavam" onClick={undoTidy}>Desfazer arrumação</button>}</>, slot)}
    {slot && createPortal(<ViewSwitch grid={grid} onView={view} onPreset={preset} onEdge={addEdge}
      outside={grid && out.length > 0 ? <OffGridMenu items={out.map(nodeId => ({ id: nodeId, title: String(layout.nodes.find(node => node.id === nodeId)?.data.title) }))} swaps={active !== null && !!cells[active]} onBring={bring} onPress={(event, nodeId) => startMove(event, { node: nodeId })}/> : null}/>, slot)}
    {tool && <DrawLayer tool={tool} onCancel={cancel} onDraw={area => { setTool(null); create(tool, area) }}/>}
  </ReactFlow></ActivityContext.Provider></Maximize.Provider></OffGrid.Provider></GridTags.Provider></GridBar.Provider></GridMode.Provider></CardGroups.Provider></Several.Provider>
}

// The canvas's viewport is kept while the grid or a maximized card shows (at zoom 1, unmoved) and comes back with the
// canvas: one condition, so switching between the two never saves the identity over the real viewport.
function GridViewport({ identity }: { identity: boolean }) {
  const flow = useReactFlow(), saved = useRef<Viewport | null>(null)
  useEffect(() => {
    if (identity) { saved.current = flow.getViewport(); void flow.setViewport({ x: 0, y: 0, zoom: 1 }) }
    else if (saved.current) { void flow.setViewport(saved.current); saved.current = null }
  }, [identity])
  return null
}
// G5/L2: the grid's links, under the cards at zoom 1 (screen coordinates), along the gaps, never taking the pointer.
// At rest all but invisible (the header tags tell the connection); lit, flowing and glowing in the gap while a request
// or a message travels on it.
function GridLinks({ links, width, height, sessionOf }: { links: GridLink[]; width: number; height: number; sessionOf(nodeId: string): string }) {
  const { live } = useContext(ActivityContext)
  if (!links.length) return null
  return <svg className="grid-links" width={width} height={height} aria-hidden="true">{links.map(link => {
    const busy = busyPair(live, sessionOf(link.source), sessionOf(link.target))
    return <g key={link.id} className="grid-link" data-source={link.source} data-target={link.target}>
      <path className={`react-flow__edge-path edge-line${busy ? ' on' : ''}`} d={link.path}/>
    </g>
  })}</svg>
}
// G5: "Enviar para…": every other occupied cell is a target (a click connects), and a line follows the pointer from
// the card's cell. Esc or Cancelar (in the bar) leaves.
function GridSend({ from, targets, width, height, domNode, onPick }: { from: Rect; targets: (GridCellRect & { nodeId: string; title: string })[]; width: number; height: number; domNode: HTMLElement | null; onPick(nodeId: string): void }) {
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    const move = (event: PointerEvent) => { const box = domNode?.getBoundingClientRect(); if (box) setPointer({ x: event.clientX - box.left, y: event.clientY - box.top }) }
    window.addEventListener('pointermove', move, true)
    return () => window.removeEventListener('pointermove', move, true)
  }, [domNode])
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 }
  return <>
    {pointer && <svg className="grid-links grid-send" width={width} height={height} aria-hidden="true"><path className="grid-send-line" d={`M${start.x} ${start.y}L${pointer.x} ${pointer.y}`}/></svg>}
    {targets.map(target => <button key={target.id} className="grid-send-target nodrag nopan" style={{ left: target.x, top: target.y, width: target.width, height: target.height }}
      aria-label={`Enviar para ${target.title}`} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onPick(target.nodeId) }}>{target.title}</button>)}
  </>
}
// G2: a handle on each gap of the grid, over the pane at zoom 1 (screen coordinates, outside the nodes). A drag moves
// only the two neighbours (resize, 8% floor): the tree is the canvas's local state while it lasts, saved on release,
// dropped by Esc; body.card-resizing holds every terminal's fit and PTY resize until then (use-terminal-view). A double
// click makes the split's weights equal; with focus, the arrows of its axis move it 2%.
function GridGutters({ root, gutters, onSizing, onSave }: { root: Tree; gutters: Gutter[]; onSizing(tree: Tree | null): void; onSave(tree: Tree): void }) {
  const drag = useRef<{ pointer: number; from: number; start: Tree; gutter: Gutter; tree: Tree; element: HTMLElement; escape(event: KeyboardEvent): void } | null>(null)
  const end = (save: boolean) => {
    const current = drag.current
    if (!current) return
    drag.current = null
    document.body.classList.remove('card-resizing')
    if (current.element.hasPointerCapture(current.pointer)) current.element.releasePointerCapture(current.pointer)
    window.removeEventListener('keydown', current.escape, true)
    onSizing(null)
    if (save && current.tree !== current.start) onSave(current.tree)
  }
  // Unmounted mid-drag (maximized, canvas, workspace closed): nothing is saved and the terminals may fit again.
  useEffect(() => () => { const current = drag.current; if (!current) return; drag.current = null; document.body.classList.remove('card-resizing'); window.removeEventListener('keydown', current.escape, true) }, [])
  return <>{gutters.map(gutter => {
    const split = splitAt(root, gutter.path), across = gutter.axis === 'h'
    const pair = split ? split.weights[gutter.index] + split.weights[gutter.index + 1] : 1
    const value = split ? Math.round(split.weights[gutter.index] / pair * 100) : 50
    return <div key={`${gutter.path.join('.')}:${gutter.index}`} className={`grid-gutter nodrag nopan ${across ? 'cols' : 'rows'}`} role="separator" tabIndex={0}
      aria-orientation={across ? 'vertical' : 'horizontal'} aria-label={across ? 'Redimensionar colunas' : 'Redimensionar linhas'}
      aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}
      style={{ left: gutter.x, top: gutter.y, width: gutter.width, height: gutter.height }}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return
        event.preventDefault(); event.stopPropagation()
        const element = event.currentTarget
        element.setPointerCapture(event.pointerId)
        const escape = (key: KeyboardEvent) => { if (key.key === 'Escape') { key.preventDefault(); key.stopPropagation(); end(false) } }
        drag.current = { pointer: event.pointerId, from: across ? event.clientX : event.clientY, start: root, gutter, tree: root, element, escape }
        document.body.classList.add('card-resizing')
        window.addEventListener('keydown', escape, true)
      }}
      onPointerMove={event => {
        const current = drag.current
        if (!current || event.pointerId !== current.pointer || current.gutter.room <= 0) return
        current.tree = resize(current.start, current.gutter.path, current.gutter.index, ((across ? event.clientX : event.clientY) - current.from) / current.gutter.room)
        onSizing(current.tree)
      }}
      onPointerUp={event => { if (drag.current?.pointer === event.pointerId) end(true) }}
      onPointerCancel={event => { if (drag.current?.pointer === event.pointerId) end(false) }}
      onLostPointerCapture={event => { if (drag.current?.pointer === event.pointerId) end(true) }}
      onDoubleClick={event => { event.stopPropagation(); onSave(equalize(root, gutter.path)) }}
      onKeyDown={event => {
        const step = across ? { ArrowLeft: -0.02, ArrowRight: 0.02 }[event.key] : { ArrowUp: -0.02, ArrowDown: 0.02 }[event.key]
        if (step === undefined || drag.current) return
        event.preventDefault(); event.stopPropagation()
        onSave(resize(root, gutter.path, gutter.index, step))
      }}/>
  })}</>
}
// Canvas ↔ grade for this workspace (saved with its layout), and the layout presets (the old divisions).
// G4: the presets in a Layout menu, + coluna / + linha (an empty cell at the outer edge), the off-grid count.
function ViewSwitch({ grid, onView, onPreset, onEdge, outside }: { grid: boolean; onView(view: LayoutView): void; onPreset(key: GridPresetKey): void; onEdge(edge: Side): void; outside: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <div className="view-switch" role="group" aria-label="Modo de exibição">
    <button aria-pressed={!grid} onClick={() => { if (grid) onView({ mode: 'canvas' }) }}>Canvas</button>
    <button aria-pressed={grid} onClick={() => { if (!grid) onView({ mode: 'grid' }) }}>Grade</button>
    {grid && <span role="group" aria-label="Layout da grade">
      <span className="card-menu" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false) }} onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}>
        <button aria-haspopup="menu" aria-expanded={open} title="Aplica um layout (os cards que não couberem saem da grade)" onClick={() => setOpen(!open)}>Layout</button>
        {open && <div role="menu" aria-label="Layouts da grade">{(Object.keys(GRID_PRESETS) as GridPresetKey[]).map(key =>
          <button key={key} role="menuitem" aria-label={`Grade ${GRID_PRESETS[key].label}`} onClick={() => { setOpen(false); onPreset(key) }}>{GRID_PRESETS[key].label}</button>)}</div>}
      </span>
      <button title="Nova coluna vazia à direita" onClick={() => onEdge('r')}>+ coluna</button>
      <button title="Nova linha vazia embaixo" onClick={() => onEdge('b')}>+ linha</button>
      {outside}
    </span>}
  </div>
}
// The cards taken off the grid, behind a count (no column taken from the grid): a click brings one in (into the active
// card's cell, which goes out, else the first empty one, else the last), a drag drops it on a zone.
function OffGridMenu({ items, swaps, onBring, onPress }: { items: { id: string; title: string }[]; swaps: boolean; onBring(nodeId: string): void; onPress(event: React.PointerEvent, nodeId: string): void }) {
  const [open, setOpen] = useState(false)
  return <span className="card-menu" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false) }} onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}>
    <button aria-haspopup="menu" aria-expanded={open} aria-label={`Fora da grade (${items.length})`} onClick={() => setOpen(!open)}>Fora da grade · {items.length}</button>
    {open && <div role="menu" className="off-grid-list" aria-label="Fora da grade">{items.map(item =>
      <button key={item.id} role="menuitem" title={swaps ? 'Troca com o card ativo (ou arraste para uma zona da grade)' : 'Vai para a primeira célula vazia, ou a última (ou arraste para uma zona)'}
        onPointerDown={event => onPress(event, item.id)} onClick={() => { setOpen(false); onBring(item.id) }}>{item.title}</button>)}</div>}
  </span>
}
// G4: each empty cell, dashed, selectable, with the component bar's kinds (and the terminal presets): the card is made
// in that cell.
function GridEmpty({ cells, selected, onSelect, onCreate }: { cells: GridCellRect[]; selected: string | null; onSelect(cell: string): void; onCreate(kind: ToolKind, cell: string, preset?: Preset): void }) {
  const [presets, setPresets] = useState<Preset[]>([])
  const empty = cells.filter(cell => cell.nodeId === null)
  useEffect(() => { if (empty.length) void api.presets().then(result => setPresets(result.presets), () => {}) }, [empty.length > 0])
  return <>{empty.map(cell => <div key={cell.id} className={`grid-empty nodrag nopan${selected === cell.id ? ' selected' : ''}`} role="group" aria-label="Célula vazia"
    style={{ left: cell.x, top: cell.y, width: cell.width, height: cell.height }} onClick={event => { event.stopPropagation(); onSelect(cell.id) }}>
    <span className="grid-empty-label">célula vazia</span>
    <span className="grid-empty-kinds">
      {([['terminal', '>_ Terminal'], ['note', '≡ Nota'], ['portal', '◎ Portal'], ['file', '▤ Arquivo'], ['agent', '✦ Agente']] as [ToolKind, string][]).map(([kind, label]) =>
        <button key={kind} onClick={event => { event.stopPropagation(); onCreate(kind, cell.id) }}>{label}</button>)}
      {presets.map(preset => <button key={preset.id} title={preset.startup || 'Só o PowerShell'} onClick={event => { event.stopPropagation(); onCreate('terminal', cell.id, preset) }}>{preset.label}</button>)}
    </span>
  </div>)}</>
}
