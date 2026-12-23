import { randomUUID } from 'node:crypto'
import { shellArgs } from '../shell-launch'
import { startupLauncher } from '../startup-launch'
import type { Core } from './core'

// Every PTY launch and the cards' startup commands (§6.1 §4).
export function createLaunches(core: Core) {
  const { store, state, links, registry, terminals, shellCwds } = core
  // The startup commands run with Enter, except under STCORE_NO_AUTORUN=1 (read once, here).
  const launchStartup = startupLauncher({ terminals, noAutorun: process.env.STCORE_NO_AUTORUN === '1' })
  // Workspaces Fechar is closing (A4): from its first step on, no launch of theirs starts.
  const closing = new Set<string>()
  // cwd: a Terminal card's effective cwd (§6.1 §1), the folder its shell starts in.
  async function launch(workspaceId: string, cwd: string): Promise<{ id: string }> {
    if (state.shuttingDown) throw new Error('O app está encerrando: nenhum terminal novo foi aberto')
    if (closing.has(workspaceId) || store.workspace(workspaceId).closed) throw new Error('Projeto fechado: abra-o de novo para iniciar terminais')
    // Registered before the spawn, so that an exit always finds it.
    const { id, generation } = registry.createTerminal(workspaceId, randomUUID())
    shellCwds.set(id, cwd)
    try {
      // Under the smoke, the shell does not touch the user's PowerShell history (shell-launch.ts).
      terminals.launch(workspaceId, cwd, { args: shellArgs({ isolated: process.env.STCORE_SHELL_ISOLATION === '1' }), id, generation })
    } catch (error) { registry.revoke(id); shellCwds.delete(id); throw error }
    links.publishLive()
    return { id }
  }
  return { launchStartup, closing, launch }
}
export type Launches = ReturnType<typeof createLaunches>
