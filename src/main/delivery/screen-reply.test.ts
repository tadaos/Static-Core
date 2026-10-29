import { expect, it } from 'vitest'
import { ScreenReplyObserver, replyFrom, replyStart } from './screen-reply'
import { DeliveryHost, deliveryScreen } from './host'
import { context, inspection } from './test-screens'
import { codex164Inspection } from './codex.test-screens'
import { createClaudeAdapter } from './claude'
import { createCodexAdapter } from './codex'

// D59: the reply starts at the request's own echo, the last one, and is bounded.
it('reads a reply from the last echo of the request, or none', () => {
  const envelope = 'Aqui é o Opus. Tarefa 3: liste os arquivos alterados.\nSem editar.'
  const history = ['> Aqui é o Opus. Tarefa 3: liste os arquivos alterados.', '', '● antiga', '❯ Aqui é o Opus. Tarefa 3: liste', '  os arquivos alterados.', '', '● nova', '❯ ']
  expect(replyStart(history, envelope)).toBe(3)
  expect(replyFrom(history, 3)).toBe(history.slice(3).join('\n').trimEnd())
  expect(replyStart(['› [Pasted Content 1800 chars]', '• ok'], envelope)).toBe(0)
  expect(replyStart(['› Aqui', '› outra coisa'], envelope)).toBe(-1)
  const long = replyFrom(['x'.repeat(70000)], 0)
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(65536)
  expect(long).toMatch(/resposta cortada em 64 KB/)
})

const screenOf = (preset: string) => preset === 'claude' ? inspection() : codex164Inspection()
// D61: the reply is the screen settled (quiet 1 s, hash stable 2 s) after at least one change since the Enter.
it.each(['claude','codex'])('%s returns the screen once it settled after one change since the Enter', preset => {
  const observer = new ScreenReplyObserver()
  const entered = screenOf(preset), raw = screenOf(preset)
  raw.lines[0] = preset === 'claude' ? '✻ Cooked for 5s · done 10:46' : 'Worked for 5s'
  raw.lines[1] = 'Answer: sk-local-secret is intentionally retained'
  expect(observer.observe(preset, deliveryScreen(entered, 0, null))).toBeNull()
  expect(observer.observe(preset, deliveryScreen(raw, 100, null))).toBeNull()
  expect(observer.observe(preset, deliveryScreen(raw, 2099, null))).toBeNull()
  expect(observer.observe(preset, deliveryScreen(raw, 2100, null))).toBe(raw.lines.join('\n'))
  // The terminal's own hash and its time of change, when it tracks them; a Stop hook settles an unchanged screen at once.
  const tracked = new ScreenReplyObserver(), at = (hash: string, changed: number, now: number) => deliveryScreen({ ...raw, hash, hashChangedAt: changed, lastOutputAt: changed }, now, null)
  expect(tracked.observe(preset, at('a', 0, 0))).toBeNull()
  expect(tracked.observe(preset, at('b', 500, 600))).toBeNull()
  expect(tracked.observe(preset, at('b', 500, 600), 550)).toBe(raw.lines.join('\n'))
  expect(tracked.observe(preset, at('b', 500, 2499))).toBeNull()
  expect(tracked.observe(preset, at('b', 500, 2500))).toBe(raw.lines.join('\n'))
})

// D61: a screen that never changes after the Enter is returned anyway after 10 s, as the Maestri does with a shell.
it.each(['claude','codex'])('%s returns an unchanged screen only after the 10 s fallback', preset => {
  const observer = new ScreenReplyObserver(), raw = screenOf(preset)
  raw.lines[0] = preset === 'claude' ? '✻ Cooked for 5s · done 10:46' : 'Worked for 12s'
  for (const at of [0, 500, 2000, 9999]) expect(observer.observe(preset, deliveryScreen(raw, at, null))).toBeNull()
  expect(observer.observe(preset, deliveryScreen(raw, 10000, null))).toBe(raw.lines.join('\n'))
})

// D57: a status quoted in the transcript or in a reply is text, not a running turn.
it.each(['claude','codex'])('%s closes a reply that quotes a status', preset => {
  const observer = new ScreenReplyObserver(), busy = screenOf(preset), raw = screenOf(preset)
  busy.lines[0] = '✶ Thinking…'
  raw.lines[0] = '  * Carregando dados...'; raw.lines[1] = '  O rodapé diz (esc to interrupt) durante o turno.'; raw.lines[2] = '● Working tree is clean'
  observer.observe(preset, deliveryScreen(busy, 0, null))
  observer.observe(preset, deliveryScreen(raw, 100, null))
  expect(observer.observe(preset, deliveryScreen(raw, 2100, null))).toBe(raw.lines.join('\n'))
})

// D61: a status is a label (working), never a lock; drawn below the last prompt echo it is a running turn, in the echo not.
it('labels a status drawn below the last prompt echo as working; one in the echo is not', () => {
  const echoed = codex164Inspection(), observer = new ScreenReplyObserver()
  echoed.lines[20] = '› ✶ Thinking… (2s · esc to interrupt) é o que o Codex'; echoed.lines[21] = '  mostra (3s • esc to interrupt) quando trabalha'
  observer.observe('codex', deliveryScreen(echoed, 0, null))
  expect(observer.working).toBe(false)
  echoed.lines[24] = '• Working (3s • esc to interrupt)'
  observer.observe('codex', deliveryScreen(echoed, 100, null))
  expect(observer.working).toBe(true)
  expect(createCodexAdapter().ready(deliveryScreen(echoed, 0, null)).reason).not.toBe('modal_or_busy')
})

// D57: a permission prompt the turn stopped at waits for the user; the reply is what follows the user's answer.
it.each(['claude','codex'])('%s never takes a permission prompt for the reply: the request waits for the user', preset => {
  const observer = new ScreenReplyObserver(), busy = screenOf(preset), raw = screenOf(preset)
  busy.lines[0] = '✶ Thinking…'
  raw.lines = ['● Bash(rm -rf build)', '', 'Do you want to run this command?', '› 1. Yes', '  2. No', 'Enter to confirm']
  raw.rows = raw.lines.length; raw.cursor = { x: 0, y: 3 }
  raw.styled = raw.lines.map((text, row) => ({ row, runs: [{ text, fg: -1, bg: -1, dim: false, italic: false, inverse: false }] }))
  observer.observe(preset, deliveryScreen(busy, 0, null))
  for (const at of [100, 2100, 600000]) expect(observer.observe(preset, deliveryScreen(raw, at, null))).toBeNull()
  expect(observer.waiting).toBe('user_permission')
  observer.observe(preset, deliveryScreen(busy, 600100, null))
  expect(observer.waiting).toBeNull()
})

it('resets stability on output and never captures a draft or a human-modified turn', () => {
  const observer = new ScreenReplyObserver()
  const raw = codex164Inspection()
  observer.observe('codex',deliveryScreen(raw,0,null))
  raw.lines[0] = 'new output'
  expect(observer.observe('codex',deliveryScreen(raw,1999,null))).toBeNull()
  expect(observer.observe('codex',deliveryScreen(raw,2000,null))).toBeNull()
  // D68 (as the Maestri does): typing in the card is recorded but does not end the wait; the settled screen still replies.
  raw.humanInputRevision++
  const afterTyping = observer.observe('codex',deliveryScreen(raw,5000,null))
  expect(observer.interrupted).toBe(true)
  expect(afterTyping ?? observer.observe('codex',deliveryScreen(raw,8000,null))).not.toBeNull()
  const draft = new ScreenReplyObserver(), typed = codex164Inspection('my draft')
  draft.observe('codex',deliveryScreen(typed,0,null))
  expect(draft.observe('codex',deliveryScreen(typed,3000,null))).toBeNull()
})

// D61: a real turn redraws its status (its timer, its spinner), so the screen does not settle while it runs; a status
// that stopped moving is only a label.
it.each(['esc to interrupt', 'Working', 'Working…', 'Thinking', '✶ Thinking…', '✻ Brewing...', '✻ running stop hooks…'])('a status keeps no lock once the screen settled: %s', status => {
  for (const preset of ['claude','codex']) {
    const observer = new ScreenReplyObserver(), entered = preset==='claude'?inspection():codex164Inspection(), raw = structuredClone(entered)
    raw.lines[0]=status
    observer.observe(preset,deliveryScreen(entered,0,null))
    expect(observer.observe(preset,deliveryScreen(raw,100,null))).toBeNull()
    expect(observer.observe(preset,deliveryScreen(raw,2100,null))).toBe(raw.lines.join('\n'))
  }
})

it('waits on a stopped permission picker with no composer, without treating its selection as input', () => {
  const observer = new ScreenReplyObserver({ started: true }), raw = codex164Inspection()
  raw.lines = ['Would you like to run the following command?', '› 1. Yes, proceed', '  2. No', 'Enter to confirm']
  raw.rows=4; raw.cursor={x:0,y:1}
  expect(observer.observe('codex',deliveryScreen(raw,0,null))).toBeNull()
  expect(observer.observe('codex',deliveryScreen(raw,2000,null))).toBeNull()
  expect(observer.waiting).toBe('user_permission')
})

it.each(['Do you want to run this command?', 'Enter to select · Esc to cancel'])('refuses any write to a permission/picker even with an empty composer: %s', async modal => {
  for (const preset of ['claude','codex']) {
    const writes: string[]=[], raw=preset==='claude'?inspection():codex164Inspection()
    raw.lines[0]=modal
    const host=new DeliveryHost({inspect:async()=>raw,write:(_id,text)=>{writes.push(text)}})
    const ctx=context()
    const result=await host.attempt(preset==='claude'?createClaudeAdapter():createCodexAdapter(),{
      binding:ctx.binding,requestId:ctx.requestId,envelope:ctx.envelope,signal:ctx.signal,hooks:false,
      launch:{promptRevision:1,promptSeq:1},eligible:()=>null,
      prepare(){throw new Error('must not prepare')},written(){throw new Error('must not write')},confirmed(){},unknown(){}
    })
    expect(result.state).toBe('not_ready')
    expect(writes).toEqual([])
  }
})
