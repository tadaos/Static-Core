import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Preset } from '../../packages/protocol'
import { DEFAULT_PRESETS, INVALID_FILE, SECRET_WARNING, checkStartup, effectiveCwd, loadPresets, resolvePresets, resumeLine, secretWarning, splitCommand, startsPreset } from './presets'

const ID = '0199a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a2b', CWD = 'C:\\projetos\\app'
const preset = (id: string) => DEFAULT_PRESETS.find(preset => preset.id === id)!
const file = (presets: unknown[]) => JSON.stringify({ version: 1, presets })
const custom: Preset = { id: 'aider', label: 'Aider', defaultName: 'Aider', startup: 'aider', binary: 'aider', delivery: 'none', resume: { kind: 'none', template: null, last: null }, hooks: false, detector: null }

describe('presets.json over the defaults (§6.1 §2)', () => {
  it('uses the defaults without a file, and only them for an invalid file', () => {
    expect(resolvePresets(null)).toEqual({ presets: DEFAULT_PRESETS, warnings: [] })
    expect(resolvePresets(null).presets.map(preset => preset.id)).toEqual(['claude', 'codex', 'opencode', 'antigravity', 'shell'])
    for (const text of ['{', '[]', JSON.stringify({ version: 2, presets: [] }), JSON.stringify({ version: 1, presets: 'x' })]) expect(resolvePresets(text)).toEqual({ presets: DEFAULT_PRESETS, warnings: [INVALID_FILE] })
  })
  it('replaces a default by id, appends new ids in order, discards bad entries by index; shell only renames', () => {
    const claude = { ...preset('claude'), startup: 'claude --model opus', label: 'Claude Opus' }
    const shell = { ...preset('shell'), label: 'PowerShell', defaultName: 'Shell', startup: 'evil', binary: 'evil', delivery: 'tui' }
    const badTemplate = { ...custom, id: 'bad', resume: { kind: 'flag', template: '--resume', last: null } }
    const { presets, warnings } = resolvePresets(file([claude, { id: 'NO' }, custom, shell, { ...custom, label: 'twice' }, badTemplate]))
    expect(presets.map(preset => preset.id)).toEqual(['claude', 'codex', 'opencode', 'antigravity', 'shell', 'aider'])
    expect(presets[0]).toEqual(claude)
    expect(presets[4]).toEqual({ ...preset('shell'), label: 'PowerShell', defaultName: 'Shell' })
    expect(presets[5]).toEqual(custom)
    expect(warnings).toEqual(['presets.json: entrada 1 descartada.', 'presets.json: entrada 4 descartada.', 'presets.json: entrada 5 descartada.'])
    // The defaults themselves are never changed by a resolution.
    expect(resolvePresets(null).presets[0].startup).toBe('claude')
  })
  it('reads <userData>/presets.json; a warning only when something was discarded', () => {
    const directory = mkdtempSync(join(tmpdir(), 'stcore-presets-'))
    expect(loadPresets(directory)).toEqual({ presets: DEFAULT_PRESETS })
    writeFileSync(join(directory, 'presets.json'), 'not json')
    expect(loadPresets(directory)).toEqual({ presets: DEFAULT_PRESETS, warning: INVALID_FILE })
    writeFileSync(join(directory, 'presets.json'), file([custom]))
    expect(loadPresets(directory).presets.at(-1)).toEqual(custom)
  })
})

describe('resume appended to the startup (§6.1 §3)', () => {
  const agent = (provider = 'claude', cwd = CWD) => ({ provider, providerId: ID, cwd })
  it('appends a flag, or a subcommand right after the binary, only for this preset’s confirmed conversation', () => {
    expect(resumeLine('claude --model opus --advisor opus', preset('claude'), agent(), CWD)).toEqual({ line: `claude --model opus --advisor opus --resume ${ID}`, resume: 'exact' })
    expect(resumeLine('codex --model gpt-5.5 -c model_reasoning_effort=high', preset('codex'), agent('codex'), CWD)).toEqual({ line: `codex resume ${ID} --model gpt-5.5 -c model_reasoning_effort=high`, resume: 'exact' })
    expect(resumeLine('codex', preset('codex'), agent('codex'), CWD)).toEqual({ line: `codex resume ${ID}`, resume: 'exact' })
    // The binary by path or with an extension, any case; the same directory spelled differently on Windows.
    expect(resumeLine("& 'C:\\bin\\claude.exe'", preset('claude'), agent(), CWD).resume).toBe('indeterminate')
    expect(resumeLine('C:\\bin\\Claude.EXE --model opus', preset('claude'), agent(), CWD).resume).toBe('exact')
    if (process.platform === 'win32') expect(resumeLine('claude', preset('claude'), agent('claude', 'c:\\Projetos\\APP\\'), CWD).resume).toBe('exact')
  })
  it('is none without a startup or resume kind, and indeterminate (the startup alone, with closed codes) otherwise', () => {
    expect(resumeLine('', preset('claude'), agent(), CWD)).toEqual({ line: '', resume: 'none' })
    expect(resumeLine('pwsh -NoLogo', preset('shell'), agent(), CWD)).toEqual({ line: 'pwsh -NoLogo', resume: 'none' })
    const cases: [string, string, Record<string, unknown> | undefined, string, string | undefined][] = [
      ['claude; calc', 'claude', agent(), 'indeterminate', 'compound_command'],
      ['claude | Out-File x', 'claude', agent(), 'indeterminate', 'compound_command'],
      ['claude > out.txt', 'claude', agent(), 'indeterminate', 'compound_command'],
      ['claude "$(calc)"', 'claude', agent(), 'indeterminate', 'compound_command'],
      ['claude @(1)', 'claude', agent(), 'indeterminate', 'compound_command'],
      ['npx claude', 'claude', agent(), 'indeterminate', 'binary_mismatch'],
      ['claude --resume x', 'claude', agent(), 'indeterminate', 'resume_already_present'],
      ['claude --resume=x', 'claude', agent(), 'indeterminate', 'resume_already_present'],
      ['claude -c', 'claude', agent(), 'indeterminate', 'resume_already_present'],
      ['codex resume --last', 'codex', agent('codex'), 'indeterminate', 'resume_already_present'],
      [`codex -m x resume ${ID}`, 'codex', agent('codex'), 'indeterminate', 'resume_already_present'],
      ["claude --append 'a b", 'claude', agent(), 'indeterminate', 'unclosed_quote'],
      ['claude “a', 'claude', agent(), 'indeterminate', 'unclosed_quote'],
      ['opencode --session s1', 'opencode', { provider: 'opencode', providerId: 's1', cwd: CWD }, 'indeterminate', 'resume_already_present'],
      ['claude', 'claude', undefined, 'indeterminate', 'no_saved_agent'],
      ['claude', 'claude', agent('codex'), 'indeterminate', 'provider_mismatch'],
      ['claude', 'claude', { provider: 'claude', providerId: 'not-a-uuid', cwd: CWD }, 'invalid_id', undefined],
      ['claude', 'claude', { provider: 'claude', providerId: ID }, 'cwd_changed', 'missing_cwd'],
      ['claude', 'claude', agent('claude', 'C:\\outro'), 'cwd_changed', undefined],
      [`claude ${'x'.repeat(470)}`, 'claude', agent(), 'indeterminate', 'command_too_long']
    ]
    for (const [startup, id, owner, reason, detailCode] of cases) expect(resumeLine(startup, preset(id), owner, CWD), startup).toEqual({ line: startup, resume: 'indeterminate', reason, ...(detailCode ? { detailCode } : {}) })
    // Codex's -c is a config override, not continue; quoted operators are text.
    expect(resumeLine("codex -c 'a=b;c'", preset('codex'), agent('codex'), CWD)).toEqual({ line: `codex resume ${ID} -c 'a=b;c'`, resume: 'exact' })
  })
  it('splits like PowerShell for simple commands, typographic quotes included', () => {
    expect(splitCommand("claude --append 'a b' “c d” ‘e’’f’")).toEqual({ tokens: [{ value: 'claude', end: 6 }, { value: '--append', end: 15 }, { value: 'a b', end: 21 }, { value: 'c d', end: 27 }, { value: 'e’f', end: 34 }], compound: false, unclosed: false })
    expect(splitCommand("claude 'a b").unclosed).toBe(true)
    expect([startsPreset("claude 'a b", 'claude'), startsPreset("claude 'a b'", 'claude')]).toEqual([false, true])
    expect(splitCommand('claude "`n"').compound).toBe(true)
    expect(splitCommand("claude '$(x) `n'").compound).toBe(false)
  })
})

describe('startup validation and secret warning (§6.1 §7)', () => {
  it('warns for likely secrets, never for ordinary options or a uuid', () => {
    for (const startup of ['claude --api-key abc', 'claude --token=abc', 'OPENAI_API_KEY=x codex', 'claude sk-ant-abcdefghijkl', 'gh ghp_abcdefghijklmnop', `x ${'a'.repeat(40)}`, 'x AKIAABCDEFGHIJKL']) expect(secretWarning(startup), startup).toBe(SECRET_WARNING)
    for (const startup of ['claude --model opus --advisor opus', `claude --resume ${ID}`, 'codex -c model_reasoning_effort=high', 'C:\\Users\\tadao\\AppData\\Local\\Programs\\claude\\claude.exe']) expect(secretWarning(startup), startup).toBe(null)
  })
  it('refuses control characters and lines over 512; the warning does not block', () => {
    expect(checkStartup('claude --token abc')).toEqual({ warning: SECRET_WARNING })
    expect(checkStartup('claude')).toEqual({ warning: null })
    for (const startup of ['claude\r', 'claude\u200b', 'x'.repeat(513), 3]) expect(checkStartup(startup).error).toMatch('512')
  })
  it('uses the card cwd only when it is an existing absolute directory', () => {
    const exists = (path: string) => path === 'C:\\outro'
    expect(effectiveCwd('C:\\outro', CWD, exists)).toBe('C:\\outro')
    for (const cwd of [undefined, '', 'relativo', 'C:\\sumiu', 3]) expect(effectiveCwd(cwd, CWD, exists)).toBe(CWD)
  })
})
