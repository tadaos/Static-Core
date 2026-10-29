// Terminal presets (contract §6.1 §2-3, §7): the built-in defaults, <userData>/presets.json resolved over them, the
// rule that appends a resume to a card's startup command, and the secret warning. Only main reads the file; the
// renderer gets the resolved list (presets:list).
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { agentIdentity } from './identity'
import { ConversationIdSchema, PresetSchema, PresetsFileSchema, StartupSchema, type AutoResumeDetailCode, type AutoResumeReason, type Preset } from '../../packages/protocol'

export const DEFAULT_PRESETS: readonly Preset[] = [
  { id: 'claude', label: 'Claude', defaultName: 'Claude', startup: 'claude', binary: 'claude', delivery: 'tui', resume: { kind: 'flag', template: '--resume {id}', last: '--continue' }, hooks: false, detector: 'claude' },
  { id: 'codex', label: 'Codex', defaultName: 'Codex', startup: 'codex', binary: 'codex', delivery: 'tui', resume: { kind: 'subcommand', template: 'resume {id}', last: 'resume --last' }, hooks: false, detector: 'codex' },
  // Flags confirmed against the installed CLIs on 2026-10-23 (`opencode --help`, `agy --help`). The Antigravity CLI
  // binary is `agy` (%LOCALAPPDATA%\agy\bin\agy.exe); `antigravity-ide` is the IDE launcher, not the agent.
  { id: 'opencode', label: 'OpenCode', defaultName: 'OpenCode', startup: 'opencode', binary: 'opencode', delivery: 'tui', resume: { kind: 'flag', template: '--session {id}', last: '--continue' }, hooks: false, detector: 'opencode' },
  { id: 'antigravity', label: 'Antigravity', defaultName: 'Antigravity', startup: 'agy', binary: 'agy', delivery: 'tui', resume: { kind: 'flag', template: '--conversation {id}', last: '--continue' }, hooks: false, detector: 'antigravity' },
  { id: 'shell', label: 'Shell', defaultName: 'Terminal', startup: '', binary: null, delivery: 'none', resume: { kind: 'none', template: null, last: null }, hooks: false, detector: null }
]
export const INVALID_FILE = 'presets.json inválido; usando os presets padrão.'
const consistent = (preset: Preset) => preset.resume.kind === 'none'
  ? preset.resume.template === null && preset.resume.last === null
  : preset.resume.template?.split('{id}').length === 2

// Pure: `text` is the file's content, null when there is none. The user's file is never rewritten.
export function resolvePresets(text: string | null): { presets: Preset[]; warnings: string[] } {
  const presets = DEFAULT_PRESETS.map(preset => structuredClone(preset)), warnings: string[] = []
  if (text === null) return { presets, warnings }
  let file
  try { file = PresetsFileSchema.parse(JSON.parse(text)) } catch { return { presets, warnings: [INVALID_FILE] } }
  const seen = new Set<string>()
  file.presets.forEach((entry, index) => {
    const parsed = PresetSchema.safeParse(entry)
    if (!parsed.success || !consistent(parsed.data) || seen.has(parsed.data.id)) return warnings.push(`presets.json: entrada ${index} descartada.`)
    const preset = parsed.data, at = presets.findIndex(other => other.id === preset.id)
    seen.add(preset.id)
    // Shell always exists and always runs only the shell: the file may rename it, nothing else.
    if (preset.id === 'shell') Object.assign(presets[at], { label: preset.label, defaultName: preset.defaultName })
    else if (at >= 0) presets[at] = preset
    else presets.push(preset)
  })
  return { presets, warnings }
}
export function loadPresets(userData: string): { presets: Preset[]; warning?: string } {
  const file = join(userData, 'presets.json')
  let text: string | null = null
  try { if (existsSync(file)) text = readFileSync(file, 'utf8') } catch { text = '' }
  const { presets, warnings } = resolvePresets(text)
  return warnings.length ? { presets, warning: warnings.join(' ') } : { presets }
}

// A card whose preset left presets.json keeps running its startup, with no resume and no delivery (§2).
export function presetFor(presets: readonly Preset[], id: unknown, command?: string): Preset {
  const identity = command === undefined ? undefined : agentIdentity(command)
  const effectiveId = identity?.preset ?? (identity ? 'shell' : id)
  const preset = presets.find(preset => preset.id === effectiveId) ?? { id: String(effectiveId), label: String(effectiveId), defaultName: String(effectiveId), startup: '', binary: null, delivery: 'none' as const, resume: { kind: 'none' as const, template: null, last: null }, hooks: false, detector: null }
  return identity ? { ...preset, binary: identity.binary, delivery: identity.isAgent ? 'tui' : 'none', detector: identity.preset } : preset
}
// The card's cwd when it is an existing absolute directory, else the workspace's (§1).
export const isDirectory = (path: string) => { try { return statSync(path).isDirectory() } catch { return false } }
export function effectiveCwd(cwd: unknown, workspaceCwd: string, directory = isDirectory) {
  return typeof cwd === 'string' && cwd && isAbsolute(cwd) && directory(cwd) ? cwd : workspaceCwd
}
const samePath = (a: string, b: string) => process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Claude and Codex conversations are uuids; the other providers' format is fixed by A3c.
export function validProviderId(provider: string, providerId: unknown): providerId is string {
  return typeof providerId === 'string' && (provider === 'claude' || provider === 'codex' ? UUID.test(providerId) : ConversationIdSchema.safeParse(providerId).success)
}

// PowerShell takes any of each family as the same quote (the typographic ones included).
const SINGLE = "'‘’‚‛", DOUBLE = '"“”„'
// PowerShell-like split of a simple command (spaces, single, double and typographic quotes), with each token's end in
// the text. compound: an operator, redirection, escape or subexpression outside single quotes. unclosed: a quote left
// open, whose last token PowerShell would not read as typed.
export function splitCommand(text: string): { tokens: { value: string; end: number }[]; compound: boolean; unclosed: boolean } {
  const tokens: { value: string; end: number }[] = []
  let value = '', inToken = false, quote: string | null = null, compound = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i], next = text[i + 1]
    if (quote) {
      // A doubled quote inside the string is one literal quote.
      if (quote.includes(char) && next !== undefined && quote.includes(next)) { value += next; i++; continue }
      if (quote.includes(char)) { quote = null; continue }
      // Double quotes expand: a subexpression or an escape inside them still runs.
      if (quote === DOUBLE && (char === '`' || (char === '$' && next === '('))) compound = true
      value += char; continue
    }
    if (/\s/.test(char)) { if (inToken) tokens.push({ value, end: i }); value = ''; inToken = false; continue }
    if (';|&><`'.includes(char) || ((char === '$' || char === '@') && next === '(')) compound = true
    inToken = true
    if (SINGLE.includes(char)) { quote = SINGLE; continue }
    if (DOUBLE.includes(char)) { quote = DOUBLE; continue }
    value += char
  }
  if (inToken) tokens.push({ value, end: text.length })
  return { tokens, compound, unclosed: quote !== null }
}
// The command's first token, without path, quotes or .exe/.cmd/.ps1, is `binary` (any case), §3 step 3.
export function runsBinary(tokens: { value: string }[], binary: string) {
  return (tokens[0]?.value.split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|ps1)$/i, '').toLowerCase() === binary.toLowerCase()
}
// A simple command (not compound) that starts with the preset's binary: a run the card can identify (§4).
export function startsPreset(command: string, binary: string | null) {
  const { tokens, compound, unclosed } = splitCommand(command)
  return !!binary && !compound && !unclosed && runsBinary(tokens, binary)
}
const RESUME_FLAGS =new Set(['--resume', '-r', '--continue', '--session', '--conversation'])
export type ResumeLine = { line: string; resume: 'exact' | 'none' | 'indeterminate'; reason?: AutoResumeReason; detailCode?: AutoResumeDetailCode }
// The line Continuar (and the A3 boot) types for a card (§3). Indeterminate: the startup alone, with why as closed
// codes (§6.5 §5) the renderer words. `last` is never appended.
export function resumeLine(startup: string, preset: Preset, agent: { provider?: unknown; providerId?: unknown; cwd?: unknown } | undefined, cwd: string): ResumeLine {
  const { kind, template } = preset.resume
  if (startup === '' || kind === 'none' || !template || !preset.binary) return { line: startup, resume: 'none' }
  const indeterminate = (detailCode: AutoResumeDetailCode | null, reason: AutoResumeReason = 'indeterminate'): ResumeLine => ({ line: startup, resume: 'indeterminate', reason, ...(detailCode ? { detailCode } : {}) })
  const { tokens, compound, unclosed } = splitCommand(startup)
  if (compound) return indeterminate('compound_command')
  if (unclosed) return indeterminate('unclosed_quote')
  if (!runsBinary(tokens, preset.binary)) return indeterminate('binary_mismatch')
  // A subcommand may come after global options (`codex -m x resume ID`): the word anywhere counts as asked.
  const flag = template.split(' ')[0].toLowerCase()
  const asked = tokens.slice(1).some(({ value }) => {
    const name = value.split('=')[0].toLowerCase()
    return RESUME_FLAGS.has(name) || name === flag || (name === '-c' && preset.id === 'claude') || (name === 'resume' && kind === 'subcommand')
  })
  if (asked) return indeterminate('resume_already_present')
  if (!agent) return indeterminate('no_saved_agent')
  if (agent.provider !== preset.id) return indeterminate('provider_mismatch')
  if (!validProviderId(preset.id, agent.providerId)) return indeterminate(null, 'invalid_id')
  if (typeof agent.cwd !== 'string' || !agent.cwd) return indeterminate('missing_cwd', 'cwd_changed')
  if (!samePath(agent.cwd, cwd)) return indeterminate(null, 'cwd_changed')
  const resume = template.replace('{id}', agent.providerId)
  const rest = startup.slice(tokens[0].end).trim()
  const line = kind === 'flag' ? `${startup} ${resume}` : `${startup.slice(0, tokens[0].end)} ${resume}${rest ? ' ' + rest : ''}`
  return StartupSchema.safeParse(line).success ? { line, resume: 'exact' } : indeterminate('command_too_long')
}

export const SECRET_WARNING = 'Este comando parece conter um segredo; ele será salvo em disco como está.'
const SECRETS = [
  /--(api-key|token|password|secret)(=|\s+)\S/i,
  /[A-Za-z0-9]_(KEY|TOKEN)=\S/i,
  /(?<![\w-])(sk-ant-|sk-|ghp_|gho_|github_pat_|xox[a-z]?-|AKIA|AIza)[A-Za-z0-9_-]{8,}/,
  // A long base64 or hex run (not a uuid, whose hyphens break it).
  /(?<![A-Za-z0-9+/_])[A-Za-z0-9+/_]{32,}={0,2}/
]
// Warns, never blocks: the startup is the user's (§7).
export function secretWarning(startup: string): string | null {
  return SECRETS.some(pattern => pattern.test(startup)) ? SECRET_WARNING : null
}
export function checkStartup(startup: unknown): { warning: string | null; error?: string } {
  const parsed = StartupSchema.safeParse(startup)
  if (!parsed.success) return { warning: null, error: 'O comando de inicialização tem até 512 caracteres, em uma linha, sem caracteres de controle.' }
  return { warning: secretWarning(parsed.data) }
}
