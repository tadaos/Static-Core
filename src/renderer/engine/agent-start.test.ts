import { expect, it } from 'vitest'
import { agentData } from './model'
import { OLD_TEACH, TEACH, changeStart, effortsOf, formatStarts, modelsNote, parseStarts, startData, teaches, typesUnasked, validStart, withTeaching, withoutTeaching, type AgentStart } from './agent-start'

const models = [{ id: 'default', default: true, efforts: ['low', 'high'] }, { id: 'opus', aliases: ['claude-opus'], efforts: ['low', 'max'] }, { id: 'haiku', efforts: [] }]

it('starts on Claude with every default, then with the last choices of each CLI', () => {
  const first = parseStarts(null)
  expect(first).toEqual({ last: 'claude', starts: { claude: { adapter: 'claude' }, codex: { adapter: 'codex' } } })
  const codex: AgentStart = { adapter: 'codex', model: 'gpt', options: { effort: 'high', sandbox: 'workspace-write' } }
  const second = parseStarts(formatStarts(first, codex))
  expect(second).toEqual({ last: 'codex', starts: { claude: { adapter: 'claude' }, codex } })
  const claude: AgentStart = { adapter: 'claude', options: { permissionMode: 'plan' } }
  expect(parseStarts(formatStarts(second, claude))).toEqual({ last: 'claude', starts: { claude, codex } })
})

it('drops what was saved wrong or belongs to another CLI', () => {
  for (const text of ['', 'x', 'null', '3', '[]', '{"last":"gemini","claude":null,"codex":7}']) expect(parseStarts(text)).toEqual(parseStarts(null))
  expect(parseStarts(JSON.stringify({ last: 'codex', codex: { adapter: 'claude', permissionMode: 'bypassPermissions', sandbox: 'tudo', approvalPolicy: 'untrusted', model: 3, cwd: 'C:/x', role: 'r' } })).starts.codex)
    .toEqual({ adapter: 'codex', options: { approvalPolicy: 'untrusted' } })
})

it('keeps only what the chosen model offers, once the list is known', () => {
  const start: AgentStart = { adapter: 'claude', model: 'opus', options: { effort: 'max', permissionMode: 'plan' } }
  expect(validStart(start, [])).toEqual(start)
  expect(validStart(start, models)).toEqual(start)
  expect(validStart({ ...start, model: 'claude-opus' }, models).model).toBe('claude-opus')
  expect(validStart(changeStart(start, { model: 'haiku' }), models)).toEqual({ adapter: 'claude', model: 'haiku', options: { permissionMode: 'plan' } })
  expect(validStart({ ...start, model: 'sumiu' }, models)).toEqual({ adapter: 'claude', options: { permissionMode: 'plan' } })
  expect(effortsOf({ adapter: 'claude' }, models)).toEqual(['low', 'high'])
  expect(effortsOf({ adapter: 'codex' }, [])).toContain('minimal')
})

it('gives the node data the first conversation is read from', () => {
  const start = changeStart(changeStart({ adapter: 'codex' }, { model: 'gpt', effort: 'high' }), { sandbox: 'danger-full-access', approvalPolicy: 'untrusted' })
  expect(agentData({ title: 'Codex', engineAgent: 'agente-1', ...startData(start) })).toEqual({ engineAgent: 'agente-1', ...start })
  expect(startData(changeStart(start, { model: '', effort: '', sandbox: '', approvalPolicy: '' }))).toEqual({ adapter: 'codex' })
})

it('teaches by a text of the role that never takes the place of the person\'s own', () => {
  expect([teaches(undefined), teaches('Ensina francês'), teaches(TEACH)]).toEqual([false, false, true])
  expect(withTeaching('')).toBe(TEACH)
  const both = withTeaching('Revisa contratos. ')
  expect([both.startsWith('Revisa contratos.\n\n'), teaches(both), withoutTeaching(both)]).toEqual([true, true, 'Revisa contratos.'])
  expect(withoutTeaching(TEACH)).toBe('')
  // The text of a card made by an earlier version.
  for (const old of OLD_TEACH) expect([teaches(old), withoutTeaching(old), withoutTeaching(`Revisa contratos.\n\n${old}`)]).toEqual([true, '', 'Revisa contratos.'])
  // Changed by the person: still teaches, and is not taken out by itself.
  const edited = TEACH.replace('uma pista', 'duas pistas')
  expect([teaches(edited), withoutTeaching(edited)]).toEqual([true, undefined])
  expect(agentData({ engineAgent: 'a', ...startData({ adapter: 'claude', role: both }) })?.role).toBe(both)
  // Not remembered for the next card.
  expect(parseStarts(formatStarts(parseStarts(null), { adapter: 'claude', role: TEACH })).starts.claude).toEqual({ adapter: 'claude' })
})

it('tells the modes that ask and still type in a connected terminal', () => {
  const claude = (permissionMode?: string) => typesUnasked({ adapter: 'claude', ...(permissionMode ? { options: { permissionMode } } : {}) })
  expect([claude(), claude('acceptEdits'), claude('bypassPermissions'), typesUnasked({ adapter: 'codex' })]).toEqual([true, true, false, false])
})

it('says when the CLI is missing', () => {
  expect(modelsNote('Claude', 'claude could not run: spawn claude ENOENT')).toContain('não foi encontrado')
  expect(modelsNote('Codex', 'codex exited with code 1')).toContain('Não deu para ler')
})
