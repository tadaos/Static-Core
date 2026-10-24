import { afterEach, describe, expect, it } from 'vitest'
import { Store } from './store'
import { Requests, renderEnvelope, digest } from './requests'
const stores: Store[] = []
function open() { const store = new Store(':memory:'); stores.push(store); const requests = new Requests(store.db); requests.grant('A', 'B', 'ask'); return requests }
afterEach(() => stores.splice(0).forEach(store => store.close()))
describe('request contract', () => {
  it('bounds screen replies in UTF-8, preserves confirmation and rejects conflicting late replies', () => {
    const requests=open(),row=requests.send('A','B','body\nsecond line')
    requests.attempted(row.id)
    expect(requests.submit('B','claude',renderEnvelope(row),'turn')).toBe(true)
    const confirmation=requests.get(row.id).confirmation
    const replied=requests.screenReply(row.id,'🙂'.repeat(40000))
    expect(replied.confirmation).toBe(confirmation)
    expect(replied.result).toContain('[stcore: viewport truncated]')
    expect(replied.result).not.toContain('\ufffd')
    expect(Buffer.byteLength(replied.result!)).toBeLessThanOrEqual(131072)
    expect(requests.reply('B',row.id,'full')).toMatchObject({late_result:'full'})
    expect(requests.reply('B',row.id,'full')).toMatchObject({late_result:'full'})
    expect(()=>requests.reply('B',row.id,'different')).toThrow('tardia conflitante')
  })
  it('expires confirmed only at fifteen minutes and preserves original proof', () => {
    const requests=open(),row=requests.send('A','B','body')
    requests.attempted(row.id); requests.submit('B','codex',renderEnvelope(row),'turn')
    const confirmation=requests.get(row.id).confirmation!,at=JSON.parse(confirmation).at
    expect(requests.expire(row.id)).toMatchObject({outcome:'pending',delivery_phase:'confirmed',reason:'client_deadline',confirmation})
    requests.expireScreenReplies(at+899999)
    expect(requests.get(row.id).outcome).toBe('pending')
    requests.expireScreenReplies(at+900000)
    expect(requests.get(row.id)).toMatchObject({outcome:'unknown',reason:'screen_reply_timeout',confirmation,delivery_phase:'confirmed'})
    expect(requests.screenReply(row.id,'late screen').result).toBeNull()
  })
  it('never downgrades an exact persisted confirmation on later uncertainty', () => {
    const requests = open()
    const row = requests.send('A', 'B', 'body')
    requests.attempted(row.id)
    expect(requests.submit('B', 'codex', renderEnvelope(row), 'turn')).toBe(true)
    const confirmed = requests.get(row.id)
    requests.uncertain(row.id, 'permission_revoked')
    expect(requests.get(row.id)).toEqual(confirmed)
    expect(confirmed).toMatchObject({ delivery_phase: 'confirmed', outcome: 'pending' })
  })
  it('renders only the header and body, with exact submit confirmation and unchanged body hash', () => {
    const requests=open(), body='ação\n17*23', row=requests.send('A','B',body), text=renderEnvelope(row,'Revisor "A"\nx')
    expect(text).toBe(`[stcore] pedido ${row.id} de "Revisor  A  x": ação\n17*23`)
    expect(requests.submit('B','codex',text+'\nResponda executando: stcore reply','old-envelope')).toBe(false)
    expect(renderEnvelope(row)).toContain(`de "A": `)
    expect(renderEnvelope({...row,body:'oi'})).toBe(`[stcore] pedido ${row.id} de "A": oi`)
    expect(text).not.toContain('<requestId>')
    // The title is read back from the prompt: a rename after the delivery still confirms it.
    expect(requests.submit('B','codex',text,'turn-shell')).toBe(true)
    expect(requests.get(row.id)).toMatchObject({body_hash:digest(body),delivery_state:'submitted',outcome:'pending'})
  })
  it('a client deadline while queued keeps the request deliverable and records a late reply',()=>{
    const requests=open(),row=requests.send('A','B','queued')
    expect(requests.expire(row.id)).toMatchObject({delivery_state:'queued',outcome:'pending',reason:'client_deadline'})
    expect(requests.pendingTarget('B').map(r=>r.id)).toContain(row.id)
    requests.attempted(row.id)
    expect(requests.reply('B',row.id,'eventually')).toMatchObject({outcome:'replied',reason:'late_reply'})
  })
  it('keeps timeout uncertain and accepts a late reply without resending', () => {
    const requests = open(), row = requests.send('A', 'B', 'ação')
    requests.attempted(row.id); requests.expire(row.id)
    expect(requests.get(row.id).outcome).toBe('unknown')
    expect(requests.send('A', 'B', 'ação', row.id).delivery_state).toBe('injected_unconfirmed')
    expect(requests.reply('B', row.id, 'resposta')).toMatchObject({ outcome: 'replied', reason: 'late_reply' })
  })
  it('distinguishes a target dying before delivery and after injection', () => {
    const requests = open(), queued = requests.send('A', 'B', 'one'), attempted = requests.send('A', 'B', 'two')
    requests.attempted(attempted.id); requests.targetExited('B')
    expect(requests.get(queued.id)).toMatchObject({ outcome: 'failed', reason: 'target_exited' })
    expect(requests.get(attempted.id)).toMatchObject({ outcome: 'unknown', reason: 'target_exited' })
  })
  it('accepts only the exact envelope and correlated turn, never Stop as success', () => {
    const requests = open(), row = requests.send('A', 'B', 'question'), text = renderEnvelope(row)
    expect(requests.submit('B', 'codex', 'citing ' + text, 'turn1')).toBe(false)
    expect(requests.submit('B', 'codex', text.replace('question', 'changed'), 'turn1')).toBe(false)
    expect(requests.submit('B', 'claude', `<pasted_content id="p1">\n${text}\n</pasted_content id="p1">`, 'prompt:1')).toBe(true)
    requests.stop('B', 'prompt:other', 'wrong'); expect(requests.get(row.id).candidate).toBe(null)
    requests.stop('B', 'prompt:1', 'candidate'); expect(requests.get(row.id)).toMatchObject({ outcome: 'pending', candidate: 'candidate' })
  })
  it('does not regress early replies and rejects conflicting replies or IDs', () => {
    const requests = open(), row = requests.send('A', 'B', 'body')
    requests.reply('B', row.id, 'OK'); requests.submit('B', 'codex', renderEnvelope(row), 'turn')
    expect(requests.get(row.id)).toMatchObject({ outcome: 'replied', delivery_state: 'submitted' })
    expect(() => requests.reply('B', row.id, 'different')).toThrow('conflitante')
    expect(() => requests.send('A', 'B', 'different', row.id)).toThrow('Conflito')
    expect(() => requests.reply('A', row.id, 'OK')).toThrow('Somente')
  })
  it('records late replies after cancellation without claiming success', () => {
    const requests = open(), row = requests.send('A', 'B', 'body')
    requests.cancel('A', row.id); requests.reply('B', row.id, 'late')
    expect(requests.get(row.id)).toMatchObject({ outcome: 'cancelled', result: null, late_result: 'late' })
  })
})
