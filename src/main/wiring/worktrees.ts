import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { effectiveCwd, isDirectory } from '../presets'
import { Worktrees } from '../worktrees'
import type { Core } from './core'

const Text = z.string().trim().min(1).max(1024).regex(/^[^\p{Cc}\p{Cf}]*$/u)
const CreateSchema = z.object({ name: Text.max(80), base: Text.optional(), cwd: Text.optional() }).strict()

// Worktrees (contrato 6.8): the window's own IPC only; no component capability, pipe method or MCP tool leads here.
export function wireWorktrees({ store, registry, shellCwds, id, handle }: Core) {
  const worktrees = new Worktrees(() => store.list().flatMap(workspace => [
    { label: `projeto ${workspace.name}`, cwd: workspace.cwd },
    ...workspace.layout.nodes.filter(node => node.type === 'terminal' || node.type === 'agent').flatMap(node => {
      const label = `${node.data.title} (${workspace.name})`, session = node.data.sessionId
      // A running shell stays where it started, whatever the card's folder says now.
      const running = registry.list(workspace.id).some(each => each.id === session && each.active) ? shellCwds.get(session!) : undefined
      return [effectiveCwd(node.data.cwd, workspace.cwd), ...(running ? [running] : [])].map(cwd => ({ label, cwd }))
    })
  ]))
  const folder = (workspace: unknown, cwd: string | undefined) => {
    const root = store.workspace(id.parse(workspace)).cwd
    if (cwd && !(isAbsolute(cwd) && isDirectory(cwd))) throw new Error('A pasta precisa ser um caminho absoluto existente')
    return cwd ?? root
  }
  handle('worktree:inspect', (workspace, cwd) => worktrees.inspect(folder(workspace, Text.optional().parse(cwd))))
  handle('worktree:create', (workspace, input) => { const { cwd, ...rest } = CreateSchema.parse(input); return worktrees.create(folder(workspace, cwd), rest) })
  handle('worktree:list', workspace => worktrees.list(folder(workspace, undefined)))
  handle('worktree:remove', (workspace, target) => worktrees.remove(folder(workspace, undefined), Text.parse(target)))
}
