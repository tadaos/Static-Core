import { watch } from 'node:fs'
import type { ComponentChanged } from '../../../packages/protocol/components'
import type { z } from 'zod'

export function watchComponent(root: string, node: z.infer<typeof ComponentChanged>['node'], changed: (event: z.infer<typeof ComponentChanged>) => void, invalidate: () => void, delay = 150) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let manifest = false
  let closed = false
  const emit = () => {
    if (closed) return
    changed({ node, reason: manifest ? 'manifest' : 'files' })
    manifest = false
  }
  const watcher = watch(root, { recursive: true }, (_event, filename) => {
    if (closed) return
    invalidate()
    manifest ||= filename === null || filename.toString().replaceAll('\\', '/') === 'component.json'
    clearTimeout(timer)
    timer = setTimeout(emit, delay)
  })
  watcher.on('error', () => {
    invalidate()
    manifest = true
    clearTimeout(timer)
    timer = setTimeout(emit, delay)
  })
  return () => {
    closed = true
    clearTimeout(timer)
    watcher.close()
  }
}
