import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { useReactFlow } from '@xyflow/react'

export type Area = { x: number; y: number; width: number; height: number }
// component:<id>: an installed custom component (§6.4).
// file: a File card (plano-arquivos F1); the drawn area places it and main's picker chooses the file.
// agent: an agent card, one agent of the engine (cards/AgentCard).
export type ToolKind = 'terminal' | 'note' | 'portal' | 'file' | 'agent' | `component:${string}`
// Smallest card that can be drawn, in flow units; a smaller rectangle is discarded and the tool stays on.
export const MIN_AREA = { width: 160, height: 120 }
// showcase: never drawn (only an agent makes one, contrato 6.11), main's own size.
export const DEFAULT_SIZE: Record<string, { width: number; height: number }> = { terminal: { width: 420, height: 250 }, note: { width: 290, height: 210 }, portal: { width: 360, height: 215 }, file: { width: 460, height: 560 }, agent: { width: 440, height: 480 }, showcase: { width: 720, height: 560 }, component: { width: 300, height: 260 } }
const NAMES: Record<string, string> = { terminal: 'o Terminal', note: 'a Nota', portal: 'o Portal', file: 'o Arquivo', agent: 'o Agente' }

// The tool mode (A1a): over the whole canvas while a component type is chosen, dragging draws the new card's area.
// Esc cancels, during the drag too. Sizes are converted to flow units, so the card has the drawn size at any zoom.
export function DrawLayer({ tool, onDraw, onCancel }: { tool: ToolKind; onDraw(area: Area): void; onCancel(): void }) {
  const flow = useReactFlow()
  const layer = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [tooSmall, setTooSmall] = useState(false)
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setDrag(null); onCancel() } }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onCancel])
  const point = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY })
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const { x, y } = point(event)
    setDrag({ x0: x, y0: y, x1: x, y1: y }); setTooSmall(false)
  }
  const move = (event: PointerEvent<HTMLDivElement>) => { if (drag) setDrag({ ...drag, x1: event.clientX, y1: event.clientY }) }
  const up = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag) return
    setDrag(null)
    const from = flow.screenToFlowPosition({ x: Math.min(drag.x0, event.clientX), y: Math.min(drag.y0, event.clientY) })
    const to = flow.screenToFlowPosition({ x: Math.max(drag.x0, event.clientX), y: Math.max(drag.y0, event.clientY) })
    // A click (no drag) places the kind's default size there (prototype §4), all above D9's minimums.
    const clicked = Math.abs(event.clientX - drag.x0) < 4 && Math.abs(event.clientY - drag.y0) < 4
    const size = DEFAULT_SIZE[tool] ?? DEFAULT_SIZE.component
    const area = clicked ? { x: from.x, y: from.y, ...size } : { x: from.x, y: from.y, width: Math.round(to.x - from.x), height: Math.round(to.y - from.y) }
    if (area.width < MIN_AREA.width || area.height < MIN_AREA.height) return setTooSmall(true)
    onDraw(area)
  }
  const box = layer.current?.getBoundingClientRect()
  const rect = drag && box && { left: Math.min(drag.x0, drag.x1) - box.left, top: Math.min(drag.y0, drag.y1) - box.top, width: Math.abs(drag.x1 - drag.x0), height: Math.abs(drag.y1 - drag.y0) }
  const name = NAMES[tool] ?? 'o componente'
  return <div ref={layer} className="draw-layer" aria-label={`Desenhar ${name}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)}>
    <p className="draw-hint" role="status">{tooSmall ? `Área pequena demais: o mínimo é ${MIN_AREA.width}×${MIN_AREA.height}. Desenhe de novo ou tecle Esc.` : `Arraste para desenhar ${name} ou clique para o tamanho padrão · Esc cancela`}</p>
    {rect && <div className="draw-rect" style={rect}/>}
  </div>
}
