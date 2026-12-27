import { CHOICES, EFFORT_NAMES, effortsOf, type AgentStart } from '../engine/agent-start'
import type { AgentModel, AgentStatus } from '../engine/protocol'

// The tooltip says the CLI's own word for the choice, and what is in use.
function Choice({ label, value, standard, choices, title, change }: { label: string; value: string; standard: string; choices: [value: string, label: string][]; title?: string; change(value: string): void }) {
  return <label title={[value && `Escolhido: ${value}`, title].filter(Boolean).join('\n') || undefined}>{label}<select value={value} onChange={event => change(event.target.value)}>
    <option value="">{standard}</option>{choices.map(([choice, text]) => <option key={choice} value={choice} title={choice}>{text}</option>)}{value && !choices.some(([choice]) => choice === value) && <option>{value}</option>}</select></label>
}
// The model, the effort and what the agent may do without asking: always in sight on the card, and in the form of a new
// one. The models (and the efforts of each) are those the engine heard from the CLI.
export function AgentChoices({ config, models, status, set }: { config: AgentStart; models: AgentModel[]; status?: AgentStatus; set(patch: Record<string, string>): void }) {
  // Claude lists its default as a model too: it is the empty choice here.
  const named = models.filter(model => model.id !== 'default'), using = (value?: string) => value ? `Em uso: ${value}` : undefined
  return <>
    <Choice label="Modelo" value={config.model ?? ''} standard="Padrão" title={using(status?.model)} choices={named.map(model => [model.id, model.name ?? model.id])} change={model => set({ model })}/>
    <Choice label="Esforço" value={config.options?.effort ?? ''} standard="Padrão" title={['Quanto o modelo pensa antes de responder', using(status?.effort)].filter(Boolean).join('\n')} choices={effortsOf(config, models).map(effort => [effort, EFFORT_NAMES[effort] ?? effort])} change={effort => set({ effort })}/>
    {Object.entries(CHOICES[config.adapter]).map(([key, { label, standard, choices }]) => <Choice key={key} label={label} value={config.options?.[key] ?? ''} standard={standard} title={using(status?.permissionMode)} choices={choices} change={value => set({ [key]: value })}/>)}
  </>
}
