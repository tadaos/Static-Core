import type { LaunchBaseline } from './delivery/host'
import type { PrepareInvocation } from './invocations'
import type { Inspection } from './terminals'

// The shell prompt an agent started from (§6.2): delivery stops once the shell shows a prompt again (the agent left).
// Taken from its shell's PTY right before the launch goes back to the CLI (an agent typed in a Terminal card); a
// legacy direct card's PTY has no shell, so no prompt before the agent runs. Dropped when the agent is revoked.
// None: delivery stays off.
export function launchBaselines(terminals: { inspect(id: string): Promise<Inspection> }) {
  const baselines = new Map<string, LaunchBaseline>()
  const take = async (agentId: string, ptyId: string, generation: number) => {
    const { promptRevision, promptSeq, generation: current, exited } = await terminals.inspect(ptyId)
    if (exited || current !== generation) throw new Error('shell_ending: preparation cancelled')
    baselines.set(agentId, { promptRevision, promptSeq })
  }
  return {
    preparer: (prepare: PrepareInvocation): PrepareInvocation => async context => {
      const prepared = await prepare(context)
      try { await take(context.invocation.id, context.shell.id, context.shell.generation) }
      catch (error) { prepared.release(); throw error }
      return prepared
    },
    direct: (sessionId: string) => { baselines.set(sessionId, { promptRevision: 0, promptSeq: 0 }) },
    get: (agentId: string): LaunchBaseline | undefined => baselines.get(agentId),
    forget: (agentId: string) => { baselines.delete(agentId) }
  }
}
