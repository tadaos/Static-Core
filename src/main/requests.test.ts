import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
import { Requests } from './requests'

const stores: Store[] = []
function open() { const store = new Store(':memory:'); stores.push(store); return { db: store.db, requests: new Requests(store.db) } }
afterEach(() => stores.splice(0).forEach(store => store.close()))
describe('requests to agent cards', () => {
  it('keeps one request per id, bounded in UTF-8 bytes, only between connected cards', () => {
    const { requests } = open()
    expect(requests.send('A', 'B', 'é'.repeat(16384)).body).toHaveLength(16384)
    expect(() => requests.send('A', 'B', 'é'.repeat(16385))).toThrow('32 KB')
    const row = requests.send('A', 'B', 'body', 'request-1')
    expect(requests.send('A', 'B', 'body', 'request-1')).toEqual(row)
    expect(() => requests.send('A', 'B', 'other', 'request-1')).toThrow('Conflito')
    expect(() => requests.send('A', 'C', 'body', 'request-1')).toThrow('Conflito')
    requests.connections = () => false
    expect(() => requests.send('A', 'B', 'x')).toThrow('não conectados')
  })
  it('follows an engine task to its answer, whole characters within 128 KiB', () => {
    const { requests } = open(), row = requests.send('A', 'B', 'question')
    requests.linkActivity = vi.fn()
    expect(requests.engineStarted(row.id, 'engine-task:1')).toMatchObject({ outcome: 'pending', delivery_phase: 'confirmed', turn: 'engine-task:1' })
    // Handed over: neither a failure to send nor an uncertainty can follow.
    expect(requests.uncertain(row.id, 'x').outcome).toBe('pending')
    expect(requests.failDelivery(row.id, 'x').outcome).toBe('pending')
    const replied = requests.engineReply(row.id, '🙂'.repeat(40000))
    expect(replied).toMatchObject({ outcome: 'replied', reason: null })
    expect(replied.result).toContain('[stcore: answer truncated]')
    expect(replied.result).not.toContain('\ufffd')
    expect(Buffer.byteLength(replied.result!)).toBeLessThanOrEqual(131072)
    expect(requests.engineReply(row.id, 'again').result).toBe(replied.result)
    expect(requests.linkActivity).toHaveBeenCalledExactlyOnceWith('B', 'A')
  })
  it('says a request never sent, one that may have been, and one that failed apart', () => {
    const { requests } = open()
    const [never, maybe, failed] = ['one', 'two', 'three'].map(body => requests.send('A', 'B', body))
    expect(requests.failDelivery(never.id, 'engine_refused')).toMatchObject({ outcome: 'failed', delivery_phase: 'failed', reason: 'engine_refused' })
    expect(requests.uncertain(maybe.id, 'engine_unconfirmed')).toMatchObject({ outcome: 'unknown', delivery_phase: 'unknown', reason: 'engine_unconfirmed' })
    // Its answer may still come.
    expect(requests.engineReply(maybe.id, 'late')).toMatchObject({ outcome: 'replied', reason: 'late_reply', result: 'late' })
    requests.engineStarted(failed.id, 'engine-task:2')
    expect(requests.engineFailed(failed.id, 'engine_task_failed', 'why')).toMatchObject({ outcome: 'failed', reason: 'engine_task_failed', result: 'why' })
  })
  it('a request whose command was on its way when the app ended is uncertain at the next boot, one never sent failed', () => {
    const { db, requests } = open()
    const [queued, sent, refused, started] = ['one', 'two', 'three', 'four'].map(body => requests.send('A', 'B', body))
    for (const row of [sent, refused, started]) expect(requests.attempted(row.id)).toMatchObject({ outcome: 'pending', delivery_state: 'queued', delivery_phase: 'attempted' })
    // The engine's answer still settles it, either way.
    expect(requests.failDelivery(refused.id, 'engine_refused')).toMatchObject({ outcome: 'failed', delivery_phase: 'failed' })
    expect(requests.engineStarted(started.id, 'engine-task:1')).toMatchObject({ outcome: 'pending', delivery_phase: 'confirmed' })
    const next = new Requests(db)
    expect(next.get(queued.id)).toMatchObject({ outcome: 'failed', delivery_phase: 'failed' })
    expect(next.get(sent.id)).toMatchObject({ outcome: 'unknown', delivery_phase: 'unknown', reason: 'app_restarted' })
  })
  it('closes at boot what an earlier version left open for agents in terminals, held requests included', () => {
    const { db } = open()
    const add = (id: string, state: string, phase: string) =>
      db.prepare("INSERT INTO agent_requests(id,origin,target,body,body_hash,delivery_state,delivery_phase,outcome,created_at) VALUES(?,'a','b','x','x',?,?,'pending',1)").run(id, state, phase)
    add('queued-one', 'queued', 'queued'); add('held-one', 'queued', 'queued'); add('typing-one', 'queued', 'attempting'); add('sent-one', 'submitted', 'confirmed'); add('v4-one', 'injected_unconfirmed', 'queued')
    const requests = new Requests(db)
    expect(['queued-one', 'held-one', 'typing-one', 'sent-one', 'v4-one'].map(id => { const row = requests.get(id); return [row.outcome, row.delivery_phase, row.reason] })).toEqual([
      ['failed', 'failed', 'target_exited'], ['failed', 'failed', 'target_exited'], ['unknown', 'unknown', 'app_restarted'], ['unknown', 'confirmed', 'app_restarted'], ['unknown', 'unknown', 'app_restarted']])
  })
})
