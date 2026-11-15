// A card's page (an iframe, a terminal) is drawn on whole device pixels; the canvas moves it by its viewport's
// translation. Left on a fraction of a pixel, the page is resampled and its text looks blurred. So the translation is
// put on the device-pixel grid when a move ends, and card positions are kept whole.
export type View = { x: number; y: number; zoom: number }

/** The viewport with its translation on the device-pixel grid, or null when it already is. */
export function snapViewport(view: View, ratio: number): View | null {
  const scale = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  const x = Math.round(view.x * scale) / scale, y = Math.round(view.y * scale) / scale
  return Math.abs(x - view.x) < 1e-6 && Math.abs(y - view.y) < 1e-6 ? null : { x, y, zoom: view.zoom }
}

export const wholePosition = (position: { x: number; y: number }) => ({ x: Math.round(position.x), y: Math.round(position.y) })
