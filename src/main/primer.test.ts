import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installSkill, skillFile, skillText } from './primer'

describe('stcore skill (D16)', () => {
  it('is a skill: frontmatter name and a description that fires on stcore and on the envelope', () => {
    const text = skillText(), [, front] = text.split('---\n')
    expect(front).toMatch(/^name: stcore$/m)
    expect(front).toMatch(/^description: .*`\[stcore\] pedido`.*Not Maestri\.$/m)
    for (const fragment of ['not Maestri', 'stcore list', 'stcore ask <card>', 'stcore reply <requestId>', 'stcore note read', 'stcore note write <note> <revision>', 'stcore check <card>', 'only by the user', 'answer normally in chat', '600000 ms', 'late_result', 'ask back']) expect(text).toContain(fragment)
    expect(text).not.toContain('Responda executando')
    for (const fragment of ['connected Portals','stcore portal list','stcore portal read --portal','stcore help portal','permitted automatically']) expect(text).toContain(fragment)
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
