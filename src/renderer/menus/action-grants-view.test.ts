import { describe, expect, it } from 'vitest'
import type { ActionGrantView } from '../../../packages/protocol/components'
import { allowAllFailure, askText, grantRows, methodOf, presetDone, presetFailure, presetNote, actionState, batchKeys, grantFailure, hasDestructive, revokeKeys } from './action-grants-view'

const label = (capability: string) => ({ storage: 'Armazenamento', dispatch: 'Entregar a agentes', notes: 'Anexar a notas' })[capability] ?? capability
const grants = (allowed: string[], undecided: string[]) => [...allowed.map(capability => ({ capability, decision: 'allowed' as const })), ...undecided.map(capability => ({ capability, decision: 'undecided' as const }))]
const flags = (component: boolean, agent: boolean) => ({ component, agent })
const view = (): ActionGrantView => ({
  revision: 'a'.repeat(64), destructive: flags(false, true),
  actions: [
    { key: 'rename', label: 'Renomear', method: 'PUT', risk: 'write', scopeReady: true, allowed: flags(true, false) },
    { key: 'move', label: 'Mover', method: 'PUT', risk: 'write', scopeReady: true, allowed: flags(false, false) },
    { key: 'create', label: 'Criar', method: 'POST', risk: 'write', scopeReady: false, allowed: flags(false, false) },
    { key: 'delete', label: 'Excluir', method: 'DELETE', risk: 'destructive', scopeReady: true, allowed: flags(true, true) }
  ]
})

describe('Agir sem perguntar (v3 W2)', () => {
  it('Permitir todas takes only the non-destructive actions with a ready scope that are off', () => {
    expect(batchKeys(view(), 'component')).toEqual(['move'])
    expect(batchKeys(view(), 'agent')).toEqual(['rename', 'move'])
  })
  it('Revogar todas takes every action on, destructive included', () => {
    expect(revokeKeys(view(), 'component')).toEqual(['rename', 'delete'])
  })
  it('a destructive action needs the switch; a missing scope says so', () => {
    expect(actionState(view(), 'delete', 'component')).toBe('needs-switch')
    expect(actionState(view(), 'delete', 'agent')).toBe('on')
    expect(actionState(view(), 'create', 'agent')).toBe('no-scope')
    expect(actionState(view(), 'move', 'agent')).toBe('off')
    expect(actionState(view(), 'nada', 'agent')).toBe('off')
    expect(hasDestructive(view())).toBe(true)
  })
  it('an old revision or proof reads again; anything else does not', () => {
    expect(grantFailure("Error invoking remote method 'x': Error: component_action_stale")).toMatchObject({ stale: true })
    expect(grantFailure('component_document_changed').stale).toBe(true)
    expect(grantFailure('boom')).toEqual({ text: 'A operação falhou; nada mudou.', stale: false })
  })
  it('Permitir tudo lists every capability, the actions with their label and method, and says how far a failure went', () => {
    const grants = [{ capability: 'storage', decision: 'allowed' as const }, { capability: 'action:delete', decision: 'denied' as const }, { capability: 'action:nova', decision: 'undecided' as const }]
    expect(grantRows(grants, view().actions)).toEqual({ capabilities: [grants[0]], actions: [{ grant: grants[1], label: 'Excluir', method: 'DELETE' }, { grant: grants[2], label: 'nova', method: undefined }] })
    expect(allowAllFailure(0, 3, 'A operação falhou; nada mudou.')).toBe('A operação falhou; nada mudou.')
    expect(allowAllFailure(2, 3, 'A operação falhou; nada mudou.')).toBe('Só 2 de 3 permissões foram concedidas; confira a lista. A operação falhou; o resto não mudou.')
  })
  it('W3: the preset says what it did and why it was refused; the method is shown', () => {
    expect(methodOf(view().actions[3])).toBe('DELETE')
    // intended is what still waits for its scope, apart from granted (action-grants.ts intend).
    expect(presetDone({ decisions: ['a', 'b'], intended: 2, granted: 4, grants: view() }, [], label)).toBe('Pronto: 2 permissões e 4 ações liberadas; 2 ficam para quando você escolher o quadro no card.')
    expect(presetDone({ decisions: ['storage'], intended: 0, granted: 1, grants: view() }, [], label)).toBe('Pronto: 1 permissão e 1 ação liberada.')
    expect(presetDone({ decisions: ['storage'], intended: 0, granted: 0, grants: view() }, grants(['storage'], ['dispatch']), label)).toBe('Pronto: 1 permissão. Falta você decidir abaixo: Entregar a agentes.')
    expect(presetFailure('component_permission_denied')).toContain('fábrica')
  })
  it('the preset note says what this component asks for and what stays apart; nothing to grant, no shortcut', () => {
    expect(presetNote(grants([], ['storage', 'dispatch']), label)).toBe('Permite Armazenamento. Fica à parte, para você decidir na lista abaixo: Entregar a agentes. Mesmo permitido, cada envio ainda pede o seu OK na faixa sobre o card.')
    const trello = presetNote(grants([], ['storage', 'dispatch', 'notes', 'http:https://api.trello.com', 'secret:trello', 'action:create']), label)!
    expect(trello).toContain('Permite Armazenamento, http:https://api.trello.com e secret:trello.')
    expect(trello).toContain('escrever sem perguntar; excluir continua pedindo')
    expect(trello).not.toContain('action:create')
    expect(presetNote(grants([], ['usage']), label)).toBeNull()
  })
  it('the band lists what was never decided and, with only sending left, says why', () => {
    expect(askText(grants([], ['storage', 'dispatch']), label)).toBe('Este componente pede acesso a: Armazenamento, Entregar a agentes.')
    expect(askText(grants(['storage'], ['dispatch']), label)).toBe('Este componente ainda pede acesso a: Entregar a agentes. É uma decisão à parte: mesmo permitido, cada envio pede o seu OK.')
  })
})
