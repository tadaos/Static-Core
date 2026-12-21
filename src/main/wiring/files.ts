import { app, dialog, session, shell } from 'electron'
import { join } from 'node:path'
import { FileAgentRequestPreviewInput, FileAgentRequestRef, FileAskAgentInput, FileCommentCreateInput, FileCommentDeleteInput, FileDropInput,
  FileOpenInput, FileProposalInput, FileRef, FileReserveViewInput, FileSavedCopyInput, FileViewBinding, FileViewCommandInput,
  fileCliError, type FileAgentTarget } from '../../../packages/protocol/file'
import { validateSelection } from '../files/paths'
import { FileRecords } from '../files/records'
import { FileCards } from '../files/service'
import { FileAgentReads } from '../files/agent-reads'
import { FileExtractor } from '../files/extractor'
import { FileJobs } from '../files/jobs'
import { FileSnapshots } from '../files/snapshots'
import { FileViews } from '../files/views'
import { FileProposals } from '../files/proposals'
import { FileAnchors } from '../files/anchors'
import { FileComments } from '../files/comments'
import { FileAgentRequests } from '../files/agent-requests'
import type { Dispatcher } from '../dispatcher'
import { WindowsFileCopy } from '../files/windows-copy'
import type { WebviewAttach } from '../webview-attach'
import type { Core } from './core'
import type { Launches } from './launches'
import { liveAgent } from './portal'

export function wireFiles(core: Core, launches: Launches, attach: WebviewAttach, dispatcher: Pick<Dispatcher, 'fileDispatch'>) {
  const { handle, store, window, state, links, requests, registry } = core
  const { closing } = launches
  const live = liveAgent(core, launches)
  const records = new FileRecords(store)
  const helper = new WindowsFileCopy()
  const snapshots = new FileSnapshots(join(app.getPath('userData'), 'file-snapshots'), helper, records.list())
  const extractor = new FileExtractor(join(__dirname, '../file-extractor'), (ref, hash, bytes) => snapshots.open(ref, hash, bytes))
  const jobs = new FileJobs(extractor)
  const send = (channel: string, value: unknown) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, value)
  }
  const requestChanged = ({ workspaceId, nodeId }: FileRef) => send('file:agent-request-changed', { workspaceId, nodeId })
  const cards = new FileCards({
    records, snapshots, helper,
    open: workspaceId => {
      if (state.shuttingDown || closing.has(workspaceId)) return false
      try { return !store.workspace(workspaceId).closed } catch { return false }
    },
    validate: (format, stage, signal) => extractor.validate({ format, bytes: stage.bytes }, signal, () => snapshots.openStage(stage)),
    changed: value => send('file:changed', value),
    requestChanged,
    revokeRevision: ref => { jobs.revoke(ref); views.revoke(ref, null); comments.revisionChanged(ref) },
    revoke: ref => { jobs.revoke(ref); views.revoke(ref) }
  })
  const views = new FileViews({
    attach, session: partition => session.fromPartition(partition, { cache: false }),
    assetRoot: join(__dirname, '../file-viewer'),
    snapshot: (ref, hash, id) => id ? proposals.snapshot(ref, hash, id) : cards.snapshot(ref, hash),
    open: (ref, hash, bytes, id) => id ? proposals.open(ref, hash, bytes) : snapshots.open(ref, hash, bytes),
    emit: value => send('file:view-event', value)
  })
  const proposals = new FileProposals({
    cards, snapshots, extractor,
    previewRoot: join(app.getPath('userData'), 'file-proposal-previews'),
    publishWindows: (...args) => helper.publish(...args),
    validateRequest: (...args) => agentRequests.validateResponse(...args),
    revokeView: (ref, id) => views.revoke(ref, id),
    grant: actor => {
      const agent = core.registry.get(actor.agentId)
      if (!agent.workRoot) return
      const node = store.workspace(actor.workspaceId).layout.nodes.find(node =>
        node.type === 'terminal' && node.data.sessionId === (agent.shellId ?? agent.id))
      return { root: agent.workRoot, author: { id: agent.id, name: node?.data.title ?? agent.provider } }
    }
  })
  const anchors = new FileAnchors(cards, jobs)
  const comments = new FileComments({
    db: store.db, anchors, state: ref => cards.state(ref),
    changed: value => send('file:comments-changed', value),
    requestChanged,
    validateRequest: (...args) => agentRequests.validateResponse(...args)
  })
  const targets = (ref: FileRef): FileAgentTarget[] => {
    cards.editing(ref)
    return store.workspace(ref.workspaceId).layout.nodes.flatMap(node => {
      // Contrato 6.7: an agent card linked to the File card is a target through its card session (engine-access.ts).
      if (node.type === 'agent') {
        const card = registry.engineSession(ref.workspaceId, node.id)
        return card && requests.connected(ref.nodeId, card.id) ? [{ nodeId: node.id, agentId: card.id, generation: card.generation, name: node.data.title }] : []
      }
      if (node.type !== 'terminal' || !node.data.sessionId) return []
      try {
        const agent = registry.agentForCard(node.data.sessionId)
        if (!agent || agent.providerChanged || (agent.provider === 'pwsh' && !agent.rawPreset) || !registry.invocationEligible(agent.id) ||
          !requests.connected(ref.nodeId, agent.id)) return []
        return [{ nodeId: node.id, agentId: agent.id, generation: agent.generation, name: node.data.title }]
      } catch { return [] }
    })
  }
  const agentRequests = new FileAgentRequests({
    requests, anchors, comments, targets, state: ref => cards.state(ref),
    title: ref => store.workspace(ref.workspaceId).layout.nodes.find(node => node.id === ref.nodeId)?.data.title ?? ref.nodeId,
    agentName: (workspaceId, nodeId) => store.workspace(workspaceId).layout.nodes.find(node =>
      node.id === nodeId && (node.type === 'terminal' || node.type === 'agent'))?.data.title ?? 'Agente',
    send: (input, body) => dispatcher.fileDispatch(input, body),
    engine: agentId => { try { return !!registry.get(agentId).engineNode } catch { return false } }
  })
  const stopRequestChanges = requests.watchBoundChanges((nodeId, workspaceId) => {
    const ref = { workspaceId, nodeId }
    if (cards.state(ref)) requestChanged(ref)
  })
  core.registry.onRevoke(id => proposals.revokeAgent(id))
  const reads = new FileAgentReads({
    nodes: workspaceId => store.workspace(workspaceId).layout.nodes.flatMap(node =>
      node.type === 'file' ? [{ nodeId: node.id, title: node.data.title }] : []),
    state: ref => cards.state(ref),
    revision: (ref, hash) => cards.extractRevision(ref, hash),
    live: actor => !state.shuttingDown && live(actor),
    connected: (agentId, nodeId) => requests.connected(agentId, nodeId),
    jobs,
    edit: (...args) => proposals.edit(...args),
    comment: (actor, ref, input, authorized) => {
      const agent = registry.get(actor.agentId)
      if (!registry.invocationEligible(agent.id) || (agent.provider === 'pwsh' && !agent.rawPreset))
        return fileCliError('file_unauthorized')
      const node = store.workspace(ref.workspaceId).layout.nodes.find(node => agent.engineNode ? node.type === 'agent' && node.id === agent.engineNode :
        node.type === 'terminal' && node.data.sessionId === (agent.shellId ?? agent.id))
      return comments.cli(ref, input, { kind: 'agent', id: agent.id, name: node?.data.title ?? agent.provider }, authorized)
    }
  })
  const pick = async (workspaceId: string, title: string) => {
    const result = await dialog.showOpenDialog(window, {
      title, defaultPath: store.workspace(workspaceId).cwd,
      properties: ['openFile', 'dontAddToRecent'],
      filters: [{ name: 'Arquivos compatíveis', extensions: ['pdf', 'txt', 'docx', 'pptx', 'xlsx', 'doc', 'ppt', 'docm', 'pptm', 'xls', 'xlsm', 'xlsb'] }]
    })
    const path = result.filePaths[0]
    return result.canceled || !path ? null : validateSelection(path)
  }
  const create = (input: FileOpenInput, source: Awaited<ReturnType<typeof validateSelection>>) => {
    const result = cards.create(input, source)
    links.componentCards(input.workspaceId)
    return result
  }
  handle('file:open', async raw => {
    const input = FileOpenInput.parse(raw)
    cards.requireWorkspace(input.workspaceId)
    const source = await pick(input.workspaceId, 'Abrir arquivo')
    return source ? create(input, source) : null
  })
  handle('file:open-dropped', async raw => {
    const { path, ...input } = FileDropInput.parse(raw)
    cards.requireWorkspace(input.workspaceId)
    return create(input, await validateSelection(path))
  })
  handle('file:state', raw => cards.state(FileRef.parse(raw)))
  handle('file:refresh', raw => cards.refresh(FileRef.parse(raw)))
  handle('file:locate', raw => {
    const ref = FileRef.parse(raw)
    return cards.locate(ref, () => pick(ref.workspaceId, 'Localizar arquivo'), async (name, match) => {
      const detail = match === 'different' ? 'O conteúdo é diferente da última revisão salva na prévia.'
        : match === 'unknown' ? 'Ainda não há uma revisão anterior para comparar.'
          : 'O conteúdo é igual ao da última revisão salva na prévia.'
      const result = await dialog.showMessageBox(window, {
        type: match === 'different' ? 'warning' : 'question',
        title: 'Localizar arquivo', message: 'Acompanhar “' + name + '” neste card?', detail,
        buttons: ['Cancelar', 'Usar este arquivo'], defaultId: 0, cancelId: 0, noLink: true
      })
      return result.response === 1
    })
  })
  handle('file:open-external', async raw => {
    const path = await cards.externalPath(FileRef.parse(raw))
    if (await shell.openPath(path)) throw new Error('file_shell_failed')
  })
  handle('file:show-in-folder', async raw => {
    const path = await cards.externalPath(FileRef.parse(raw))
    try { shell.showItemInFolder(path) } catch { throw new Error('file_shell_failed') }
  })
  handle('file:remove', async raw => {
    const ref = FileRef.parse(raw)
    proposals.revokeFiles(candidate => candidate.workspaceId === ref.workspaceId && candidate.nodeId === ref.nodeId)
    await cards.remove(ref)
    links.componentCards(ref.workspaceId)
  })
  handle('file:proposals', raw => {
    const ref = FileRef.parse(raw)
    cards.editing(ref)
    return cards.state(ref)?.proposals ?? []
  })
  handle('file:proposal-save', raw => proposals.save(FileProposalInput.parse(raw), async (defaultPath, format) => {
    const result = await dialog.showSaveDialog(window, {
      title: 'Salvar proposta como cópia', defaultPath,
      filters: [{ name: format.toUpperCase(), extensions: [format] }], properties: ['dontAddToRecent']
    })
    return result.canceled ? null : result.filePath ?? null
  }))
  handle('file:proposal-open', raw => proposals.openExternal(FileProposalInput.parse(raw), path => shell.openPath(path)))
  handle('file:proposal-discard', raw => proposals.discard(FileProposalInput.parse(raw)))
  handle('file:proposal-follow-copy', raw => proposals.follow(FileSavedCopyInput.parse(raw)))
  handle('file:comments', raw => comments.list(FileRef.parse(raw)))
  handle('file:comment-create', raw => {
    const { workspaceId, nodeId, ...input } = FileCommentCreateInput.parse(raw)
    const ref = { workspaceId, nodeId }
    return comments.add(ref, input, { kind: 'person' }, () => !!cards.state(ref))
  })
  handle('file:comment-delete', raw => {
    const { workspaceId, nodeId, id } = FileCommentDeleteInput.parse(raw)
    return comments.remove({ workspaceId, nodeId }, id)
  })
  handle('file:agent-targets', raw => targets(FileRef.parse(raw)))
  handle('file:agent-request-preview', raw => agentRequests.preview(FileAgentRequestPreviewInput.parse(raw)))
  handle('file:ask-agent', raw => agentRequests.send(FileAskAgentInput.parse(raw)))
  handle('file:agent-request-state', raw => agentRequests.state(FileAgentRequestRef.parse(raw)))
  handle('file:agent-requests', raw => agentRequests.list(FileRef.parse(raw)))
  handle('file:reserve-view', raw => views.reserve(FileReserveViewInput.parse(raw)))
  handle('file:release-view', raw => views.release(FileViewBinding.parse(raw)))
  handle('file:view-command', raw => views.command(FileViewCommandInput.parse(raw)))
  window.on('focus', () => cards.revalidate())
  for (const workspace of store.list()) if (!workspace.closed) cards.activate(workspace.id)
  return {
    reads,
    activate: (workspaceId: string) => cards.activate(workspaceId),
    deactivate: (workspaceId: string) => {
      proposals.revokeFiles(ref => ref.workspaceId === workspaceId)
      cards.deactivate(workspaceId)
    },
    async removeWorkspace(workspaceId: string) {
      const rows = records.list(workspaceId)
      proposals.revokeFiles(ref => ref.workspaceId === workspaceId)
      store.remove(workspaceId)
      await cards.cleanupWorkspace(workspaceId, rows)
    },
    close() { stopRequestChanges(); proposals.close(); jobs.close(); cards.close(); views.close() }
  }
}
export type FileWiring = ReturnType<typeof wireFiles>
