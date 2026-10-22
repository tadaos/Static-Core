// SessionStart may arrive before `invocation.started` (F1 contract), and an invocation's conversation is its card's
// (registry.lastAgent) only once it started. This calls back when started completes for an invocation SessionStart
// already confirmed that is still its shell's current one, so main persists the card's data then too.
import type { Invocations } from './invocations'
import type { ManagedSession, SessionRegistry } from './session-registry'

export function onConfirmedStart(invocations: Invocations, registry: SessionRegistry, confirmed: (shell: ManagedSession, agent: ManagedSession) => void) {
  const lifecycle = invocations.connection.bind(invocations)
  invocations.connection = () => {
    const connection = lifecycle()
    return { ...connection, rpc: async (shell, method, input) => {
      const result = await connection.rpc(shell, method, input)
      if (method === 'invocation.started') try {
        const agent = registry.activeInvocation(shell.id)
        if (agent?.providerConfirmed && agent.invocationState === 'running' && agent.id === (input as { invocationId?: unknown }).invocationId) confirmed(shell, agent)
      } catch {}
      return result
    } }
  }
}
