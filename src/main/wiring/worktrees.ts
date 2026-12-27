import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { effectiveCwd, isDirectory } from '../terminal-options'
import { Worktrees, insideFolder } from '../worktrees'
import { agentHolds, type EngineLink } from '../engine-client'
import type { Core } from './core'

const Text = z.string().trim().min(1).max(1024).regex(/^[^\p{Cc}\p{Cf}]*$/u)
const CreateSchema = z.object({ name: Text.max(80), base: Text.optional(), cwd: Text.optional() }).strict()

// Worktrees (contrato 6.8): the window's own IPC only; no component capability, pipe method or MCP tool leads here.
export function wireWorktrees({ store, conversations, registry, shellCwds, id, handle }: Core, engine: EngineLink) {
  const worktrees = new Worktrees(() => store.list().flatMap(workspace => [
    { label: `projeto ${workspace.name}`, cwd: workspace.cwd },
    // Every conversation on a card; one on none (contrato 6.10) only while its agent has a process or something to do,
    // now or later (agentHolds).
    ...conversations.list(workspace.id).flatMap(each => {
      const card = workspace.layout.nodes.find(node => node.id === each.nodeId)
      return card || agentHolds(engine.mirror, each.engineAgent) ? [{ label: `${card?.data.title ?? `conversa sem card “${each.title ?? 'sem título'}”`} (${workspace.name})`, cwd: effectiveCwd(each.cwd, workspace.cwd) }] : []
    }),
    ...workspace.layout.nodes.filter(node => node.type === 'terminal').flatMap(node => {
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
  handle('worktree:remove', async (workspace, target) => {
    const root = folder(workspace, undefined), path = Text.parse(target)
    // What a conversation without a card still has to do is known only by the engine, which may not run yet.
    // Only those that work inside this folder: the others, of this repository or another, have no say.
    const own = conversations.list().filter(each => each.nodeId === null && each.cwd), inside = await Promise.all(own.map(each => insideFolder(path, each.cwd!)))
    const loose = own.filter((_, index) => inside[index])
    if (loose.length && !await engine.connect(true).catch(() => false)) {
      const projects = new Map(store.list().map(each => [each.id, each.closed ? `${each.name}, fechado` : each.name]))
      const names = loose.map(each => `“${each.title ?? 'Conversa sem título'}” (projeto ${projects.get(each.workspaceId)})`)
      throw new Error(`O motor de agentes não respondeu, e sem ele não dá para saber se ainda usa esta pasta: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` e mais ${names.length - 5}` : ''}. Tente de novo, ou apague a conversa em Histórico, no projeto dela.`)
    }
    return worktrees.remove(root, path)
  })
}
