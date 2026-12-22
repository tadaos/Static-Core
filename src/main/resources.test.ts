import { expect, it, vi } from 'vitest'
import { ResourceMeter, parseProcesses, processTree, processUsage, summarize, type ProcessRow, type ProcessTable } from './resources'
import { agentPids, emptyMirror } from './engine-client'

const row = (pid: number, parent: number, cpu = 0, bytes = 10, created = pid): ProcessRow => ({ pid, parent, created, cpu, bytes })
const table = (at: number, ...rows: ProcessRow[]): ProcessTable => ({ at, rows: new Map(rows.map(each => [each.pid, each])) })

it('parses the process list and skips lines that are not a process', () => {
  expect([...parseProcesses('4,0,1,20,300\r\nerro\r\n\r\n8,4,2,5,6\r\n').values()]).toEqual([row(4, 0, 20, 300, 1), row(8, 4, 5, 6, 2)])
})
it('walks a tree, and not into a process older than the reused pid of its parent', () => {
  const { rows } = table(0, row(10, 1), row(11, 10), row(12, 11), row(13, 10, 0, 10, 5), row(20, 1))
  expect([...processTree(rows, [10])].sort()).toEqual([10, 11, 12])
  expect(processTree(rows, [99]).size).toBe(0)
})
it('CPU is the time between two samples over the whole machine', () => {
  // 1 s apart, 4 cores: 1 s of CPU is 25%; the process born in between counts whole, a reused pid from zero.
  const before = table(0, row(1, 0, 5e6), row(2, 0, 9e9, 10, 1)), now = table(1000, row(1, 0, 1e7), row(2, 0, 3e6), row(3, 0, 2e6))
  expect(processUsage([1, 2, 3, 4], now, before, 4)).toEqual({ cpu: 25, bytes: 30 })
  expect(processUsage([1], now, null, 4)).toEqual({ cpu: null, bytes: 10 })
})
it('sums each process once by card, workspace and app', () => {
  // 1 main, 2 window, 3 GPU, 4-5 a shell's tree, 6 a page shared by two Portals, 7 another app's.
  const now = table(0, row(1, 0), row(2, 1), row(3, 1), row(4, 1), row(5, 4), row(6, 1), row(7, 0))
  const card = (id: string, roots: number[], pids: number[]) => ({ id, title: id, type: 'x', roots, pids })
  const sample = summarize({ now, before: null, cores: 1, main: 1, renderer: 2, workspaces: [
    { id: 'a', name: 'A', cards: [card('shell', [4], []), card('p1', [], [6]), card('p2', [], [6])] },
    { id: 'b', name: 'B', cards: [{ ...card('agent', [], []), conversations: [{ id: 'c', pids: [4] }] }, card('inWindow', [], [2])] }
  ] })
  expect([sample.total, sample.main, sample.renderer, sample.other].map(usage => usage.bytes)).toEqual([60, 10, 10, 10])
  const [a, b] = sample.workspaces
  expect(a.usage.bytes).toBe(30)
  expect(a.cards.map(each => [each.pids, each.usage?.bytes, each.shared])).toEqual([[[4, 5], 20, false], [[6], 10, true], [[6], 10, true]])
  expect(b.cards.map(each => each.usage)).toEqual([null, null])
  // A conversation's own, with the whole tree of its processes.
  expect(b.cards[0].conversations).toEqual([{ id: 'c', pids: [4], usage: { cpu: null, bytes: 20 } }])
})
it('shares one reading between callers and drops a previous sample that is too old', async () => {
  const times = [0, 5000, 60_000], read = vi.fn(async () => table(times.shift()!, row(1, 0)))
  const meter = new ResourceMeter(read, 1)
  const [first, same] = await Promise.all([meter.sample(), meter.sample()])
  expect(same).toBe(first)
  expect(read).toHaveBeenCalledTimes(1)
  expect(first.before).toBeNull()
  expect((await meter.sample()).before?.at).toBe(0)
  expect((await meter.sample()).before).toBeNull()
})
it("an agent card's processes are its agent's and those of the agents below it, with an open session", () => {
  const mirror = emptyMirror(), add = (name: string, more: object) => mirror.agents.set(name, { name, adapter: 'claude', busy: false, ...more })
  add('a', { pid: 1 }); add('a--sub-1', { pid: 2 }); add('kid', { parent: 'a--sub-1', pid: 3 }); add('closed', { parent: 'a' }); add('gone', { parent: 'a', pid: 4, removed: true }); add('b', { pid: 5 })
  expect(agentPids(mirror, 'a')).toEqual([1, 2, 3])
  expect(agentPids(mirror, 'closed')).toEqual([])
})
