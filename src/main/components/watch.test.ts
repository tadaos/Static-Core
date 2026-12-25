import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { watchComponent } from './watch'

const cleanup: (() => void)[] = []
afterEach(() => { for (const step of cleanup.splice(0).reverse()) step() })
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
function setup(returnMs: number) {
  const base = mkdtempSync(join(tmpdir(), 'component-watch-')), root = join(base, 'pkg'), changed = vi.fn(), invalidate = vi.fn()
  mkdirSync(root)
  writeFileSync(join(root, 'component.json'), '{}')
  const node = { workspaceId: randomUUID(), nodeId: randomUUID() }
  cleanup.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }), watchComponent(root, node, changed, invalidate, 20, returnMs))
  return { root, node, changed, invalidate }
}

it('tells once that the folder is gone, goes quiet, and watches again when it returns', async () => {
  const t = setup(400)
  rmSync(t.root, { recursive: true })
  await vi.waitFor(() => expect(t.changed).toHaveBeenCalled(), { timeout: 3000 })
  await wait(300)
  t.changed.mockClear()
  t.invalidate.mockClear()
  // Without the fix this window alone sees tens of thousands of events.
  await wait(500)
  expect(t.invalidate).not.toHaveBeenCalled()
  expect(t.changed).not.toHaveBeenCalled()
  mkdirSync(t.root)
  await vi.waitFor(() => expect(t.changed).toHaveBeenCalledExactlyOnceWith({ node: t.node, reason: 'manifest' }), { timeout: 3000 })
  await wait(200)
  t.changed.mockClear()
  writeFileSync(join(t.root, 'main.js'), '1')
  await vi.waitFor(() => expect(t.changed).toHaveBeenCalledWith({ node: t.node, reason: 'files' }), { timeout: 3000 })
})
it('follows the folder put in the place of the deleted one', async () => {
  const t = setup(50)
  rmSync(t.root, { recursive: true })
  mkdirSync(t.root)
  await vi.waitFor(() => expect(t.changed).toHaveBeenCalled(), { timeout: 3000 })
  await wait(500)
  t.changed.mockClear()
  writeFileSync(join(t.root, 'main.js'), '1')
  await vi.waitFor(() => expect(t.changed).toHaveBeenCalledWith({ node: t.node, reason: 'files' }), { timeout: 3000 })
})
