import { useEffect, useState } from 'react'
import type { ComponentProof } from '../../../packages/protocol'
import type { ActionGrantEdit, ActionGrantView } from '../../../packages/protocol/components'
import { api } from '../api'
import { ACTORS, methodOf, DESTRUCTIVE_NOTE, SCOPE_MISSING, actionState, batchKeys, grantFailure, hasDestructive, revokeKeys, type GrantActor } from './action-grants-view'

// v3 W2 (plano-trello-v3, decisions 1 and 2): Permissões → Agir sem perguntar. One column per actor (this card, the
// agents linked to it); per action a switch, "Permitir todas" for the non-destructive ones in one click, and a separate
// "Excluir sem perguntar" switch marked irreversible. Every edit carries the revision it was decided on; main refuses an
// old one and the section reads again.
export function ActionGrantsSection({ workspaceId, nodeId, proof, disabled }: { workspaceId: string; nodeId: string; proof: ComponentProof; disabled: boolean }) {
  const [view, setView] = useState<ActionGrantView | null>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const load = async () => {
    try { setView(await api.componentActionGrants(workspaceId, nodeId, proof)) } catch (error) { setView(null); setProblem(grantFailure(String(error instanceof Error ? error.message : error)).text) }
  }
  useEffect(() => { void load() }, [workspaceId, nodeId, proof.instance])
  if (!view) return problem ? <p className="modal-error" role="alert">{problem}</p> : null
  if (!view.actions.length) return null
  const edit = async (actor: GrantActor, allowed: boolean, change: ActionGrantEdit['change']) => {
    setBusy(true); setProblem('')
    try { setView(await api.componentActionGrantsEdit(workspaceId, nodeId, proof, { revision: view.revision, actor, allowed, change })) } catch (error) {
      const failure = grantFailure(String(error instanceof Error ? error.message : error))
      setProblem(failure.text)
      if (failure.stale) await load()
    } finally { setBusy(false) }
  }
  const off = disabled || busy
  return <section className="action-grants" aria-label="Agir sem perguntar">
    <h4 className="action-grants-title">Agir sem perguntar</h4>
    <p className="modal-note">Com a ação ligada, a escrita sai direto, sem a faixa de aprovação; o diário do card registra quem fez. Vale para esta versão do componente e para o quadro escolhido agora: trocar de quadro, de chave ou de versão desliga tudo.</p>
    <div className="action-grants-cols">
      {ACTORS.map(({ actor, label, hint }) => {
        const batch = batchKeys(view, actor), revoke = revokeKeys(view, actor)
        return <div className="action-grants-col" key={actor} role="group" aria-label={label}>
          <div className="action-grants-head"><strong>{label}</strong><small>{hint}</small></div>
          <div className="action-grants-batch">
            <button type="button" disabled={off || !batch.length} onClick={() => void edit(actor, true, { kind: 'actions', keys: batch })}>Permitir todas</button>
            <button type="button" disabled={off || !revoke.length} onClick={() => void edit(actor, false, { kind: 'actions', keys: revoke })}>Revogar todas</button>
          </div>
          {/* W5: 23 actions per column made the tab long; the list folds (Permitir todas stays above it). */}
          <details className="action-grants-more">
          <summary>Ações uma a uma ({view.actions.filter(action => action.allowed[actor]).length} de {view.actions.length} ligadas)</summary>
          <ul className="action-grants-list">
            {view.actions.map(action => {
              const state = actionState(view, action.key, actor), on = action.allowed[actor]
              return <li key={action.key} data-state={state} data-risk={action.risk}>
                <label>
                  <input type="checkbox" checked={on} disabled={off || !on && !action.scopeReady}
                    onChange={event => void edit(actor, event.target.checked, { kind: 'actions', keys: [action.key] })}/>
                  <span>{action.label} <code className="action-grants-method" data-method={methodOf(action)}>{methodOf(action) ?? '?'}</code>{action.risk === 'destructive' && <em className="action-grants-risk"> excluir</em>}</span>
                </label>
                {state === 'no-scope' && <small>{SCOPE_MISSING}</small>}
                {state === 'needs-switch' && <small>Ainda pede a faixa: ligue “Excluir sem perguntar”.</small>}
              </li>
            })}
          </ul>
          </details>
          {hasDestructive(view) && <label className="action-grants-danger">
            <input type="checkbox" checked={view.destructive[actor]} disabled={off}
              onChange={event => void edit(actor, event.target.checked, { kind: 'destructive' })}/>
            <span><strong>Excluir sem perguntar</strong><small>{DESTRUCTIVE_NOTE}</small></span>
          </label>}
        </div>
      })}
    </div>
    {problem && <p className="modal-error" role="alert">{problem}</p>}
  </section>
}
