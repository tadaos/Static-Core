import { useEffect, useState } from 'react'
import { CHOICES, EFFORT_NAMES, TEACH, effortsOf, teaches, typesUnasked, withTeaching, withoutTeaching, type AgentStart } from '../engine/agent-start'
import type { AgentModel, AgentStatus } from '../engine/protocol'

// The tooltip says the CLI's own word for the choice, and what is in use.
function Choice({ label, value, standard, choices, title, change }: { label: string; value: string; standard: string; choices: [value: string, label: string][]; title?: string; change(value: string): void }) {
  return <label title={[value && `Escolhido: ${value}`, title].filter(Boolean).join('\n') || undefined}>{label}<select value={value} onChange={event => change(event.target.value)}>
    <option value="">{standard}</option>{choices.map(([choice, text]) => <option key={choice} value={choice} title={choice}>{text}</option>)}{value && !choices.some(([choice]) => choice === value) && <option>{value}</option>}</select></label>
}
// The model, the effort and what the agent may do without asking: always in sight on the card, and in the form of a new
// one. The models (and the efforts of each) are those the engine heard from the CLI. terminal: one is connected to the card.
export function AgentChoices({ config, models, status, terminal, set }: { config: AgentStart; models: AgentModel[]; status?: AgentStatus; terminal?: boolean; set(patch: Record<string, string>): void }) {
  // Claude lists its default as a model too: it is the empty choice here.
  const named = models.filter(model => model.id !== 'default'), using = (value?: string) => value ? `Em uso: ${value}` : undefined
  return <>
    <Choice label="Modelo" value={config.model ?? ''} standard="Padrão" title={using(status?.model)} choices={named.map(model => [model.id, model.name ?? model.id])} change={model => set({ model })}/>
    <Choice label="Esforço" value={config.options?.effort ?? ''} standard="Padrão" title={['Quanto o modelo pensa antes de responder', using(status?.effort)].filter(Boolean).join('\n')} choices={effortsOf(config, models).map(effort => [effort, EFFORT_NAMES[effort] ?? effort])} change={effort => set({ effort })}/>
    {Object.entries(CHOICES[config.adapter]).map(([key, { label, standard, choices }]) => <Choice key={key} label={label} value={config.options?.[key] ?? ''} standard={standard} title={using(status?.permissionMode)} choices={choices} change={value => set({ [key]: value })}/>)}
    {terminal && typesUnasked(config) && <p className="agent-terminal-note">Ligado a um terminal: o agente roda comandos nele sem perguntar.</p>}
  </>
}

// The way of working and the role that carries it (engine/agent-start, TEACH), on the card's options and in the form of a
// new card. What the person wrote in the role is never replaced without asking. always: the role is there to be written
// also when nothing filled it. save: on leaving the field, and at each choice.
export function AgentRole({ role, always, save }: { role: string; always?: boolean; save(role: string): void }) {
  const [text, setText] = useState(role), [asking, setAsking] = useState<'add' | 'drop' | null>(null), [opened, setOpened] = useState(!!role)
  useEffect(() => setText(role), [role])
  const put = (next: string) => { setText(next); setAsking(null); setOpened(!!next); if (next !== role) save(next) }
  const choose = (teach: boolean) => {
    if (teach === teaches(text)) return setAsking(null)
    if (teach) return text.trim() ? setAsking('add') : put(TEACH)
    const rest = withoutTeaching(text)
    if (rest === undefined) setAsking('drop'); else put(rest)
  }
  return <>
    <label className="wide">Jeito de trabalhar<select value={teaches(text) ? 'teach' : ''} onChange={event => choose(event.target.value === 'teach')}>
      <option value="">Faz o trabalho</option><option value="teach">Ensina: explica, dá pistas e confere se ficou claro</option></select></label>
    {asking && <div className="agent-role-ask wide" role="group" aria-label="Mudar o papel">
      <p>{asking === 'add' ? 'O Papel já tem um texto seu. O que fazer com ele?' : 'O texto de Ensina foi mudado. Para voltar a Faz o trabalho, apague o Papel inteiro ou edite o texto você mesmo.'}</p>
      {asking === 'add' ? <><button type="button" onClick={() => put(withTeaching(text))}>Manter e somar Ensina</button><button type="button" onClick={() => put(TEACH)}>Trocar por Ensina</button></>
        : <button type="button" onClick={() => put('')}>Apagar o Papel</button>}
      <button type="button" onClick={() => setAsking(null)}>Cancelar</button></div>}
    {(always || opened) && <label className="wide">Papel<textarea name="role" rows={teaches(text) ? 5 : 2} maxLength={20000} placeholder="O que este agente faz (os agentes conectados também leem)" value={text}
      onChange={event => setText(event.target.value)} onBlur={() => { if (text.trim() !== role) save(text.trim()) }}/></label>}
  </>
}
