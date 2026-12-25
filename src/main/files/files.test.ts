import { createHash, randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, readdir, rename, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { FILE_MAX_BYTES, FileState, type XlsxDiff } from '../../../packages/protocol/file'
import { Store } from '../store'
import { removeTemp } from '../test-temp'
import { inspectLocal, localPath, selectedSource, validateSelection } from './paths'
import { FileRecords, reconcileFileCards } from './records'
import { FileCards } from './service'
import { FileSnapshots } from './snapshots'
import { WindowsFileCopy, type FileCopyHelper } from './windows-copy'
import { FileProposals } from './proposals'

// The real watch, recorded.
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, watch: vi.fn(actual.watch) }
})

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const fallback = () => ({ close: vi.fn(), run: vi.fn<FileCopyHelper['run']>().mockResolvedValue('unavailable') })

const fixture = () => fixtureWithHelper(fallback())

async function fixtureWithHelper<H extends FileCopyHelper>(helper: H) {
  const root = await mkdtemp(join(tmpdir(), 'stcore-files-'))
  const cache = join(root, 'cache'), store = new Store(':memory:')
  const workspace = store.create('P', root)
  const records = new FileRecords(store)
  const snapshots = new FileSnapshots(cache, helper, records.list())
  const changed = vi.fn(), revoke = vi.fn()
  const validate = vi.fn(async (_format: string, _stage: unknown, _signal: AbortSignal) => {})
  const cards = new FileCards({ records, snapshots, helper, changed, revoke, validate, open: id => !store.workspace(id).closed })
  const source = join(root, 'notas.txt')
  await writeFile(source, 'primeira versão')
  const create = (path = source) => {
    const result = cards.create({ workspaceId: workspace.id, position: { x: 1, y: 2 } }, selectedSource(path))
    return { ...result, ref: { workspaceId: workspace.id, nodeId: result.node.id } }
  }
  const dispose = async () => { cards.close(); store.close(); removeTemp(root) }
  return { store, workspace, records, source, root, cache, snapshots, cards, create, dispose, changed, revoke, helper, validate }
}

it('keeps main-owned nodes and removes their associations and edges despite delayed layout saves', async () => {
  const f = await fixture()
  try {
    const { store, workspace, records, cards } = f
    const base = store.workspace(workspace.id).layout
    const { node, ref } = f.create()
    await cards.refresh(ref)
    const saved = store.workspace(workspace.id).layout
    expect(reconcileFileCards(saved, base).nodes).toEqual(saved.nodes)
    const altered = { ...node, position: { x: 88, y: 20 }, type: 'portal', data: { title: 'stale', format: 'pdf', source_path: 'injected' } }
    const fake = { ...node, id: randomUUID() }
    const edge = { id: 'fake', source: node.id, target: fake.id }
    const next = reconcileFileCards(saved, { nodes: [altered, fake], edges: [edge] })
    expect(next.nodes).toEqual([{ ...node, position: altered.position }])
    expect(next.edges).toEqual([])
    store.saveLayout(workspace.id, next)
    expect(records.get(ref)).toMatchObject({ source_path: f.source, revision: hash('primeira versão') })
    await cards.remove(ref)
    expect(records.get(ref)).toBeUndefined()
    expect(reconcileFileCards(store.workspace(workspace.id).layout, saved).nodes).toEqual([])
    expect(await readdir(f.cache)).toEqual([])
    const second = f.create()
    await cards.refresh(second.ref)
    store.setClosed(workspace.id, true)
    cards.deactivate(workspace.id)
    const rows = records.list(workspace.id)
    store.remove(workspace.id)
    await cards.cleanupWorkspace(workspace.id, rows)
    expect(records.list()).toEqual([])
    expect(await readdir(f.cache)).toEqual([])
  } finally { await f.dispose() }
})

it('publishes a hash, detects changes in the parent directory and retains the last snapshot on failure', async () => {
  const f = await fixture()
  try {
    const { ref, state: initial } = f.create()
    expect(initial).toMatchObject({ status: 'capturing', revision: null })
    const first = FileState.parse(await f.cards.refresh(ref))
    expect(first).toMatchObject({ status: 'unverified', revision: { hash: hash('primeira versão'), verified: false } })
    const archived = first.revision!
    const published = await f.snapshots.open(ref, archived.hash, archived.bytes)
    try { expect(await published.readFile('utf8')).toBe('primeira versão') } finally { await published.close() }
    await writeFile(f.source, 'segunda versão')
    await vi.waitFor(() => expect(f.cards.state(ref)).toMatchObject({ status: 'changed', revision: archived }), { timeout: 3000 })
    f.helper.run.mockResolvedValueOnce('busy').mockResolvedValueOnce('busy').mockResolvedValueOnce('busy')
    expect(await f.cards.refresh(ref)).toMatchObject({ status: 'busy', revision: archived })
    const second = await f.cards.refresh(ref)
    expect(second).toMatchObject({ status: 'unverified', revision: { hash: hash('segunda versão') } })
    expect(second.seq).toBeGreaterThan(first.seq)
    expect(await readdir(f.cache)).toHaveLength(1)
    await rename(f.source, join(f.root, 'movido.txt'))
    f.cards.revalidate()
    await vi.waitFor(() => expect(f.cards.state(ref)).toMatchObject({ status: 'missing', revision: second.revision }))
    expect(await f.cards.refresh(ref)).toMatchObject({ status: 'missing', revision: second.revision })
    expect(f.revoke).toHaveBeenCalledWith(ref)
  } finally { await f.dispose() }
})

it('locates only after confirmation, changes format, and rejects a capture that finishes after closing', async () => {
  const f = await fixture()
  try {
    const { ref } = f.create()
    const first = await f.cards.refresh(ref)
    const other = join(f.root, 'outro.pdf')
    await writeFile(other, 'outra revisão')
    const pick = async () => selectedSource(other)
    const cancel = vi.fn(async () => false)
    expect(await f.cards.locate(ref, pick, cancel)).toBeNull()
    expect(cancel).toHaveBeenCalledWith('outro.pdf', 'different')
    expect(f.records.get(ref)).toMatchObject({ source_path: f.source, revision: first.revision?.hash })
    expect(await f.cards.locate(ref, pick, async () => true)).toMatchObject({ format: 'pdf', name: 'outro.pdf', revision: { hash: hash('outra revisão') } })
    expect(f.store.workspace(ref.workspaceId).layout.nodes[0].data).toEqual({ title: 'notas.txt', format: 'pdf' })
    const pending = f.cards.locate(ref, async () => selectedSource(f.source), async () => {
      f.store.setClosed(ref.workspaceId, true)
      f.cards.deactivate(ref.workspaceId)
      return true
    })
    await expect(pending).rejects.toThrow('file_not_found')
    expect(f.cards.state(ref)).toBeNull()
    expect(f.records.get(ref)?.source_path).toBe(other)
    expect(await readdir(f.cache)).toHaveLength(1)
  } finally { await f.dispose() }
})

it('validates Windows literals and ancestors, and rejects large input before copying', async () => {
  expect(localPath('D:/Dados/A.TXT', 'win32')).toBe('D:\\Dados\\A.TXT')
  for (const path of ['\\\\server\\share\\a.txt', '\\\\?\\C:\\a.txt', '\\\\.\\C:\\a.txt', 'C:a.txt', 'C:\\a.txt:stream',
    'C:\\a\\..\\a.txt', 'C:\\a.\\a.txt', 'C:\\COM¹.txt', 'C:\\con .pdf']) expect(() => localPath(path, 'win32')).toThrow('denied')
  const f = await fixture()
  try {
    const alias = join(f.root, 'alias')
    await symlink(f.root, alias, 'junction')
    await expect(inspectLocal(join(alias, 'notas.txt'))).rejects.toThrow('denied')
    await expect(validateSelection(join(alias, 'notas.txt'))).rejects.toThrow('file_invalid_path')
    await expect(validateSelection(join(f.root, 'missing.docx'))).rejects.toThrow('file_invalid_path')
    await expect(validateSelection(join(f.root, 'missing.xlsx'))).rejects.toThrow('file_invalid_path')
    await expect(validateSelection(join(f.root, 'not.csv'))).rejects.toThrow('file_unsupported')
    await truncate(f.source, FILE_MAX_BYTES + 1)
    const { ref } = f.create()
    expect(await f.cards.refresh(ref)).toMatchObject({ status: 'too_large', revision: null })
    expect(f.helper.run).not.toHaveBeenCalled()
  } finally { await f.dispose() }
})

it('gates Office revisions before preview and revokes a published revision replaced by protected content', async () => {
  const f = await fixture()
  try {
    const source = join(f.root, 'carta.DOCX')
    await writeFile(source, 'valid fixture')
    const { ref, state } = f.create(source)
    expect(state).toMatchObject({ format: 'docx', status: 'capturing', revision: null })
    const first = await f.cards.refresh(ref)
    expect(first.revision?.hash).toBe(hash('valid fixture'))
    expect(f.validate).toHaveBeenCalledWith('docx', expect.objectContaining({ hash: first.revision!.hash }), expect.any(AbortSignal))
    await writeFile(source, 'protected fixture')
    f.validate.mockRejectedValueOnce(new Error('file_protected_document'))
    expect(await f.cards.refresh(ref)).toMatchObject({ status: 'protected_document', revision: null })
    expect(f.cards.snapshot(ref, first.revision!.hash)).toBeUndefined()
    expect(await readdir(f.cache)).toEqual([])
    const legacy = join(f.root, 'legado.ppt')
    await writeFile(legacy, 'legacy fixture')
    expect(await f.cards.locate(ref, async () => validateSelection(legacy), async () => true))
      .toMatchObject({ name: 'legado.ppt', format: 'pptx', status: 'legacy_format', revision: null })
    expect(await f.cards.externalPath(ref)).toBe(legacy)
    expect(f.validate).toHaveBeenCalledTimes(2)
  } finally { await f.dispose() }
})

it('opens Excel formats and exposes a local application path for blocked formats and encrypted XLSX', async () => {
  const f = await fixture()
  try {
    const extensions = [{ ext: 'xls', status: 'legacy_format' }, { ext: 'xlsm', status: 'active_content' },
      { ext: 'xlsb', status: 'active_content' }, { ext: 'xlsx', status: 'password_required' }]
    f.validate.mockRejectedValueOnce(new Error('file_password_required'))
    for (const { ext, status } of extensions) {
      const source = join(f.root, 'planilha.' + ext)
      await writeFile(source, 'fixture')
      const selected = await validateSelection(source)
      expect(selected.format).toBe('xlsx')
      const { ref } = f.create(source)
      expect(await f.cards.refresh(ref)).toMatchObject({ format: 'xlsx', status, revision: null })
      expect(await f.cards.externalPath(ref)).toBe(source)
    }
    expect(f.validate).toHaveBeenCalledTimes(1)
  } finally { await f.dispose() }
})

it.runIf(process.platform === 'win32')('copies through the persistent Windows helper and refuses an open writer', async () => {
  const helper = new WindowsFileCopy()
  const root = await mkdtemp(join(tmpdir(), 'stcore-copy-'))
  const source = join(root, 'edição.txt'), target = join(root, 'cópia.stage')
  const signal = new AbortController().signal
  try {
    await writeFile(source, 'texto correto')
    expect(await helper.run(source, null, FILE_MAX_BYTES, signal)).toBe('ok')
    const writer = await open(source, 'r+')
    try { expect(await helper.run(source, target, FILE_MAX_BYTES, signal)).toBe('busy') }
    finally { await writer.close() }
    expect(await helper.run(source, target, FILE_MAX_BYTES, signal)).toBe('ok')
    const copy = await open(target, 'r')
    try { expect(await copy.readFile('utf8')).toBe('texto correto') }
    finally { await copy.close() }
  } finally { helper.close(); removeTemp(root) }
}, 20000)

it('stops watching a deleted folder, says once that the file is gone and watches again when the folder is back', async () => {
  const f = await fixture()
  try {
    const folder = join(f.root, 'pasta'), source = join(folder, 'notas.txt')
    await mkdir(folder)
    await writeFile(source, 'primeira versão')
    const { ref } = f.create(source)
    await f.cards.refresh(ref)
    const armed = () => vi.mocked(watch).mock.calls.flatMap(([path], index) => path === folder ? [vi.mocked(watch).mock.results[index].value as FSWatcher] : [])
    await vi.waitFor(() => expect(armed()).toHaveLength(1))
    const closed = vi.fn()
    armed()[0].on('close', closed)
    f.changed.mockClear()
    removeTemp(folder)
    await vi.waitFor(() => expect(f.cards.state(ref)).toMatchObject({ status: 'missing' }), { timeout: 3000 })
    await vi.waitFor(() => expect(closed).toHaveBeenCalled(), { timeout: 3000 })
    await delay(300)
    expect(f.changed).toHaveBeenCalledTimes(1)
    f.cards.revalidate()
    await delay(100)
    expect(armed()).toHaveLength(1)
    await mkdir(folder)
    await writeFile(source, 'segunda versão')
    f.cards.revalidate()
    await vi.waitFor(() => expect(armed()).toHaveLength(2))
    await vi.waitFor(() => expect(f.cards.state(ref)).toMatchObject({ status: 'changed' }), { timeout: 3000 })
    await rename(source, join(folder, 'outro.txt'))
    await vi.waitFor(() => expect(f.cards.state(ref)).toMatchObject({ status: 'missing' }), { timeout: 3000 })
  } finally { await f.dispose() }
}, 20000)

it('keeps a saved proposal across a source refresh, exports exclusively and follows the saved copy on request', async () => {
  const f = await fixtureWithHelper(new WindowsFileCopy())
  const revokeView = vi.fn()
  const proposals = new FileProposals({
    cards: f.cards, snapshots: f.snapshots, revokeView,
    previewRoot: join(f.root, 'previews'), publishWindows: f.helper.publish.bind(f.helper)
  })
  try {
    const { ref } = f.create()
    const initial = await f.cards.refresh(ref)
    const zone = Buffer.from('[ZoneTransfer]\r\nZoneId=3\r\n').toString('base64')
    // As a version that still created proposals left it: the snapshot beside the others, the row in the card.
    const proposed = join(f.root, 'proposta.txt')
    await writeFile(proposed, 'proposta pronta')
    const stage = await f.snapshots.capture(proposed, new AbortController().signal)
    await f.snapshots.install(ref, stage, 'proposal-')
    await f.snapshots.discard(stage)
    const xlsxDiff: XlsxDiff = { total: 0, truncated: false, changes: [] }
    f.cards.updateProposals(ref, [{ id: randomUUID(), hash: stage.hash, bytes: stage.bytes, format: 'txt', base: initial.revision!.hash,
      summary: 'Emenda', author: { id: randomUUID(), name: 'Terminal' }, zone, source: f.source, workId: randomUUID(), workFile: 'trabalho.txt', xlsxDiff }])
    await writeFile(f.source, 'nova versão')
    const proposal = (await f.cards.refresh(ref)).proposals![0]
    expect(proposal).toMatchObject({ base: initial.revision!.hash, stale: true, summary: 'Emenda', xlsxDiff })
    expect(proposal).not.toHaveProperty('source')
    const input = { ...ref, proposalId: proposal.id }
    expect(proposals.snapshot(ref, proposal.hash, input.proposalId)).toMatchObject({ format: 'txt' })
    const target = join(f.root, 'resultado.txt')
    await expect(proposals.save(input, async () => f.source)).rejects.toThrow('file_invalid_path')
    await writeFile(target, 'destino existente')
    await expect(proposals.save(input, async () => target)).rejects.toThrow('file_destination_exists')
    expect(await readFile(target, 'utf8')).toBe('destino existente')
    const output = join(f.root, 'salvo.txt')
    const saved = await proposals.save(input, async () => output)
    expect(saved?.name).toBe('salvo.txt')
    expect(await readFile(output, 'utf8')).toBe('proposta pronta')
    expect(await readFile(f.source, 'utf8')).toBe('nova versão')
    if (process.platform === 'win32') expect(await readFile(output + ':Zone.Identifier', 'utf8')).toBe('[ZoneTransfer]\r\nZoneId=3\r\n')
    const launch = vi.fn(async (path: string) => {
      expect(await readFile(path, 'utf8')).toBe('proposta pronta')
      if (process.platform === 'win32') expect(await readFile(path + ':Zone.Identifier', 'utf8')).toContain('ZoneId=3')
      return ''
    })
    for (let attempt = 0; attempt < 10; attempt++) await proposals.openExternal(input, launch)
    expect(launch).toHaveBeenCalledTimes(10)
    expect(await readFile(launch.mock.calls[0][0], 'utf8')).toBe('proposta pronta')
    f.cards.deactivate(ref.workspaceId)
    expect(f.cards.state(ref)?.proposals).toMatchObject([proposal])
    await proposals.follow({ ...ref, receipt: saved!.receipt })
    expect(f.records.get(ref)?.source_path).toBe(output)
    await proposals.discard(input)
    expect(revokeView).toHaveBeenCalledWith(ref, input.proposalId)
    expect(f.cards.state(ref)?.proposals).toEqual([])
  } finally {
    proposals.close()
    await f.dispose()
  }
}, 30000)