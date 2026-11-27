import { dialog } from 'electron'
import { basename, isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { LayoutSchema, WorkspaceNameSchema } from '../../../packages/protocol'
import { isDirectory } from '../presets'
import { keepComponentIdentity } from '../components/switch'
import { settleTitles } from '../card-data'
import { reconcileFileCards } from '../files/records'
import type { AutoResume } from '../auto-resume'
import type { Core } from './core'
import type { Launches } from './launches'
import type { Edges } from './portal'
import type { CardSync } from './card-sync'
import type { FileWiring } from './files'

// Workspaces (A4) and the layout saves; the live terminals by workspace (the sidebar's indicator).
export function wireWorkspaces(core: Core, launches: Launches, { interruptPortals }: Edges, cards: CardSync, autoResume: () => AutoResume, files?: FileWiring) {
  const { store, window, links, id, registry, terminals, handle } = core
  const { closing, launching } = launches
  // Every workspace, the closed ones too (the renderer's "Fechados" list).
  handle('workspace:list', () => store.list())
  // "Abrir projeto": a folder already a project (open, or closed: opened again) is that project, not a second one.
  handle('workspace:create', async () => {
    const result = await dialog.showOpenDialog(window, { title: 'Pasta do projeto', properties: ['openDirectory'] })
    if (result.canceled) return null
    const folder = result.filePaths[0], same = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() === resolve(folder).toLowerCase() : resolve(path) === resolve(folder)
    const known = store.list().find(workspace => same(workspace.cwd))
    if (!known) return store.create(basename(folder), folder)
    if (known.closed) { store.setClosed(known.id, false); files?.activate(known.id) }
    return store.workspace(known.id)
  })
  // A4: the workspace's name and cwd (its modal). The cwd is where its new terminals start (a card's own cwd wins);
  // running ones stay where they are.
  handle('workspace:update', (workspace, input) => {
    const workspaceId = id.parse(workspace), { name, cwd } = z.object({ name: WorkspaceNameSchema, cwd: z.string().trim().min(1).max(1024) }).strict().parse(input)
    if (!isAbsolute(cwd) || !isDirectory(cwd)) throw new Error('A pasta do projeto precisa ser um caminho absoluto existente')
    store.rename(workspaceId, name); store.setCwd(workspaceId, cwd)
    links.componentEvent(workspaceId, 'workspace')
    return store.workspace(workspaceId)
  })
  handle('workspace:pick-folder', async (workspace) => {
    const result = await dialog.showOpenDialog(window, { title: 'Pasta do projeto', defaultPath: store.workspace(id.parse(workspace)).cwd, properties: ['openDirectory'] })
    return result.canceled ? null : result.filePaths[0]
  })
  // Fechar: its boot items stop, its terminals end (with their agents), and it leaves the sidebar; nothing is deleted
  // (uncertain requests stay until Remover).
  // The gate comes before the first await: a launch already preparing is refused before it spawns (or spawned and is
  // stopped here). A stop only asks; the workspace closes once every terminal of it was seen ending (its exit revokes
  // the session), else Fechar fails and the workspace stays open with what still runs.
  handle('workspace:close', async workspace => {
    const workspaceId = id.parse(workspace), { layout } = store.workspace(workspaceId)
    if (closing.has(workspaceId)) throw new Error('Este projeto já está sendo fechado')
    closing.add(workspaceId)
    try {
      interruptPortals(workspaceId)
      for (const node of layout.nodes) await autoResume().cancel(workspaceId, node.id)
      await Promise.allSettled([...launching].filter(([, owner]) => owner === workspaceId).map(([started]) => started))
      const running = () => registry.list(workspaceId).filter(session => session.active && !session.shellId)
      await Promise.allSettled(running().map(session => terminals.stop(session.id)))
      for (const until = Date.now() + 5000; running().length && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 100))
      const left = running().length
      if (left) throw new Error(`${left === 1 ? '1 terminal não encerrou' : `${left} terminais não encerraram`}: o projeto continua aberto; tente Fechar de novo`)
      store.setClosed(workspaceId, true)
      files?.deactivate(workspaceId)
      links.componentEvent(workspaceId, 'workspace')
    } finally { closing.delete(workspaceId); publishLive() }
  })
  handle('workspace:reopen', workspace => {
    const workspaceId = id.parse(workspace)
    store.setClosed(workspaceId, false)
    files?.activate(workspaceId)
    return store.workspace(workspaceId)
  })
  // Remover: only a closed workspace, confirmed by typing its name.
  handle('workspace:remove', async (workspace, typed) => {
    const workspaceId = id.parse(workspace), { name, closed } = store.workspace(workspaceId)
    if (!closed) throw new Error('Feche o projeto antes de removê-lo')
    if (z.string().parse(typed).trim() !== name) throw new Error('Digite o nome do projeto para confirmar')
    interruptPortals(workspaceId)
    if (files) await files.removeWorkspace(workspaceId)
    else store.remove(workspaceId)
    links.componentEvent(workspaceId, 'workspace')
  })
  // Live terminals by workspace (the sidebar's indicator), sent when a terminal starts or ends.
  handle('workspace:live', () => liveCounts())
  function liveCounts() { return Object.fromEntries(store.list().map(workspace => [workspace.id, registry.list(workspace.id).filter(session => session.active && !session.shellId).length])) }
  // A terminal starting or ending also changes what a component sees of the project's agents.
  function publishLive() {
    if (!window.isDestroyed()) window.webContents.send('workspace:live', liveCounts())
    for (const workspace of store.list()) links.componentEvent(workspace.id, 'agents')
  }
  links.publishLive = publishLive
  // Nodes main created (terminal:create) that the renderer has not saved yet: it learns them when the call returns,
  // so a save it sent before that (even one crossing the reply) does not remove them.
  const creating = new Map<string, Set<string>>()
  handle('layout:save', (workspace, layout) => {
    // C1: a component card's identity is main's (component:switch); a save crossing a switch keeps the switched one.
    const workspaceId = id.parse(workspace), saved = store.workspace(workspaceId).layout, parsed = keepComponentIdentity(saved, LayoutSchema.parse(layout)), pending = creating.get(workspaceId)
    const sent = new Map(parsed.nodes.map(node => [node.id, node.data.title as unknown]))
    if (pending?.size) for (const node of saved.nodes) {
      if (!pending.has(node.id)) continue
      if (parsed.nodes.some(other => other.id === node.id)) pending.delete(node.id)
      else parsed.nodes.push(node)
    }
    const final = reconcileFileCards(saved, core.noteCards.reconcile(workspaceId, parsed))
    // The title is main's (plano-nomes-unicos): a saved node keeps its own, a new one is made unique.
    const titles = settleTitles(final, saved, sent)
    const canonical = store.saveLayout(workspaceId, cards.withProviderIds(workspaceId, final))
    // Card names are part of a component's agents; a move, a resize or an edge is not (componentCards compares).
    links.componentCards(workspaceId)
    // The grid as saved (reconciled with main's cards) and whether the one sent was accepted: the renderer settles on it.
    return { titles, grid: canonical.grid, gridAccepted: canonical.gridAccepted }
  })
  return { creating }
}
