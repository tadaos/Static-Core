import { describe, expect, it } from 'vitest'
import { edgeLabel } from './edge-label'
import type { EdgeStatus } from '../../packages/protocol'

const ORIGIN = '0199a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a2b', TARGET = '7d1c5a52-3f0e-4a8e-9a0c-2b3c4d5e6f70'
const status = (over: Partial<EdgeStatus>): EdgeStatus => ({ granted: [], allowed: ['ask'], problem: null, binding: null, ...over })

describe('edge label by the current binding (L4.4 F3)', () => {
  it('shows grants only with a binding, naming its concrete ends', () => {
    expect(edgeLabel(status({ granted: ['read-note', 'edit-note'], binding: { originId: ORIGIN, targetId: TARGET } }), ['read-note', 'edit-note']))
      .toEqual({ text: 'Ler a nota · Editar a nota', title: 'Concedida a 0199a1b2 → 7d1c5a52 (identidades atuais)', granted: true })
    // A grant left without a binding is not shown as in effect.
    expect(edgeLabel(status({ granted: ['ask'] }), ['ask'])).toMatchObject({ text: 'Requer nova autorização', granted: false })
  })
  it('a Terminal with no agent waits for one; ended ends need authorization; nothing remembered, nothing granted', () => {
    expect(edgeLabel(status({ allowed: [], problem: 'Shell comum não recebe pedidos' }), ['ask'])).toMatchObject({ text: 'Aguardando agente no destino', granted: false })
    expect(edgeLabel(status({ allowed: [], problem: 'Sessão de destino encerrada' }), ['ask'])).toEqual({ text: 'Requer nova autorização', title: 'Sessão de destino encerrada', granted: false })
    expect(edgeLabel(undefined, [])).toEqual({ text: 'Sem permissões', granted: false })
  })
  it('a Portal edge not granted now asks for confirmation; granted, it names the capability', () => {
    expect(edgeLabel(status({ allowed: ['portal'] }), ['portal'])).toMatchObject({ text: 'Requer confirmação', granted: false })
    expect(edgeLabel(status({ allowed: ['portal'], granted: ['portal'], binding: { originId: ORIGIN, targetId: TARGET } }), ['portal'])).toMatchObject({ text: 'Dirigir o Portal', granted: true })
  })
})
