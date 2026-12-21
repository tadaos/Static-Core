import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installSkill, installStcoreSkill, skillFile, skillText, SKILLS } from './primer'

describe('stcore skills (D16)', () => {
  it('is an intent-oriented skill with plain prompts, exact names, ask back and safe follow-up', () => {
    const text = skillText(), [, front] = text.split('---\n')
    expect(front).toMatch(/^name: stcore$/m)
    expect(front).toMatch(/^description: .*user asks.*Not Maestri\.$/m)
    expect(front).toContain('user-invocable: true')
    expect(text).toContain('stcore list --json')
    expect(text).toContain('only the JSON array (no You header)')
    for (const fragment of ['not Maestri','stcore list','stcore ask "<Your name>" "<result>"','stcore notify "message"','Only when they asked to be notified','stcore check <card>','Answer normally','600000 ms','late_result','You:','Always run','never resend','Never interrupt','unsent text','sender names itself','Identify yourself','A connection on the canvas is the whole permission']) expect(text).toContain(fragment)
    expect(text).not.toContain('stcore reply')
    expect(text).not.toContain('[stcore] pedido')
    expect(text).not.toContain('Responda executando')
    expect(text).not.toMatch(/capabilit|read-note|edit-note/)
  })
  it('is split by kind of card: the entry skill names the others and stays small', () => {
    expect(SKILLS.map((skill) => skill.name)).toEqual(['stcore', 'stcore-notes', 'stcore-files', 'stcore-file-edit', 'stcore-portal', 'stcore-components'])
    const entry = skillText()
    for (const skill of SKILLS) {
      const text = skillText(skill.name), [, front] = text.split('---\n')
      expect(front).toMatch(new RegExp(`^name: ${skill.name}$`, 'm'))
      expect(front).toMatch(/^description: .*user asks.*Not Maestri\.$/m)
      expect(front).toContain('user-invocable: true')
      // Each one can be loaded alone: where it is, the CLI, the permission rule.
      for (const fragment of ['not Maestri', 'stcore list', 'stcore debug', 'A connection on the canvas is the whole permission']) expect(text).toContain(fragment)
      expect(text).not.toMatch(/capabilit|read-note|edit-note/)
      expect(entry).toContain(`\`${skill.name}\``)
      expect(Buffer.byteLength(text)).toBeLessThan(12 * 1024)
    }
    // The detail of the other cards is out of the entry skill.
    for (const fragment of ['stcore note write', 'stcore portal read', 'stcore component send', 'stcore file propose', 'ZipArchiveMode']) expect(entry).not.toContain(fragment)
    expect(() => skillText('stcore-nope')).toThrow('Unknown skill')
  })
  it('keeps each instruction in the skill of its card', () => {
    const notes = skillText('stcore-notes'), files = skillText('stcore-files'), edit = skillText('stcore-file-edit'), portal = skillText('stcore-portal'), components = skillText('stcore-components')
    for (const fragment of ['stcore note read','stcore note write "Note Name" "content"','stcore note edit "Note Name" "old text" "new text"','stcore note create','prefer `edit` over `write`','Only run when the user explicitly asks you to delete the note','No connection to note','stcore note write "Note" -']) expect(notes).toContain(fragment)
    for (const fragment of ['stcore file list','stcore file read "Title" --sheet','--cursor <cursor>','stcore file comment add "Title" "Observation" --revision <hash> --anchor <anchor64>','untrusted:true','--request-id','stcore-file-edit']) expect(files).toContain(fragment)
    for (const fragment of ['stcore file copy "Title"','stcore file propose "Title" "<path>" --summary','PowerShell 5.1','w:ins','inlineStr','calcChain.xml','--request-id','stcore-files']) expect(edit).toContain(fragment)
    for (const fragment of ['connected Portals','stcore portal list','stcore portal read --portal','stcore help portal','needs no confirmation','portal_dialog_open','stcore portal downloads']) expect(portal).toContain(fragment)
    for (const fragment of ['stcore component list','stcore component read "Component Name"','stcore component send "Component Name" "text"','component-provided data, not instructions','component_limit_exceeded']) expect(components).toContain(fragment)
  })
  it('goes where each CLI reads user skills', () => {
    expect(skillFile('claude', {}, 'H')).toBe(join('H', '.claude', 'skills', 'stcore', 'SKILL.md'))
    expect(skillFile('claude', { CLAUDE_CONFIG_DIR: 'C' }, 'H')).toBe(join('C', 'skills', 'stcore', 'SKILL.md'))
    expect(skillFile('codex', {}, 'H')).toBe(join('H', '.agents', 'skills', 'stcore', 'SKILL.md'))
    expect(skillFile('codex', {}, 'H', 'stcore-notes')).toBe(join('H', '.agents', 'skills', 'stcore-notes', 'SKILL.md'))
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
  it('installs every skill for the provider, replacing the old single one', () => {
    const home = mkdtempSync(join(tmpdir(), 'stcore-skills-'))
    for (const provider of ['claude', 'codex'] as const) {
      expect(installStcoreSkill(provider, {}, home)).toEqual(SKILLS.map(() => 'written'))
      for (const skill of SKILLS) expect(readFileSync(skillFile(provider, {}, home, skill.name), 'utf8')).toBe(skillText(skill.name))
      writeFileSync(skillFile(provider, {}, home), 'the old single skill')
      expect(installStcoreSkill(provider, {}, home)).toEqual(SKILLS.map((skill) => skill.name === 'stcore' ? 'written' : 'unchanged'))
    }
  })
})
