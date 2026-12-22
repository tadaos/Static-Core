import { expect, it, vi } from 'vitest'
import { UnloadedCards } from './unloaded-cards'

const agent = { id: 'agent', workspaceId: 'w' }
function setup(ready = true) {
  const reload = vi.fn()
  const cards = new UnloadedCards({ kind: (_, id) => id.split('-')[0], connected: (_, id) => !id.endsWith('other'), reload, ready: () => ready }, 60)
  cards.set(['portal-1', 'portal-other', 'component-1'])
  return { cards, reload }
}
it('a list loads the connected cards of its kind again and waits for them', async () => {
  const { cards, reload } = setup()
  await cards.wake(agent, 'portal.list', {})
  expect(reload).toHaveBeenCalledExactlyOnceWith(['portal-1'])
  await cards.wake(agent, 'component.list', {})
  expect(reload).toHaveBeenLastCalledWith(['component-1'])
})
it('says so when the page takes too long', async () => {
  await expect(setup(false).cards.wake(agent, 'portal.list', {})).rejects.toThrow(/^card_unloaded: .*try again/)
})
it('a request to an unloaded card loads it and refuses with what to do; an unconnected one reveals nothing', async () => {
  const { cards, reload } = setup()
  await expect(cards.wake(agent, 'portal.command', { portalId: 'portal-1' })).rejects.toThrow(/^card_unloaded/)
  await expect(cards.wake(agent, 'component.read', { nodeId: 'component-1' })).rejects.toThrow(/^card_unloaded/)
  expect(reload.mock.calls).toEqual([[['portal-1']], [['component-1']]])
  await cards.wake(agent, 'portal.command', { portalId: 'portal-other' })
  await cards.wake(agent, 'list', {})
  expect(reload).toHaveBeenCalledTimes(2)
})
