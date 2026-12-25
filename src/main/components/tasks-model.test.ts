import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMPONENT_DISPATCH_BYTES, COMPONENT_EXPOSE_VALUE_BYTES, ComponentManifest } from '../../../packages/protocol/components'

// The Tarefas factory component's pure rules (components/tasks/model.js, a classic script setting globalThis.TasksModel).
type Task = { id: string, text: string, state: string, note: string, by: string, createdAt: number, stateAt: number, updatedAt: number }
type Request = { op: string, id?: string, text?: string, note?: string }
type Packed = { head: { v: number, tasks: Task[], parts: string[] }, parts: { key: string, value: Task[] }[] }
type Model = {
  bytes(value: unknown): number
  parseTasks(raw: unknown): Task[]
  pack(tasks: Task[], stamp: string): Packed
  partKeys(raw: unknown): string[]
  merge(base: Task[], stored: Task[], mine: Task[]): Task[]
  move(tasks: Task[], id: string, step: number, filter: string): Task[]
  newId(tasks: Task[]): string
  parseRequest(payload: unknown): { request?: Request, code?: string }
  apply(tasks: Task[], request: Request, by: string, now: number, freshId: string): { tasks?: Task[], id: string | null, code?: string }
  statusValue(tasks: Task[], storage: string): Record<string, unknown>
  tasksValue(tasks: Task[]): { total: number, truncated: boolean, tasks: { id: string, state: string, note?: string, by?: string }[] }
  nextValue(tasks: Task[]): { id: string } | null
  requestsValue(items: unknown[]): { items: unknown[] }
  dispatchText(task: Task): string
  dispatchOutcome(receipt: unknown, label: string): { held: boolean, final: boolean, text: string }
  summary(tasks: Task[], readers: number | null): string
  changedBy(task: Task, now: number): string
}
let M: Model
const folder = join(__dirname, '..', '..', '..', 'components', 'tasks')
beforeAll(() => {
  // eslint-disable-next-line no-new-func
  new Function(readFileSync(join(folder, 'model.js'), 'utf8'))()
  M = (globalThis as unknown as { TasksModel: Model }).TasksModel
})
const task = (id: string, more: Partial<Task> = {}): Task => ({ id, text: 'Tarefa ' + id, state: 'todo', note: '', by: '', createdAt: 1, stateAt: 1, updatedAt: 1, ...more })
const ids = (tasks: { id: string }[]) => tasks.map(each => each.id).join('')

describe('Tarefas: manifest', () => {
  it('is valid and declares what the card exposes and accepts', () => {
    const manifest = ComponentManifest.parse(JSON.parse(readFileSync(join(folder, 'component.json'), 'utf8')))
    expect(manifest.exposes?.map(each => each.key)).toEqual(['status', 'tasks', 'next', 'requests'])
    for (const op of ['add', 'start', 'done', 'reopen', 'note']) expect(manifest.messages?.description).toContain(`{"op":"${op}"`)
  })
  it('uses only theme variables, with no fallback', () => {
    const css = readFileSync(join(folder, 'style.css'), 'utf8')
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b(?=[^{}]*[;}])/i)
    expect(css).not.toMatch(/var\([^)]*,/)
  })
})

describe('Tarefas: stored list', () => {
  it('migrates the old shape with the same ids every time', () => {
    const old = [{ text: 'a', done: false }, { text: 'b', done: true }, { text: 3 }, null]
    const tasks = M.parseTasks(old)
    expect(tasks.map(each => [each.id, each.text, each.state])).toEqual([['m1', 'a', 'todo'], ['m2', 'b', 'done']])
    expect(M.parseTasks(old)).toEqual(tasks)
    expect(M.parseTasks(M.pack(tasks, 'x').head)).toEqual(tasks)
  })
  it('drops what is not a task and repairs the rest', () => {
    expect(M.parseTasks(null)).toEqual([])
    expect(M.parseTasks({ tasks: 'x' })).toEqual([])
    const [first, ...rest] = M.parseTasks({ v: 2, tasks: [{ id: 'a', text: 'x'.repeat(300), state: 'zzz', note: 5, stateAt: 'x' }, { id: 'a', text: 'repeated' }, { id: '../', text: 'bad id' }] })
    expect(first).toMatchObject({ id: 'a', state: 'todo', note: '', stateAt: 0 })
    expect(first.text).toHaveLength(200)
    expect(rest).toEqual([])
  })
  it('splits a long list in parts under the storage limit and reads it back whole', () => {
    const tasks = Array.from({ length: 200 }, (_, i) => task('t' + i, { text: 'ç'.repeat(200), note: '漢'.repeat(500) }))
    const { head, parts } = M.pack(tasks, 'abc')
    expect(parts.length).toBeGreaterThan(1)
    for (const value of [head, ...parts.map(each => each.value)]) expect(M.bytes(value)).toBeLessThanOrEqual(65536)
    expect(M.partKeys(head)).toEqual(parts.map(each => each.key))
    expect(M.parseTasks({ tasks: [...head.tasks, ...parts.flatMap(each => each.value)] })).toEqual(tasks)
    expect(M.pack([task('a')], 'abc').parts).toEqual([])
  })
  it('merges with another card: nothing lost, nothing removed comes back, the newest change wins', () => {
    const base = [task('a'), task('b'), task('c')]
    const stored = [task('a', { note: 'deles', updatedAt: 5 }), task('c'), task('d')]
    const mine = [task('a', { note: 'meu', updatedAt: 3 }), task('b'), task('e')]
    const merged = M.merge(base, stored, mine)
    expect(ids(merged)).toBe('ade')
    expect(merged[0].note).toBe('deles')
    expect(ids(M.merge(base, base, [base[2], base[0], base[1]]))).toBe('cab')
    expect(ids(M.merge(base, [base[1], base[0], base[2]], base))).toBe('bac')
    // Permission granted late: what was stored and what was typed meanwhile are both kept.
    expect(ids(M.merge([], [task('a')], [task('z')]))).toBe('az')
  })
})

describe('Tarefas: operations', () => {
  it('moves past what the filter hides and stops at the ends', () => {
    const tasks = [task('a'), task('b', { state: 'done' }), task('c')]
    expect(ids(M.move(tasks, 'a', 1, 'all'))).toBe('bac')
    expect(ids(M.move(tasks, 'a', 1, 'open'))).toBe('bca')
    expect(ids(M.move(tasks, 'c', -1, 'open'))).toBe('cab')
    expect(M.move(tasks, 'a', -1, 'all')).toBe(tasks)
    expect(M.move(tasks, 'x', 1, 'all')).toBe(tasks)
  })
  it('accepts only the exact shapes', () => {
    expect(M.parseRequest({ op: 'add', text: ' olá\n\u202emundo ' })).toEqual({ request: { op: 'add', text: 'olá mundo' } })
    expect(M.parseRequest({ op: 'done', id: 'a1', note: 'ok\nfim' })).toEqual({ request: { op: 'done', id: 'a1', note: 'ok\nfim' } })
    expect(M.parseRequest({ op: 'note', id: 'a1', note: '' })).toEqual({ request: { op: 'note', id: 'a1', note: '' } })
    for (const bad of [null, 'start', [], {}, { op: 'remove', id: 'a' }, { op: 'constructor' }, { op: 'start' }, { op: 'start', id: 3 }, { op: 'start', id: 'A!' }, { op: 'start', id: 'a', extra: 1 },
      { op: 'start', id: 'a', note: 'x' }, { op: 'add', text: '  ' }, { op: 'add', text: 1 }, { op: 'note', id: 'a' }, { op: 'done', id: 'a', note: null }]) {
      expect(M.parseRequest(bad), JSON.stringify(bad)).toEqual({ code: 'tasks_invalid_request' })
    }
    expect(M.parseRequest({ op: 'add', text: 'x'.repeat(201) })).toEqual({ code: 'tasks_text_too_long' })
    expect(M.parseRequest({ op: 'note', id: 'a', note: 'x'.repeat(501) })).toEqual({ code: 'tasks_note_too_long' })
  })
  it('takes a task from start to done and back, signing the changes', () => {
    const list = [task('a')]
    const started = M.apply(list, { op: 'start', id: 'a' }, 'Claude', 10, 'x').tasks!
    expect(started[0]).toMatchObject({ state: 'doing', by: 'Claude', stateAt: 10 })
    expect(list[0].state).toBe('todo')
    expect(M.apply(started, { op: 'start', id: 'a' }, 'Claude', 11, 'x').tasks).toBe(started)
    expect(M.apply(started, { op: 'start', id: 'a' }, 'Codex', 11, 'x')).toEqual({ code: 'tasks_already_started', id: 'a' })
    const done = M.apply(started, { op: 'done', id: 'a', note: 'feito' }, 'Claude', 12, 'x').tasks!
    expect(done[0]).toMatchObject({ state: 'done', note: 'feito', by: 'Claude' })
    expect(M.apply(done, { op: 'done', id: 'a' }, 'Claude', 13, 'x').code).toBe('tasks_already_done')
    expect(M.apply(done, { op: 'start', id: 'a' }, 'Claude', 13, 'x').code).toBe('tasks_already_done')
    expect(M.apply(done, { op: 'note', id: 'a', note: 'outra' }, 'Codex', 13, 'x').tasks![0]).toMatchObject({ note: 'outra', by: 'Claude' })
    expect(M.apply(done, { op: 'reopen', id: 'a' }, 'Codex', 14, 'x').tasks![0]).toMatchObject({ state: 'todo', note: 'feito', by: 'Codex' })
    expect(M.apply(done, { op: 'note', id: 'zz', note: '' }, 'Codex', 14, 'x').code).toBe('tasks_not_found')
  })
  it('adds up to the cap and answers the new id', () => {
    const full = Array.from({ length: 200 }, (_, i) => task('t' + i))
    expect(M.apply(full, { op: 'add', text: 'x' }, 'Claude', 1, 'new')).toEqual({ code: 'tasks_full', id: null })
    const added = M.apply(full.slice(1), { op: 'add', text: 'x' }, 'Claude', 1, 'new')
    expect(added.id).toBe('new')
    expect(added.tasks).toHaveLength(200)
    expect(M.newId(full)).toMatch(/^[a-z0-9]{8}$/)
  })
})

describe('Tarefas: what agents read and receive', () => {
  it('exposes counts, the list and the next task', () => {
    const tasks = [task('a', { state: 'doing', by: 'Claude' }), task('b', { note: 'n' }), task('c', { state: 'done' })]
    expect(M.statusValue(tasks, 'ok')).toMatchObject({ counts: { todo: 1, doing: 1, done: 1, total: 3 }, storageGranted: true })
    expect(M.statusValue([], 'denied')).toMatchObject({ storageGranted: false })
    expect(M.nextValue(tasks)).toMatchObject({ id: 'b', note: 'n' })
    expect(M.nextValue([])).toBeNull()
    expect(M.tasksValue(tasks)).toMatchObject({ total: 3, truncated: false, tasks: [{ id: 'a', by: 'Claude' }, { id: 'b' }, { id: 'c' }] })
  })
  it('cuts a list that does not fit, done tasks first, and says so', () => {
    const big = Array.from({ length: 200 }, (_, i) => task('t' + i, { text: '漢'.repeat(200), state: i < 170 ? 'done' : 'todo' }))
    const value = M.tasksValue(big)
    expect(M.bytes(value)).toBeLessThanOrEqual(COMPONENT_EXPOSE_VALUE_BYTES)
    expect(value.truncated).toBe(true)
    expect(value.tasks.filter(each => each.state === 'todo')).toHaveLength(30)
    expect(value.tasks[0].state).toBe('done')
    expect(M.bytes(M.requestsValue(Array.from({ length: 40 }, () => ({ agent: '漢'.repeat(80) }))))).toBeLessThanOrEqual(8192)
  })
  it('writes a request the host accepts: one line, no format character, up to 1 KiB', () => {
    for (const text of ['Arrumar o README', '漢'.repeat(200), '👩‍💻'.repeat(40), 'a\u2028b\u200bc']) {
      const sent = M.dispatchText(task('a1', { text }))
      expect(Buffer.byteLength(sent)).toBeLessThanOrEqual(COMPONENT_DISPATCH_BYTES)
      expect(sent).not.toMatch(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u)
      expect(sent).toContain('{"op":"done","id":"a1"')
    }
    expect(M.dispatchText(task('a', { text: 'Arrumar o README' }))).toContain('"Arrumar o README"')
  })
  it('holds the storage only while the approval waits', () => {
    const at = (state: string) => M.dispatchOutcome({ state }, 'Codex')
    expect(at('pending')).toMatchObject({ held: true, final: false })
    expect(at('sending')).toMatchObject({ held: false, final: false })
    for (const state of ['confirmed', 'denied', 'expired', 'failed_unsent', 'uncertain']) expect(at(state)).toMatchObject({ held: false, final: true })
  })
  it('says the list and the last change in words', () => {
    const now = new Date(2026, 11, 25, 15, 0).getTime()
    expect(M.summary([], 0)).toBe('Nenhuma tarefa.')
    expect(M.summary([task('a'), task('b', { state: 'done' })], 1)).toBe('1 pendente · 1 feita · 1 agente ligado')
    expect(M.changedBy(task('a'), now)).toBe('')
    expect(M.changedBy(task('a', { state: 'done', by: 'você', stateAt: new Date(2026, 11, 25, 9, 5).getTime() }), now)).toBe('Feita por você · 09:05')
    expect(M.changedBy(task('a', { state: 'doing', by: 'Claude', stateAt: new Date(2026, 11, 24, 9, 5).getTime() }), now)).toBe('Iniciada por Claude · 24/12 09:05')
  })
})
