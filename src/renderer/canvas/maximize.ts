// Maximizar (plano-maximizar-card): the card rises over the canvas at zoom 1, in a central rectangle of the canvas's
// area, with a band above it for the active card's toolbar (NodeToolbar, Position.Top).
type Rect = { x: number; y: number; width: number; height: number }
export const MAXIMIZED_BAND = 48, MAXIMIZED_MARGIN = 16

// ~90% of the width and up to ~88% of the height, never past the margins, never below the kind's minimum while the
// area allows it; one final size (no animation), so a terminal's PTY resizes once.
export function maximizedRect(area: Rect, minimum: readonly [number, number] = [0, 0]): Rect {
  const roomWidth = Math.max(0, area.width - 2 * MAXIMIZED_MARGIN), roomHeight = Math.max(0, area.height - MAXIMIZED_BAND - MAXIMIZED_MARGIN)
  const width = Math.min(roomWidth, Math.max(Math.round(area.width * 0.9), minimum[0]))
  const height = Math.min(roomHeight, Math.max(Math.round(area.height * 0.88), minimum[1]))
  return { x: area.x + Math.round((area.width - width) / 2), y: area.y + MAXIMIZED_BAND + Math.round((roomHeight - height) / 2), width, height }
}

// A double click on the header toggles, except on its controls (the pencil, the menu, a field, a link).
export const HEADER_CONTROLS = 'button, input, textarea, select, a, [role=menu], .card-menu'
export const ignoresDoubleClick = (target: EventTarget | null) =>
  !!target && typeof (target as Element).closest === 'function' && (target as Element).closest(HEADER_CONTROLS) !== null
