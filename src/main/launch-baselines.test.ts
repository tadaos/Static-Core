import { describe, expect, it } from 'vitest'
import { launchBaselines } from './launch-baselines'
import type { PreparedInvocation } from './invocations'
import type { Inspection } from './terminals'

const screen = (patch: Partial<Inspection>) => ({ generation: 1, exited: false, promptRevision: 3, promptSeq: 120, ...patch }) as Inspection
const context = (shellGeneration = 1) => ({ shell: { id: 'shell', generation: shellGeneration }, invocation: { id: 'agent' }, input: {} }) as unknown as Parameters<ReturnType<ReturnType<typeof launchBaselines>['preparer']>>[0]

describe('launch baselines (§6.2)', () => {
  it('takes the shell prompt after the preparer, keeps it by agent until forgotten', async () => {
    const order: string[] = []
    const baselines = launchBaselines({ inspect: async id => { order.push(`inspect ${id}`); return screen({}) } })
    const prepared = { launch: {}, release: () => order.push('release') } as unknown as PreparedInvocation
    expect(await baselines.preparer(async () => { order.push('prepare'); return prepared })(context())).toBe(prepared)
    expect(order).toEqual(['prepare', 'inspect shell'])
    expect(baselines.get('agent')).toEqual({ promptRevision: 3, promptSeq: 120 })
    baselines.forget('agent')
    expect(baselines.get('agent')).toBeUndefined()
  })
  it('releases the preparation and keeps no baseline when the shell ended or changed generation', async () => {
    for (const patch of [{ exited: true }, { generation: 2 }]) {
      let released = 0
      const baselines = launchBaselines({ inspect: async () => screen(patch) })
      const prepare = async () => ({ launch: {}, release: () => { released++ } }) as unknown as PreparedInvocation
      await expect(baselines.preparer(prepare)(context())).rejects.toThrow('shell_ending')
      expect([released, baselines.get('agent')]).toEqual([1, undefined])
    }
  })
  it('a legacy direct card starts with no shell prompt, before its PTY exists', () => {
    const baselines = launchBaselines({ inspect: async () => { throw new Error('no PTY yet') } })
    baselines.direct('direct')
    expect(baselines.get('direct')).toEqual({ promptRevision: 0, promptSeq: 0 })
  })
})
