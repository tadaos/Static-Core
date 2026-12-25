import type { Layout } from '../../packages/protocol'

// A change to a workspace's layout, made over the layout as it is now and never over the one a render saw: a connection
// saved between that render and the change would leave with it. Returning the same layout changes nothing.
// passing: one frame of a drag or a resize, only shown; the change that ends it saves.
export type ChangeLayout = (make: (layout: Layout) => Layout, passing?: boolean) => void

// draw shows a layout, save shows and saves it (and says so with `saved`). What was only drawn is saved with the next
// save, `wait` ms after the last frame (a drag may end without a last change: its card removed, a second touch), or when
// someone needs main up to date (flush).
export function layoutWriter({ get, draw, save, wait = 500 }: { get(id: string): Layout | undefined; draw(id: string, layout: Layout): void; save(id: string, layout: Layout): void; wait?: number }) {
  const drawn = new Map<string, ReturnType<typeof setTimeout>>()
  const saved = (id: string) => { clearTimeout(drawn.get(id)); drawn.delete(id) }
  const finish = (id: string) => { saved(id); const layout = get(id); if (layout) save(id, layout) }
  return {
    change(id: string, make: (layout: Layout) => Layout, passing = false) {
      const layout = get(id), next = layout && make(layout)
      if (!next || next === layout) return
      if (!passing) { saved(id); return save(id, next) }
      draw(id, next)
      clearTimeout(drawn.get(id))
      drawn.set(id, setTimeout(() => finish(id), wait))
    },
    saved,
    flush() { for (const id of [...drawn.keys()]) finish(id) }
  }
}
