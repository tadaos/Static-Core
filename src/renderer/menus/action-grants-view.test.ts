import { describe, expect, it } from 'vitest'
import type { ActionGrantView } from '../../../packages/protocol/components'
import { allowAllFailure, grantRows, methodOf, presetDone, presetFailure, actionState, batchKeys, grantFailure, hasDestructive, revokeKeys } from './action-grants-view'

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
    expect(presetDone({ decisions: ['a', 'b'], intended: 6, granted: 4, grants: view() })).toBe('Pronto: 2 permissões e 4 ações liberadas; 2 ficam para quando você escolher o quadro no card.')
    expect(presetDone({ decisions: [], intended: 0, granted: 0, grants: view() })).toBe('Pronto: 0 permissões e 0 ações liberadas.')
    expect(presetFailure('component_permission_denied')).toContain('fábrica')
  })
})
