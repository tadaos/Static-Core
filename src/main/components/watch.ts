import { lstatSync, watch, type FSWatcher } from 'node:fs'
import type { ComponentChanged } from '../../../packages/protocol/components'
import type { z } from 'zod'

// The folder that is at root now, or undefined. Another one put in its place has another id.
function folderId(root: string): string | undefined {
  try { const info = lstatSync(root, { bigint: true }); return info.isDirectory() ? `${info.dev}:${info.ino}` : undefined } catch { return undefined }
}
// How often a burst of events may look at the root, and how often a missing one is looked for.
const CHECK_MS = 100, RETURN_MS = 2000

export function watchComponent(root: string, node: z.infer<typeof ComponentChanged>['node'], changed: (event: z.infer<typeof ComponentChanged>) => void, invalidate: () => void, delay = 150, returnMs = RETURN_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  let watcher: FSWatcher | undefined
  let manifest = false
  let closed = false
  const emit = () => {
    if (closed) return
    changed({ node, reason: manifest ? 'manifest' : 'files' })
    manifest = false
  }
  const touch = (whole: boolean) => {
    invalidate()
    manifest ||= whole
    clearTimeout(timer)
    timer = setTimeout(emit, delay)
  }
  const arm = () => {
    const id = folderId(root)
    let checked = 0
    const current = watch(root, { recursive: true }, (_event, filename) => {
      if (closed || watcher !== current) return
      // On Windows a deleted root gives no error: its watcher repeats 'rename' without end, a core's worth, and each one
      // puts the notice off. So the root is looked at on the first event and then at most every CHECK_MS.
      const now = Date.now()
      if (now - checked >= CHECK_MS) {
        checked = now
        if (folderId(root) !== id) return lost()
      }
      touch(filename === null || filename.toString().replaceAll('\\', '/') === 'component.json')
    })
    watcher = current
    current.on('error', () => { if (!closed && watcher === current) lost() })
  }
  // The watched folder is gone, or another is in its place: that is told once, and the watch starts again when there is one.
  const lost = () => {
    watcher?.close()
    watcher = undefined
    touch(true)
    poll ??= setInterval(() => {
      if (!folderId(root)) return
      try { arm() } catch { return }
      clearInterval(poll)
      poll = undefined
      touch(true)
    }, returnMs)
  }
  arm()
  return () => {
    closed = true
    clearTimeout(timer)
    clearInterval(poll)
    watcher?.close()
  }
}
