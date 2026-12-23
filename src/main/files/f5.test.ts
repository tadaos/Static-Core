import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { FILE_CLI_BYTES, FILE_COMMENT_AUTHOR_LIMIT, FILE_COMMENT_AGENT_LIMIT, FileAskAgentInput, fileCliJson,
  type FileAnchor, type FileAgentRequestPreviewInput, type FileFormat, type FileRef, type FileState } from '../../../packages/protocol/file'
import { edgeConnections } from '../connections'
import { Dispatcher } from '../dispatcher'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { testAgent } from '../test-agent'
import { Store } from '../store'
import { FileAgentReads } from './agent-reads'
import { FileAgentRequests } from './agent-requests'
import { FileAnchors } from './anchors'
import { FileComments } from './comments'
import type { ExtractedText } from './extractor'
import type { FileJobs } from './jobs'
import { FileRecords } from './records'
import { emptyMirror, type EngineLink } from '../engine-client'

function fixture() {
  const store = new Store(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(store.db)
  const workspace = store.create('P', process.cwd())
  const workspaceId = workspace.id
  const records = new FileRecords(store)
  const position = { x: 0, y: 0 }
  const node = records.create({ workspaceId, position }, { source_path: 'secret-original.txt', format: 'txt' })
  const ref = { workspaceId, nodeId: node.id }
  const targetNode = { id: randomUUID(), type: 'agent' as const, schemaVersion: 1 as const, position, data: { title: 'Agente de teste' } }
  const otherNode = { ...targetNode, id: randomUUID(), data: { title: 'Outro agente' } }
  const target = testAgent(registry, workspaceId, targetNode.id), other = testAgent(registry, workspaceId, otherNode.id)
  const agentTarget = { nodeId: targetNode.id, agentId: target.id, generation: target.generation, name: targetNode.data.title }
  const layout = { nodes: [node, targetNode, otherNode], edges: [{ id: 'file-edge', source: targetNode.id, target: node.id }] }
  store.saveLayout(workspaceId, layout)
  requests.connections = edgeConnections(store, registry).connected
  const dispatcher = new Dispatcher(registry, requests, { names: () => [
    { nodeId: node.id, type: 'file', title: node.data.title },
    { nodeId: targetNode.id, type: 'agent', title: targetNode.data.title }
  ] })
  let hash = 'a'.repeat(64), generation = 1, format: FileFormat = 'txt'
  let document: ExtractedText = { units: ['linha 1', 'no começo, ação.'], bytes: 24, noText: false }
  const state = (asked: FileRef): FileState | null => records.get(asked)
    ? { ...asked, name: 'secret-original.txt', seq: 1, revision: { hash, bytes: 24, verified: true }, format, status: 'ready' }
    : null
  const revision = (asked: FileRef, revision: string) => state(asked) && revision === hash
    ? { ...asked, hash, generation, bytes: 24, format } : undefined
  const jobs = { read: vi.fn((): ReturnType<FileJobs['read']> => ({ document })) }
  const anchors = new FileAnchors({ state, extractRevision: revision }, jobs)
  const changed = vi.fn()
  const requestChanged = vi.fn()
  const stopWatching = requests.watchBoundChanges((nodeId, workspaceId) => requestChanged({ workspaceId, nodeId }))
  const comments = new FileComments({
    db: store.db, anchors, state, changed, requestChanged, validateRequest: (...args) => agentRequests.validateResponse(...args)
  })
  const agentRequests = new FileAgentRequests({
    requests, anchors, comments, state, title: () => 'Card de teste', agentName: () => agentTarget.name,
    targets: asked => requests.connected(asked.nodeId, target.id) ? [agentTarget] : [],
    send: (input, body) => dispatcher.fileDispatch(input, body)
  })
  const reads = new FileAgentReads({
    nodes: () => [{ nodeId: node.id, title: node.data.title }], state, revision, jobs,
    connected: requests.connected.bind(requests), live: actor => registry.get(actor.agentId).active,
    comment: (actor, ref, input, authorized) => comments.cli(ref, input, { kind: 'agent', id: actor.agentId, name: agentTarget.name }, authorized)
  })
  dispatcher.useFiles(reads)
  const anchor: FileAnchor = { unit: 'line', number: 2, offset: 11, quote: 'ação' }
  return { store, registry, requests, dispatcher, ref, node, records, target, other, agentTarget, changed, requestChanged, comments, agentRequests,
    anchor, hash, anchors, jobs,
    switchRevision: () => { hash = 'b'.repeat(64); generation++; comments.revisionChanged(ref) },
    setDocument: (next: ExtractedText, nextFormat: FileFormat) => { document = next; format = nextFormat },
    disconnect: () => store.saveLayout(workspaceId, { ...layout, edges: [] }),
    close: async () => { await dispatcher.close(); registry.close(); stopWatching(); store.close() }
  }
}

it('uses the authenticated agent and validates the exact quote before storing; stale annotations cascade with the card', async () => {
  const f = fixture()
  try {
    const input = { target: f.node.id, revision: f.hash, anchor: f.anchor, text: 'Minha anotação', id: randomUUID() }
    f.jobs.read.mockReturnValueOnce('processing')
    await expect(f.dispatcher.rpc(f.target, 'file.comment.add', input)).resolves.toMatchObject({ status: 'processing' })
    expect(f.comments.list(f.ref).comments).toEqual([])
    await expect(f.dispatcher.rpc(f.target, 'file.comment.add', { ...input, anchor: { ...f.anchor, quote: 'outra' } }))
      .resolves.toMatchObject({ error: 'file_invalid_anchor' })
    await expect(f.dispatcher.rpc(f.other, 'file.comment.add', input)).resolves.toMatchObject({ error: 'file_not_connected' })
    await expect(f.dispatcher.rpc(f.target, 'file.comment.add', { ...input, author: { kind: 'person' } }))
      .resolves.toMatchObject({ error: 'file_invalid_arguments' })
    const added = await f.dispatcher.rpc(f.target, 'file.comment.add', input)
    expect(added).toMatchObject({ ok: true, untrusted: true, comment: { id: input.id, author: { kind: 'agent', id: f.target.id }, stale: false } })
    await expect(f.dispatcher.rpc(f.target, 'file.comment.add', input)).resolves.toEqual(added)
    await expect(f.dispatcher.rpc(f.target, 'file.comment.add', { ...input, text: 'outro texto' })).resolves.toMatchObject({ error: 'file_comment_conflict' })
    const person = { ...input, id: randomUUID(), anchor: { unit: 'line' as const, number: 1, quote: 'linha' } }
    expect(f.comments.add(f.ref, person, { kind: 'person' }, () => true)).toMatchObject({ author: { kind: 'person' }, anchor: { offset: 0 } })
    const initial = f.comments.list(f.ref)
    expect(initial.comments).toHaveLength(2)
    f.comments.remove(f.ref, person.id)
    f.switchRevision()
    expect(f.comments.list(f.ref)).toMatchObject({ seq: expect.any(Number), comments: [{ id: input.id, stale: true }] })
    expect(f.changed.mock.lastCall?.[0].seq).toBeGreaterThan(initial.seq)
    await expect(f.dispatcher.rpc(f.target, 'file.comment.add', { ...input, id: randomUUID() }))
      .resolves.toMatchObject({ error: 'file_stale_revision' })
    const listed = await f.dispatcher.rpc(f.target, 'file.comment.list', { target: f.node.id })
    expect(listed).toMatchObject({ ok: true, untrusted: true, comments: [{ id: input.id }], next: null })
    expect(JSON.stringify(listed)).not.toContain('secret-original.txt')
    f.records.remove(f.ref)
    expect(f.store.db.prepare('SELECT * FROM file_comments').all()).toEqual([])
  } finally { await f.close() }
})

it('maps a DOCX preview paragraph across cells and bounds JSON even with escaped text', async () => {
  const f = fixture()
  try {
    f.setDocument({ units: ['uma célula', 'abc abc'], bytes: 16, noText: false, anchors: ['table:1/row:1/cell:1', 'p:1'] }, 'docx')
    const selection = { revision: f.hash, anchor: { unit: 'paragraph' as const, number: 1, path: 'p:1', quote: 'abc' } }
    expect(() => f.anchors.check(f.ref, selection, 'person', () => true)).toThrow('file_invalid_anchor')
    expect(f.anchors.check(f.ref, { ...selection, anchor: { ...selection.anchor, quote: 'abc abc' } }, 'person', () => true))
      .toEqual({ unit: 'paragraph', number: 2, path: 'p:1', quote: 'abc abc', offset: 0 })
    for (let index = 0; index < 20; index++) f.comments.add(f.ref, {
      ...selection, id: randomUUID(), text: '\u202e'.repeat(2000), anchor: { ...selection.anchor, quote: '' }
    }, { kind: 'person' }, () => true)
    const output = f.comments.cli(f.ref, {}, { kind: 'person' }, () => true)
    expect(output).toMatchObject({ ok: true, comments: expect.arrayContaining([expect.any(Object)]), next: expect.any(Number) })
    expect(Buffer.byteLength(fileCliJson(output))).toBeLessThanOrEqual(FILE_CLI_BYTES)
  } finally { await f.close() }
})

it('sends the previewed request to the agent card as an engine task, tracks its result, and refuses a revoked edge', async () => {
  const f = fixture()
  try {
    const { name: _name, ...target } = f.agentTarget
    const request: FileAgentRequestPreviewInput = { ...f.ref, target, requestId: randomUUID(), text: 'Revise a seleção.',
      selection: { revision: f.hash, anchor: f.anchor } }
    const preview = f.agentRequests.preview(request)
    if (preview.status !== 'ready') throw new Error('preview missing')
    expect(preview.body).toContain('Card de teste')
    expect(preview.body).toContain('"untrusted":true')
    expect(preview.body).toContain(f.anchor.quote)
    // It names the tools of the card's MCP server, not the CLI.
    expect(preview.body).toContain('file_comment_add')
    expect(preview.body).toContain(`request_id "${request.requestId}"`)
    expect(preview.body).not.toContain('stcore file')
    expect(FileAskAgentInput.safeParse(request).success).toBe(false)
    expect(() => f.agentRequests.send({ ...request, previewHash: '9'.repeat(64) })).toThrow('file_request_changed')
    // An engine that takes the task and settles it when told.
    const mirror = emptyMirror(), command = vi.fn(async () => ({ taskId: 7 }))
    mirror.agents.set(f.target.engineAgent!, { name: f.target.engineAgent!, adapter: 'claude', busy: false })
    let settle: Parameters<EngineLink['watchTask']>[1] = () => {}
    f.dispatcher.useEngine({ mirror, connected: true, connect: async () => true, command, watchTask: (_id, settled) => { settle = settled } })
    const input = { ...request, previewHash: preview.hash }
    expect(f.agentRequests.send(input)).toMatchObject({ status: 'queued', observation: false, proposal: false })
    expect(f.requests.get(input.requestId)).toMatchObject({ body: preview.body, origin: f.node.id, target: f.target.id })
    expect(JSON.parse(f.requests.get(input.requestId).target_binding!)).toMatchObject({ nodeId: target.nodeId, agentId: f.target.id })
    expect(f.agentRequests.send(input)).toMatchObject({ requestId: input.requestId })
    await vi.waitFor(() => expect(f.agentRequests.list(f.ref)).toMatchObject([{ requestId: input.requestId, status: 'working', createdAt: expect.any(Number), agent: 'Agente de teste' }]))
    expect(command).toHaveBeenCalledTimes(1)
    expect(f.requestChanged).toHaveBeenCalledWith(f.ref)
    expect(f.requests.fromOrigin(f.ref.nodeId, randomUUID())).toEqual([])
    expect(() => f.agentRequests.validateResponse(f.ref, f.other.id, input.requestId)).toThrow('file_request_not_found')
    await f.dispatcher.rpc(f.target, 'file.comment.add', { target: f.node.id, revision: f.hash, anchor: f.anchor,
      text: 'Concluído', requestId: input.requestId })
    settle({ id: 7, from: 'user', to: f.target.engineAgent!, messageId: 1, text: 'x', status: 'completed', createdAt: 1, delivered: true, result: 'Concluído' })
    expect(f.agentRequests.state(input)).toMatchObject({ status: 'replied', observation: true })
    f.disconnect()
    expect(f.agentRequests.list(f.ref)).toMatchObject([{ requestId: input.requestId, status: 'replied', observation: true }])
    expect(() => f.agentRequests.send({ ...input, requestId: randomUUID() })).toThrow('file_not_connected')
    expect(() => f.dispatcher.fileDispatch({ ...input, requestId: randomUUID() }, preview.body)).toThrow('file_not_connected')
  } finally { await f.close() }
})

it('fails a request when no engine runs, instead of leaving it waiting', async () => {
  const f = fixture()
  try {
    const { name: _name, ...target } = f.agentTarget, request: FileAgentRequestPreviewInput = { ...f.ref, target, requestId: randomUUID(), text: 'Revise.' }
    const preview = f.agentRequests.preview(request)
    if (preview.status !== 'ready') throw new Error('preview missing')
    f.agentRequests.send({ ...request, previewHash: preview.hash })
    await vi.waitFor(() => expect(f.requests.get(request.requestId)).toMatchObject({ outcome: 'failed', reason: 'engine_unavailable' }))
  } finally { await f.close() }
})

it('reserves the person’s observation quota when several agents fill their combined allowance', async () => {
  const f = fixture()
  try {
    const input = { revision: f.hash, anchor: f.anchor, text: 'Observação' }
    const add = (author: { kind: 'person' } | { kind: 'agent'; id: string; name: string }) =>
      f.comments.add(f.ref, { ...input, id: randomUUID() }, author, () => true)
    for (let count = 0; count < FILE_COMMENT_AGENT_LIMIT; count += FILE_COMMENT_AUTHOR_LIMIT) {
      const agent = { kind: 'agent' as const, id: randomUUID(), name: 'Original' }
      for (let each = 0; each < FILE_COMMENT_AUTHOR_LIMIT; each++) add(agent)
      expect(() => add({ ...agent, name: 'Renamed' })).toThrow('file_limit_exceeded')
    }
    expect(() => add({ kind: 'agent', name: 'Novo', id: randomUUID() })).toThrow('file_limit_exceeded')
    for (let each = 0; each < FILE_COMMENT_AUTHOR_LIMIT; each++) add({ kind: 'person' })
    expect(f.comments.list(f.ref).comments.filter(item => item.author.kind === 'person')).toHaveLength(FILE_COMMENT_AUTHOR_LIMIT)
  } finally { await f.close() }
})

it('accepts a revision-bound XLSX cell anchor with the row number and sheet name', async () => {
  const f = fixture()
  try {
    const cell = { cell: 'A1048576', formula: { kind: 'normal' as const, text: '1+1' }, savedValue: null,
      state: 'formula_without_cached_value' as const }
    f.setDocument({ units: [], bytes: 10, noText: false, sheets: [{
      info: { name: 'Dados!', dimension: 'A1048576', rows: 1048576, columns: 1 },
      cells: new Map([[cell.cell, cell]]), ordered: [{ row: 1048576, column: 1, cell }]
    }] }, 'xlsx')
    const anchor = { unit: 'cell' as const, number: 1048576, path: 'Dados!!A1048576', offset: 0, quote: '1+1' }
    const input = { target: f.node.id, revision: f.hash, anchor, text: 'Fórmula da última linha' }
    await expect(f.dispatcher.rpc(f.target, 'file.comment.add', input)).resolves.toMatchObject({ comment: { anchor } })
    await expect(f.dispatcher.rpc(f.target, 'file.comment.add', { ...input, anchor: { ...anchor, number: 1 } }))
      .resolves.toMatchObject({ error: 'file_invalid_anchor' })
    await expect(f.dispatcher.rpc(f.target, 'file.comment.add', { ...input, anchor: { ...anchor, path: 'Ausente!A1048576' } }))
      .resolves.toMatchObject({ error: 'file_invalid_anchor' })
  } finally { await f.close() }
})
