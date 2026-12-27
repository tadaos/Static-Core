import type { ComponentGrant } from '../../../packages/protocol'
import type { ActionGrantEdit, ActionGrantView, ComponentPresetResult } from '../../../packages/protocol/components'

// v3 W2 (plano-trello-v3, decisions 1 to 3): the pure rules of Permissões → Agir sem perguntar.
export type GrantActor = ActionGrantEdit['actor']
export const ACTORS: { actor: GrantActor, label: string, hint: string }[] = [
  { actor: 'component', label: 'Este card', hint: 'Quando o próprio componente pede (um clique dentro dele não prova que foi você).' },
  { actor: 'agent', label: 'Agentes ligados', hint: 'Cards de agente ligados a este card por uma aresta, pela ferramenta component_act.' }
]
export const SCOPE_MISSING = 'Escolha o quadro no card primeiro: a permissão vale para o quadro escolhido.'
export const DESTRUCTIVE_NOTE = 'Irreversível: com isto ligado, exclusões definitivas saem sem a faixa. Desligado, cada exclusão pede a sua aprovação.'

// The keys "Permitir todas" turns on for one actor: the non-destructive actions whose scope is ready and not yet on.
export function batchKeys(view: ActionGrantView, actor: GrantActor) {
  return view.actions.filter(each => each.risk === 'write' && each.scopeReady && !each.allowed[actor]).map(each => each.key)
}
// The keys "Revogar todas" turns off for one actor (any risk: revoking never needs a ready scope).
export function revokeKeys(view: ActionGrantView, actor: GrantActor) {
  return view.actions.filter(each => each.allowed[actor]).map(each => each.key)
}
export const hasDestructive = (view: ActionGrantView) => view.actions.some(each => each.risk === 'destructive')
// A destructive action runs without the band only with its own grant and the actor's switch on.
export function actionState(view: ActionGrantView, key: string, actor: GrantActor): 'on' | 'off' | 'needs-switch' | 'no-scope' {
  const action = view.actions.find(each => each.key === key)
  if (!action) return 'off'
  if (!action.allowed[actor]) return action.scopeReady ? 'off' : 'no-scope'
  return action.risk === 'destructive' && !view.destructive[actor] ? 'needs-switch' : 'on'
}
// stale: the revision or the proof is old; the section reads again (and the user decides again on what it shows).
export function grantFailure(message: string): { text: string, stale: boolean } {
  const code = message.match(/\bcomponent_[a-z_]+/)?.[0] ?? ''
  if (code === 'component_action_stale') return { text: 'As permissões mudaram desde que você abriu; li de novo. Confira e repita.', stale: true }
  if (code === 'component_document_changed' || code === 'component_not_found' || code === 'component_not_connected') return { text: 'O card recarregou ou trocou de versão; li de novo.', stale: true }
  if (code === 'component_action_scope_denied') return { text: SCOPE_MISSING, stale: true }
  if (code === 'component_action_unknown') return { text: 'Essa ação não existe mais neste manifesto; li de novo.', stale: true }
  return { text: 'A operação falhou; nada mudou.', stale: false }
}
// The HTTP method of an action, so a package cannot hide a DELETE behind a "write" label (review finding 1).
export const methodOf = (action: ActionGrantView['actions'][number]) => action.method
// W3 (decision 7): the factory preset, said for what this component asks for. Main's applyPreset grants storage, network,
// keys and links and the non destructive actions; dispatch and notes stay a decision of their own, on purpose.
type Label = (capability: string) => string
const inPreset = (capability: string) => capability === 'storage' || /^(http|open|secret):/.test(capability)
const proposes = (capability: string) => capability === 'dispatch' || capability === 'notes'
const apart = (capability: string) => !inPreset(capability) && !capability.startsWith('action:')
const listed = (names: string[]) => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' e ' + names[names.length - 1]
// null: the shortcut would grant nothing this component asks for, so it is not offered.
export function presetNote(grants: readonly ComponentGrant[], label: Label): string | null {
  const asked = grants.map(grant => grant.capability), given = asked.filter(inPreset), left = asked.filter(apart)
  if (!given.length) return null
  return `Permite ${listed(given.map(label))}.`
    + (asked.some(each => each.startsWith('action:')) ? ' Este card e os agentes ligados a ele passam a escrever sem perguntar; excluir continua pedindo.' : '')
    + (left.length ? ` Fica à parte, para você decidir na lista abaixo: ${listed(left.map(label))}.` : '')
    + (left.some(proposes) ? ' Mesmo permitido, cada envio ainda pede o seu OK na faixa sobre o card.' : '')
}
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
// after: the permissions as they are once the preset ran.
export function presetDone(result: ComponentPresetResult, after: readonly ComponentGrant[], label: Label) {
  const waiting = result.intended, actions = result.granted + waiting > 0
  const left = after.filter(grant => apart(grant.capability) && grant.decision === 'undecided').map(grant => label(grant.capability))
  return 'Pronto: ' + count(result.decisions.length, 'permissão', 'permissões') + (actions ? ' e ' + count(result.granted, 'ação liberada', 'ações liberadas') : '')
    + (waiting > 0 ? `; ${count(waiting, 'fica', 'ficam')} para quando você escolher o quadro no card.` : '.')
    + (left.length ? ` Falta você decidir abaixo: ${listed(left)}.` : '')
}
// The card's band: what was never decided. With only sending left, why the shortcut did not take it.
export function askText(grants: readonly ComponentGrant[], label: Label) {
  const open = grants.filter(grant => grant.decision === 'undecided').map(grant => grant.capability)
  return `Este componente ${open.length < grants.length ? 'ainda ' : ''}pede acesso a: ${open.map(label).join(', ')}.`
    + (open.length && open.every(proposes) ? ' É uma decisão à parte: mesmo permitido, cada envio pede o seu OK.' : '')
}
export function presetFailure(message: string) {
  if (/component_permission_denied/.test(message)) return 'Só componentes de fábrica num card aberto têm esse atalho; conceda item por item abaixo.'
  if (/component_document_changed|component_not_connected/.test(message)) return 'O card recarregou desde que o diálogo abriu; feche e abra de novo.'
  return 'A operação falhou; nada mudou.'
}
// Permitir tudo: every capability asked for, the actions apart with the label and method their manifest declares.
export function grantRows(grants: readonly ComponentGrant[], actions: ActionGrantView['actions']) {
  return {
    capabilities: grants.filter(grant => !grant.capability.startsWith('action:')),
    actions: grants.filter(grant => grant.capability.startsWith('action:')).map(grant => {
      const key = grant.capability.slice(7), action = actions.find(each => each.key === key)
      return { grant, label: action?.label ?? key, method: action?.method }
    })
  }
}
// Each one is saved on its own, so a failure midway keeps the ones before it.
export const allowAllFailure = (done: number, total: number, reason: string) => done ? `Só ${done} de ${total} permissões foram concedidas; confira a lista. ${reason.replace(/ nada mudou\.$/, ' o resto não mudou.')}` : reason
export const helpOpenFailure = (reason: string) => reason === 'url' ? 'O link de ajuda não é um endereço https válido.' : 'Não deu para abrir o link no navegador.'
