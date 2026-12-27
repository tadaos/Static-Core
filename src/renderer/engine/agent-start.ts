import type { AgentModel } from './protocol'
import { ADAPTERS, agentData, type Adapter, type AgentData } from './model'

// How an agent runs, as the person chooses it: the lists the card's controls and the form of a new card share, and what
// that form starts with and gives the card. Without React.

// The options of each CLI the card sets, by what happens (the CLI's own word is in the tooltip); an empty choice is the
// CLI's default, which asks before what needs permission. A mode that does not ask is only ever the person's own choice.
export const CHOICES: Record<Adapter, Record<string, { label: string; standard: string; choices: [value: string, label: string][] }>> = {
  claude: {
    permissionMode: { label: 'Permissões', standard: 'Pergunta antes de agir (padrão)', choices: [['acceptEdits', 'Edita arquivos sem perguntar'], ['plan', 'Só planeja, não altera nada'], ['auto', 'Decide sozinho quando é seguro'], ['bypassPermissions', 'Nunca pergunta (acesso total)']] }
  },
  codex: {
    sandbox: { label: 'Acesso', standard: 'Só leitura (padrão)', choices: [['read-only', 'Só leitura'], ['workspace-write', 'Altera arquivos do projeto'], ['danger-full-access', 'Acesso total ao computador']] },
    approvalPolicy: { label: 'Aprovações', standard: 'Quando o agente pede (padrão)', choices: [['on-request', 'Quando o agente pede'], ['untrusted', 'Antes de comandos não confiáveis']] }
  }
}
// The efforts in common words; one not known here shows as the CLI calls it.
export const EFFORT_NAMES: Record<string, string> = { none: 'Nenhum', minimal: 'Mínimo', low: 'Baixo', medium: 'Médio', high: 'Alto', xhigh: 'Muito alto', max: 'Máximo' }
const EFFORTS: Record<Adapter, string[]> = { claude: ['low', 'medium', 'high', 'xhigh', 'max'], codex: ['minimal', 'low', 'medium', 'high', 'xhigh'] }
// role: only what the form of a new card gives it; it is not among the choices remembered for the next one.
export type AgentStart = Pick<AgentData, 'adapter' | 'model' | 'options' | 'role'>
// With a terminal connected, whether the agent types in it unasked under a mode that reads as asking first: on Claude the
// card pre-approves the stcore tools (model.ts, withAccess). Codex asks at each call.
export const typesUnasked = ({ adapter, options }: AgentStart) => adapter === 'claude' && ['', 'acceptEdits'].includes(options?.permissionMode ?? '')

// The way of working is part of the role, the agent's one lasting instruction: "Ensina" is this text in it, which the
// person may change. Its first line is what tells a role that teaches.
export const TEACH = `Jeito de trabalhar: ensina.
- Diante de uma dúvida ou de um problema, dê uma pista só e encerre o turno. Mostre a solução apenas se a pessoa pedir.
- Numa tarefa de código, pergunte antes que parte a pessoa quer escrever, e comente o que ela escrever.
- Antes de agir, diga em poucas palavras o que vai fazer e por quê; depois, o que mudou, em linguagem simples.
- Sem permissão para alterar arquivos, explique o que mudaria e onde.
- Termine com uma pergunta curta só quando tiver aparecido um conceito novo.
- Isto vale para a pessoa. A outro agente, responda direto.`
// The texts of earlier versions, which cards made with them still have.
export const OLD_TEACH = [`Jeito de trabalhar: ensina.
- Antes de agir, explique em poucas palavras o que vai fazer e por quê.
- Diante de uma dúvida ou de um problema, dê uma pista antes da resposta pronta.
- Se a pessoa quiser escrever o código ou o texto, deixe que ela escreva e comente o resultado.
- Depois de mudar algo, diga o que mudou e por quê, em linguagem simples.
- Termine com uma pergunta curta para conferir se ficou claro.
- Isto vale para a pessoa. A outro agente, responda direto.`]
export const teaches = (role: string | undefined) => /^Jeito de trabalhar: ensina\b/im.test(role ?? '')
// Below what the person wrote, which stays.
export const withTeaching = (role: string) => [role.trim(), TEACH].filter(Boolean).join('\n\n')
// The role without that text; undefined when the person changed it, so nobody can tell which part is theirs.
export function withoutTeaching(role: string): string | undefined {
  const text = [TEACH, ...OLD_TEACH].find(text => role.includes(text))
  if (!text) return undefined
  const at = role.indexOf(text), rest = [role.slice(0, at).trim(), role.slice(at + text.length).trim()].filter(Boolean).join('\n\n')
  return teaches(rest) ? undefined : rest
}
const named = (models: AgentModel[], name: string) => models.find(model => model.id === name || model.aliases?.includes(name))
// The efforts of the model chosen, or of the CLI's default one.
export const effortsOf = ({ adapter, model }: AgentStart, models: AgentModel[]) => (model ? named(models, model) : models.find(each => each.default))?.efforts ?? EFFORTS[adapter]

// A choice made in the form, in the controls' flat fields; an empty one goes back to the CLI's default.
export function changeStart({ adapter, model, options }: AgentStart, patch: Record<string, string>): AgentStart {
  return clean({ ...options, model, ...patch }, adapter)
}
function clean(flat: Record<string, unknown>, adapter: Adapter): AgentStart {
  const { model, options } = agentData({ ...flat, adapter, engineAgent: 'x' })!
  return { adapter, ...(model ? { model } : {}), ...(options ? { options } : {}) }
}
// Without what its CLI does not offer. Before the CLI's list of models comes (models empty), the model and the effort
// cannot be told and stay.
export function validStart(start: AgentStart, models: AgentModel[]): AgentStart {
  const kept = start.model && models.length && !named(models, start.model) ? changeStart(start, { model: '' }) : start
  const offered = (key: string, value: string) => key === 'effort' ? !models.length || effortsOf(kept, models).includes(value) : !!CHOICES[kept.adapter][key]?.choices.some(([choice]) => choice === value)
  return changeStart(kept, Object.fromEntries(Object.entries(kept.options ?? {}).filter(([key, value]) => !offered(key, value)).map(([key]) => [key, ''])))
}
// The fields of a new card's node data, which seed its first conversation (contrato 6.10).
export const startData = ({ adapter, model, options, role }: AgentStart): Record<string, string> => ({ adapter, ...(model ? { model } : {}), ...(role ? { role } : {}), ...options })

// The last choices made in the form, by CLI, and the CLI of the last one.
export type Starts = { last: Adapter; starts: Record<Adapter, AgentStart> }
export function parseStarts(text: string | null): Starts {
  let read: unknown
  try { read = JSON.parse(text ?? '') } catch { /* First time, or not ours. */ }
  const saved = (read && typeof read === 'object' ? read : {}) as Record<string, unknown>
  const of = (adapter: Adapter) => validStart(clean((saved[adapter] ?? {}) as Record<string, unknown>, adapter), [])
  return { last: ADAPTERS.find(adapter => adapter === saved.last) ?? 'claude', starts: { claude: of('claude'), codex: of('codex') } }
}
export const formatStarts = ({ starts }: Starts, start: AgentStart) => JSON.stringify({ last: start.adapter, claude: startData(starts.claude), codex: startData(starts.codex), [start.adapter]: startData(start) })
const KEY = 'stcore.agent-start'
export function loadStarts(): Starts { try { return parseStarts(localStorage.getItem(KEY)) } catch { return parseStarts(null) } }
export function saveStart(start: AgentStart) { try { localStorage.setItem(KEY, formatStarts(loadStarts(), start)) } catch { /* the card is made anyway */ } }

// Why the list of models did not come, for the form; the card is made with the CLI's default all the same.
export const modelsNote = (cli: string, error: string) => /ENOENT/.test(error) ? `O CLI do ${cli} não foi encontrado neste computador. O card pode ser criado, mas só vai trabalhar depois que ele for instalado.`
  : `Não deu para ler a lista de modelos do ${cli}. Confira se o CLI dele está instalado e com login feito.`
