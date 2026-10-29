import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installSkill, skillFile, skillText } from './primer'

describe('stcore skill (D16)', () => {
  it('is an intent-oriented skill with plain prompts, exact names, ask back and safe follow-up', () => {
    const text = skillText(), [, front] = text.split('---\n')
    expect(front).toMatch(/^name: stcore$/m)
    expect(front).toMatch(/^description: .*user asks.*Not Maestri\.$/m)
    expect(front).toContain('user-invocable: true')
    expect(text).toContain('stcore list --json')
    expect(text).toContain('only the JSON array (no You header)')
    for (const fragment of ['not Maestri','stcore list','stcore ask "<Your name>" "<result>"','stcore note read','stcore note write "Note Name" "content"','stcore note edit "Note Name" "old text" "new text"','stcore note create','prefer `edit` over `write`','Only run when the user explicitly asks you to delete the note','No connection to note','stcore notify "message"','Only when they asked to be notified','stcore check <card>','Answer normally','600000 ms','late_result','You:','Always run','never resend','Never interrupt','unsent text','sender names itself','Identify yourself']) expect(text).toContain(fragment)
    expect(text).not.toContain('stcore reply')
    expect(text).not.toContain('[stcore] pedido')
    expect(text).not.toContain('Responda executando')
    for (const fragment of ['connected Portals','stcore portal list','stcore portal read --portal','stcore help portal','needs no confirmation','A connection on the canvas is the whole permission']) expect(text).toContain(fragment)
    expect(text).not.toMatch(/capabilit|read-note|edit-note/)
  })
  it('goes where each CLI reads user skills', () => {
    expect(skillFile('claude', {}, 'H')).toBe(join('H', '.claude', 'skills', 'stcore', 'SKILL.md'))
    expect(skillFile('claude', { CLAUDE_CONFIG_DIR: 'C' }, 'H')).toBe(join('C', 'skills', 'stcore', 'SKILL.md'))
    expect(skillFile('codex', {}, 'H')).toBe(join('H', '.agents', 'skills', 'stcore', 'SKILL.md'))
  })
  it('installs idempotently by hash and replaces a stale copy; a failure is returned, not thrown', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'stcore-skill-')), 'skills', 'stcore', 'SKILL.md')
    expect(installSkill(file)).toBe('written')
    const first = statSync(file).mtimeMs
    expect(installSkill(file)).toBe('unchanged')
    expect(statSync(file).mtimeMs).toBe(first)
    writeFileSync(file, 'old')
    expect(installSkill(file)).toBe('written')
    expect(readFileSync(file, 'utf8')).toBe(skillText())
    expect(installSkill(join(file, 'not-a-dir', 'SKILL.md'))).toHaveProperty('error')
  })
})
