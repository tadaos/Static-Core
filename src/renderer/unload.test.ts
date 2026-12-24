import { beforeEach, expect, it, vi } from 'vitest'
const api = vi.hoisted(() => ({ cardUnloadBlock: vi.fn(), cardsUnloaded: vi.fn() }))
vi.mock('./api', () => ({ api }))
import { canUnload, unloadCard, unloaded } from './unload'

let typed = ''
beforeEach(() => {
  typed = ''; api.cardUnloadBlock.mockReset().mockResolvedValue(null)
  vi.stubGlobal('CSS', { escape: (text: string) => text })
  vi.stubGlobal('document', { querySelectorAll: () => [{ value: typed }] })
  for (const id of unloaded.all().keys()) unloaded.load(id)
})
it('only cards with a page unload: never a terminal, an agent card or a note', () => {
  expect(['portal', 'component', 'file', 'showcase', 'terminal', 'agent', 'note', undefined].map(canUnload)).toEqual([true, true, true, true, false, false, false, false])
})
it('unloads, tells the listeners and loads again', async () => {
  const listener = vi.fn(), stop = unloaded.subscribe(listener)
  expect(await unloadCard('w', 'a', 'click')).toBeNull()
  expect(unloaded.all().get('a')).toBe('click')
  expect(api.cardsUnloaded).toHaveBeenLastCalledWith(['a'])
  unloaded.load('a'); unloaded.load('a')
  expect(unloaded.all().has('a')).toBe(false)
  expect(api.cardsUnloaded).toHaveBeenLastCalledWith([])
  expect(listener).toHaveBeenCalledTimes(2)
  stop()
})
it('stays loaded with work in main or a text not sent', async () => {
  api.cardUnloadBlock.mockResolvedValue('há um download em andamento')
  expect(await unloadCard('w', 'a', 'return')).toBe('há um download em andamento')
  typed = 'rascunho'; api.cardUnloadBlock.mockResolvedValue(null)
  expect(await unloadCard('w', 'a', 'return')).toMatch(/texto/)
  expect(unloaded.all().size).toBe(0)
})
