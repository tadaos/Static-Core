import { expect, it } from 'vitest'
import { beforeClose, saveBeforeClose } from './before-close'

it('waits for every registered save, also past one that fails, and forgets the ones taken out', async () => {
  const done: string[] = []
  beforeClose(async () => { throw new Error('conflito') })
  beforeClose(async () => { await new Promise(resolve => setTimeout(resolve, 5)); done.push('nota') })
  beforeClose(async () => { done.push('fora') })()
  await saveBeforeClose()
  expect(done).toEqual(['nota'])
})
