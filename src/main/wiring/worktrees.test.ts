import { expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { Conversations } from '../conversations'
import { applyEngineEvent, emptyMirror, type EngineLink } from '../engine-client'
import { SessionRegistry } from '../session-registry'
import { Store } from '../store'
import { removeTemp } from '../test-temp'
import type { Core } from './core'
import { wireWorktrees } from './worktrees'

it('keeps the folder of a conversation without a card while it has something to do, and says which one', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'stcore-worktree-use-'))), root = join(home, 'repo'), made = join(home, 'repo.worktrees', 'n')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=F', '-c', 'user.email=f@example.invalid', ...args], { cwd, windowsHide: true })
  const store = new Store(':memory:')
  try {
    git(home, 'init', '--initial-branch=main', '--template=', root)
    git(root, 'commit', '--allow-empty', '-m', 'one')
    git(root, 'worktree', 'add', '-b', 'n', made)
    const W = store.create('w', root).id
    store.saveLayout(W, { nodes: [{ id: randomUUID(), type: 'agent', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 'Ana', engineAgent: 'ana', cwd: made } }], edges: [] })
    const conversations = new Conversations(store)
    conversations.rename(conversations.list()[0].id, 'Loja')
    store.saveLayout(W, { nodes: [], edges: [] })
    const mirror = emptyMirror(), handlers = new Map<string, (...args: unknown[]) => unknown>()
    let up = false, seq = 0
    const engine = { mirror, connect: async () => up } as unknown as EngineLink
    wireWorktrees({ store, conversations, registry: new SessionRegistry('p'), shellCwds: new Map(), id: z.string().uuid(), handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) } as unknown as Core, engine)
    const remove = async () => handlers.get('worktree:remove')!(W, made)
    const happens = (type: string, record: object) => applyEngineEvent(mirror, { seq: ++seq, ts: 1, type, record } as never)
    await expect(remove()).rejects.toThrow(/motor de agentes não respondeu.*“Loja” \(projeto w\).*Histórico/)
    up = true
    const ana = { name: 'ana', adapter: 'claude', busy: false }, message = { id: 1, to: 'ana', status: 'queued', held: true }, schedule = { id: 1, agent: 'ana', enabled: true }
    for (const [type, begun, over] of [['agent', { ...ana, busy: true }, ana], ['message', message, { ...message, status: 'cancelled' }], ['schedule', schedule, { ...schedule, enabled: false }], ['agent', { ...ana, name: 'ana--sub-1', busy: true }, { ...ana, name: 'ana--sub-1' }]] as const) {
      happens(type, begun)
      await expect(remove()).rejects.toThrow('conversa sem card “Loja” (w)')
      happens(type, over)
    }
    expect(existsSync(made)).toBe(true)
    // With nothing left to do it does not hold the folder.
    await expect(remove()).resolves.toEqual({ leftover: false })
    expect(existsSync(made)).toBe(false)
  } finally { store.close(); removeTemp(home) }
}, 60_000)

it('is not held by a conversation of another folder when the engine does not answer', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'stcore-worktree-other-'))), root = join(home, 'repo'), made = join(home, 'repo.worktrees', 'n')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=F', '-c', 'user.email=f@example.invalid', ...args], { cwd, windowsHide: true })
  const store = new Store(':memory:')
  try {
    git(home, 'init', '--initial-branch=main', '--template=', root)
    git(root, 'commit', '--allow-empty', '-m', 'one')
    git(root, 'worktree', 'add', '-b', 'n', made)
    const W = store.create('w', root).id, X = store.create('x', home).id, handlers = new Map<string, (...args: unknown[]) => unknown>()
    // Another repository's, and a sibling whose name only begins the same.
    const agent = (name: string, cwd: string) => ({ id: randomUUID(), type: 'agent', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: name, engineAgent: name, cwd } })
    store.saveLayout(X, { nodes: [agent('ana', join(home, 'outro.worktrees', 'n')), agent('bia', `${made}-2`)], edges: [] })
    const conversations = new Conversations(store)
    store.saveLayout(X, { nodes: [], edges: [] })
    expect(conversations.list().map(each => each.nodeId)).toEqual([null, null])
    let asked = 0
    const engine = { mirror: emptyMirror(), connect: async () => { asked++; return false } } as unknown as EngineLink
    wireWorktrees({ store, conversations, registry: new SessionRegistry('p'), shellCwds: new Map(), id: z.string().uuid(), handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) } as unknown as Core, engine)
    await expect(handlers.get('worktree:remove')!(W, made)).resolves.toEqual({ leftover: false })
    expect(asked).toBe(0)
  } finally { store.close(); removeTemp(home) }
}, 60_000)
