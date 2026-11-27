// Page geometry of the File card's viewer: where each page (or line block) sits in the scroll, which ones are near the
// visible area (only those are drawn; the rest are empty boxes of the right size) and the zoom steps.

export type Size = { width: number; height: number }

export const GAP = 12
// The top of each page at this scale, and the total height (pages stacked with GAP between and around them).
export function stack(sizes: readonly Size[], scale: number, gap = GAP): { tops: number[]; total: number } {
  const tops: number[] = []
  let y = gap
  for (const size of sizes) { tops.push(y); y += Math.round(size.height * scale) + gap }
  return { tops, total: y }
}
// The first page whose bottom is below `y` (binary search over the stacked tops).
export function pageAt(tops: readonly number[], heights: readonly number[], y: number): number {
  let low = 0, high = tops.length - 1
  if (high < 0) return -1
  while (low < high) {
    const middle = (low + high) >> 1
    if (tops[middle] + heights[middle] < y) low = middle + 1
    else high = middle
  }
  return low
}
// The pages to draw for a scroll position: the visible ones plus `overscan` on each side.
export function visibleRange(tops: readonly number[], heights: readonly number[], scrollTop: number, viewport: number, overscan = 1): [number, number] {
  if (!tops.length) return [0, -1]
  const first = pageAt(tops, heights, scrollTop), last = pageAt(tops, heights, scrollTop + viewport)
  return [Math.max(0, first - overscan), Math.min(tops.length - 1, last + overscan)]
}

export const ZOOMS = [0.25, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const
export const MIN_ZOOM = ZOOMS[0], MAX_ZOOM = ZOOMS[ZOOMS.length - 1]
// The next zoom step from `current` (which may be between steps, after Ajustar à largura).
export function stepZoom(current: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOMS.find(step => step > current + 0.001) ?? MAX_ZOOM
  return [...ZOOMS].reverse().find(step => step < current - 0.001) ?? MIN_ZOOM
}
// The scale that makes the widest page fill the available width.
export function fitWidth(sizes: readonly Size[], available: number, gap = GAP): number {
  const widest = Math.max(1, ...sizes.map(size => size.width))
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (available - 2 * gap) / widest))
}
