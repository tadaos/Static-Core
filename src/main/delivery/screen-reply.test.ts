import { expect, it } from 'vitest'
import { ScreenReplyObserver } from './screen-reply'
import { deliveryScreen } from './host'
import { inspection } from './test-screens'
import { codex164Inspection } from './codex.test-screens'

it.each(['claude','codex'])('%s captures plain viewport after positive idle samples', preset => {
  const observer = new ScreenReplyObserver()
  const raw = preset === 'claude' ? inspection() : codex164Inspection()
  raw.lines[0] = preset === 'claude' ? '✻ Cooked for 5s · done 10:46' : 'Worked for 5s'
  raw.lines[1] = 'Answer: sk-local-secret is intentionally retained'
  expect(observer.observe(preset, deliveryScreen(raw, 0, null))).toBeNull()
  expect(observer.observe(preset, deliveryScreen(raw, 150, null))).toBe(raw.lines.join('\n'))
})

it.each(['claude','codex'])('%s captures a permission prompt only after 2 seconds, without authorizing a write', preset => {
  const observer = new ScreenReplyObserver()
  const raw = preset === 'claude' ? inspection() : codex164Inspection()
  raw.lines[0] = 'Do you want to run this command? Enter to confirm'
  expect(observer.observe(preset, deliveryScreen(raw, 0, null))).toBeNull()
  expect(observer.observe(preset, deliveryScreen(raw, 1999, null))).toBeNull()
  expect(observer.observe(preset, deliveryScreen(raw, 2000, null))).toBe(raw.lines.join('\n'))
})

it('resets stability on output and never captures a draft or a human-modified turn', () => {
  const observer = new ScreenReplyObserver()
  const raw = codex164Inspection()
  observer.observe('codex',deliveryScreen(raw,0,null))
  raw.lines[0] = 'new output'
  expect(observer.observe('codex',deliveryScreen(raw,1999,null))).toBeNull()
  expect(observer.observe('codex',deliveryScreen(raw,2000,null))).toBeNull()
  raw.humanInputRevision++
  expect(observer.observe('codex',deliveryScreen(raw,5000,null))).toBeNull()
  expect(observer.observe('codex',deliveryScreen(raw,8000,null))).toBeNull()
  const draft = new ScreenReplyObserver(), typed = codex164Inspection('my draft')
  draft.observe('codex',deliveryScreen(typed,0,null))
  expect(draft.observe('codex',deliveryScreen(typed,3000,null))).toBeNull()
})

it('captures a stopped permission picker with no composer, without treating its selection as input', () => {
  const observer = new ScreenReplyObserver(), raw = codex164Inspection()
  raw.lines = ['Would you like to run the following command?', '› 1. Yes, proceed', '  2. No', 'Enter to confirm']
  raw.rows=4; raw.cursor={x:0,y:1}
  expect(observer.observe('codex',deliveryScreen(raw,0,null))).toBeNull()
  expect(observer.observe('codex',deliveryScreen(raw,2000,null))).toBe(raw.lines.join('\n'))
})
