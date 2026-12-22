import { expect, it } from 'vitest'
import { unloadBlock } from './unload'

it('work in progress keeps a card loaded, whoever asks', () => {
  for (const work of [{ downloading: true }, { driven: true }, { acting: true }, { calling: true }]) for (const idle of [true, false]) expect(unloadBlock(work, idle)).toEqual(expect.any(String))
})
it('a connection to an agent, typing or a sound only stops the automatic unload', () => {
  for (const work of [{ linked: true }, { typed: true }, { audible: true }]) {
    expect(unloadBlock(work, true)).toEqual(expect.any(String))
    expect(unloadBlock(work, false)).toBeNull()
  }
  expect(unloadBlock({}, true)).toBeNull()
})
