import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {} }))
import { endEngine } from './engine'

const run = async (script: string) => {
  const child = spawn(process.execPath, ['-e', `${script}; console.log('up')`], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  await once(child.stdout, 'data')
  return child
}
it('waits for the engine to end by itself once its stdin closes', async () => {
  const child = await run("process.stdin.resume().on('end', () => setTimeout(() => process.exit(7), 100))")
  await endEngine(child, 10_000)
  expect(child.exitCode).toBe(7)
  await endEngine(child)
}, 20_000)
it('ends one that hangs after the grace', async () => {
  const child = await run('setInterval(() => {}, 1000)'), exited = once(child, 'exit')
  await endEngine(child, 200)
  await exited
  expect(child.exitCode === null && child.signalCode === null).toBe(false)
}, 20_000)
