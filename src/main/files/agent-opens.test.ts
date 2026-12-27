import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { FILE_MAX_BYTES, FILE_OPEN_CARDS, FILE_OPENS_PER_MINUTE, type FileCliResult } from '../../../packages/protocol/file'
import { edgeConnections } from '../connections'
import { Dispatcher } from '../dispatcher'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { Store } from '../store'
import { testAgent } from '../test-agent'
import { removeTemp } from '../test-temp'
import { FileAgentOpens } from './agent-opens'
import { agentSelection, validateSelection, within } from './paths'
import { FileRecords } from './records'
import { FileCards } from './service'
import { FileSnapshots } from './snapshots'

const cleanup: (() => void)[] = []
afterEach(() => { for (const each of cleanup.splice(0).reverse()) each() })
const agentNode = (id: string, title: string, x: number) => ({ id, type: 'agent', schemaVersion: 1 as const, position: { x, y: 50 }, width: 440, height: 480, data: { title } })

// Project W with the agent cards "Ana" and "Bia"; beside its folder, a worktree of the conversations and a folder of neither.
function setup() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'stcore-file-open-')))
  const project = join(base, 'project'), worktree = join(base, 'worktree'), outside = join(base, 'project-2')
  for (const folder of [project, worktree, outside, join(project, 'docs')]) mkdirSync(folder)
  for (const file of [join(project, 'docs', 'ata.txt'), join(project, 'notas.txt'), join(worktree, 'plano.txt'), join(outside, 'segredo.txt')]) writeFileSync(file, 'x')
  const store = new Store(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(store.db)
  const W = store.create('w', project).id, ANA = randomUUID(), BIA = randomUUID()
  store.saveLayout(W, { nodes: [agentNode(ANA, 'Ana', 0), agentNode(BIA, 'Bia', 5000)], edges: [] })
  const ana = testAgent(registry, W, ANA), bia = testAgent(registry, W, BIA)
  requests.connections = edgeConnections(store, registry).connected
  const helper = { close: vi.fn(), run: vi.fn().mockResolvedValue('unavailable') }
  const records = new FileRecords(store), snapshots = new FileSnapshots(join(base, 'cache'), helper, [])
  const cards = new FileCards({ records, snapshots, helper, changed: vi.fn(), revoke: vi.fn(), validate: async () => {}, open: id => !store.workspace(id).closed })
  const status = { live: true }, clock = { now: 1_000_000 }, announced = vi.fn()
  store.onNoteCard(announced)
  const dispatcher = new Dispatcher(registry, requests)
  dispatcher.useFileOpens(new FileAgentOpens({ store, registry, requests, records, cards, live: () => status.live, folder: () => worktree, now: () => clock.now }))
  cleanup.push(() => { cards.close(); registry.close(); store.close(); removeTemp(base) })
  const open = (path: unknown, agent = ana) => dispatcher.rpc(agent, 'file.open', { path }) as Promise<FileCliResult>
  const opened = async (path: string, agent = ana) => {
    const result = await open(path, agent)
    if (!('created' in result)) throw new Error(JSON.stringify(result))
    return result
  }
  return { base, project, worktree, outside, store, registry, cards, status, clock, announced, dispatcher, open, opened, ana, bia, W, ANA, BIA, layout: () => store.workspace(W).layout }
}

it('puts a file of the project or of the worktree in a File card beside the agent card and linked to it', async () => {
  const t = setup()
  const made = await t.opened(join(t.project, 'docs', 'ata.txt'))
  expect(made).toMatchObject({ created: true, untrusted: true, file: { title: 'ata.txt', format: 'txt' } })
  // No path in the answer.
  expect(JSON.stringify(made)).not.toContain('project')
  const node = t.layout().nodes.find(each => each.id === made.file.nodeId)!, [edge] = t.layout().edges
  expect(node).toMatchObject({ type: 'file', position: { x: 480, y: 50 }, data: { title: 'ata.txt', format: 'txt' } })
  expect(edge).toMatchObject({ source: t.ANA, target: node.id })
  expect(t.announced).toHaveBeenCalledWith({ workspaceId: t.W, added: { node: expect.objectContaining({ id: node.id }), edges: [edge] } })
  // A relative path starts at the folder of the conversation; the next card goes below the first.
  const second = await t.opened('plano.txt')
  expect(t.layout().nodes.find(each => each.id === second.file.nodeId)!.position).toEqual({ x: 480, y: 50 + 560 + 40 })
  expect((await t.cards.refresh({ workspaceId: t.W, nodeId: second.file.nodeId })).revision).not.toBeNull()
})

it('refuses what is outside the folders of the work, without saying whether it exists', async () => {
  const t = setup()
  symlinkSync(t.outside, join(t.project, 'link'), 'junction')
  const before = t.layout()
  const outside = [join(t.outside, 'segredo.txt'), join(t.outside, 'nada.txt'), '../project-2/segredo.txt', join(t.project, 'docs', '..', '..', 'project-2', 'segredo.txt'), join(t.project, 'link', 'segredo.txt')]
  for (const path of outside) {
    const result = await t.open(path)
    expect(result, path).toMatchObject({ ok: false, error: 'file_outside_project', hint: expect.stringContaining('project folder') })
    expect(JSON.stringify(result)).not.toContain('project-2')
  }
  expect(await t.open('nada.txt')).toMatchObject({ error: 'file_path_not_found' })
  for (const path of ['a\0b.txt', ...(process.platform === 'win32' ? ['\\\\server\\share\\a.txt', '//server/share/a.txt', '\\\\?\\C:\\a.txt', 'plano.txt:x', 'NUL.txt'] : [])])
    expect(await t.open(path), path).toMatchObject({ error: 'file_invalid_path' })
  expect(t.layout()).toEqual(before)
})

it('tells a folder from its sibling that differs only by case', async () => {
  const path = (...names: string[]) => [process.platform === 'win32' ? 'C:' : '', ...names].join(sep)
  expect(within(path('p', 'Docs'), path('p', 'Docs', 'a.txt'))).toBe(true)
  for (const other of [path('p', 'docs', 'a.txt'), path('p', 'Docs-2', 'a.txt'), path('p')]) expect(within(path('p', 'Docs'), other), other).toBe(false)
  if (process.platform !== 'win32') return
  const t = setup()
  // The way typed may differ in case; the real path decides.
  expect(await t.opened(join(t.project, 'DOCS', 'ATA.TXT'))).toMatchObject({ created: true, file: { title: 'ata.txt' } })
  // A real case-sensitive folder, where this Windows lets one be made.
  const base = join(t.base, 'sensivel')
  mkdirSync(base)
  try { execFileSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', base, 'enable'], { stdio: 'ignore', windowsHide: true }) } catch { return }
  for (const name of ['Work', 'work']) { mkdirSync(join(base, name)); writeFileSync(join(base, name, 'a.txt'), 'x') }
  await expect(agentSelection(join(base, 'Work', 'a.txt'), join(base, 'Work'), [join(base, 'Work')])).resolves.toMatchObject({ format: 'txt' })
  await expect(agentSelection(join(base, 'work', 'a.txt'), join(base, 'Work'), [join(base, 'Work')])).rejects.toThrow('file_outside_project')
})

it('says the same of what is and is not there behind a link that leaves the project', async () => {
  const t = setup()
  symlinkSync(t.outside, join(t.project, 'link'), 'junction')
  symlinkSync(join(t.outside, 'nada'), join(t.project, 'quebrado'), 'junction')
  const answers = await Promise.all([['link', 'segredo.txt'], ['link', 'nada.txt'], ['link', 'nada', 'x.txt'], ['quebrado', 'x.txt'], ['quebrado']].map(names => t.open(join(t.project, ...names))))
  for (const answer of answers) expect(answer).toEqual(answers[0])
  expect(answers[0]).toMatchObject({ error: 'file_outside_project' })
  expect(await t.open(join(t.project, 'docs', 'nova', 'x.txt'))).toMatchObject({ error: 'file_path_not_found' })
})

it('says nothing of a file to a conversation whose card is not on the canvas', async () => {
  const t = setup(), loose = testAgent(t.registry, t.W, randomUUID())
  writeFileSync(join(t.worktree, 'a.exe'), 'x')
  for (const path of ['plano.txt', 'nada.txt', 'a.exe', join(t.outside, 'segredo.txt')]) expect(await t.open(path, loose), path).toMatchObject({ error: 'file_unauthorized' })
})

it('counts calls with invalid arguments for the rate', async () => {
  const t = setup()
  for (let used = 0; used < FILE_OPENS_PER_MINUTE; used++) expect(await t.open('')).toMatchObject({ error: 'file_invalid_arguments' })
  expect(await t.open('')).toMatchObject({ error: 'file_rate_limited' })
  expect(await t.open('plano.txt')).toMatchObject({ error: 'file_rate_limited' })
})

it('takes a link that stays inside by its real file, and never reads through one put there later', async () => {
  const t = setup()
  symlinkSync(join(t.project, 'docs'), join(t.project, 'atalho'), 'junction')
  const made = await t.opened(join(t.project, 'atalho', 'ata.txt'))
  expect(await t.opened(join(t.project, 'docs', 'ata.txt'))).toMatchObject({ created: false, file: { nodeId: made.file.nodeId } })
  // The person's validator refuses the link itself.
  await expect(validateSelection(join(t.project, 'atalho', 'ata.txt'))).rejects.toThrow('file_invalid_path')
  // The folder becomes a link to one outside after the card is there.
  const ref = { workspaceId: t.W, nodeId: made.file.nodeId }
  const { revision } = await t.cards.refresh(ref)
  writeFileSync(join(t.outside, 'ata.txt'), 'segredo')
  renameSync(join(t.project, 'docs'), join(t.project, 'antes'))
  symlinkSync(t.outside, join(t.project, 'docs'), 'junction')
  expect(await t.cards.refresh(ref)).toMatchObject({ status: 'denied', revision })
})

it('refuses other types, folders, files over the limit and names that hide the extension', async () => {
  const t = setup(), file = (name: string) => { const path = join(t.worktree, name); writeFileSync(path, 'x'); return path }
  for (const name of ['a.html', 'a.exe', 'sem-extensao', 'a.pdf.lnk']) expect(await t.open(file(name)), name).toMatchObject({ error: 'file_unsupported', hint: expect.stringContaining('show') })
  mkdirSync(join(t.worktree, 'pasta.pdf'))
  expect(await t.open('pasta.pdf')).toMatchObject({ error: 'file_invalid_path' })
  truncateSync(file('grande.pdf'), FILE_MAX_BYTES + 1)
  expect(await t.open('grande.pdf')).toMatchObject({ error: 'file_limit_exceeded', hint: expect.stringContaining('50 MiB') })
  expect(await t.open(file('fatura\u202efdp.xlsm'))).toMatchObject({ error: 'file_invalid_path' })
  for (const input of [{}, { path: '' }, { path: 'plano.txt', workspaceId: t.W }, { path: 'x'.repeat(4097) }])
    expect(await t.dispatcher.rpc(t.ana, 'file.open', input)).toMatchObject({ error: 'file_invalid_arguments' })
  expect(t.layout().nodes).toHaveLength(2)
  // As when the person picks it: a card in the blocked state.
  expect(await t.opened(file('antigo.xls'))).toMatchObject({ file: { format: 'xlsx', status: 'legacy_format', revision: null } })
})

it('returns the card already linked to the agent, also to calls made at once, and gives another agent one of its own', async () => {
  const t = setup()
  const [a, b] = await Promise.all([t.opened('plano.txt'), t.opened(join(t.worktree, 'plano.txt'))])
  expect([a.created, b.created].sort()).toEqual([false, true])
  expect(a.file.nodeId).toBe(b.file.nodeId)
  if (process.platform === 'win32') expect(await t.opened('PLANO.TXT')).toMatchObject({ created: false })
  const other = await t.opened('plano.txt', t.bia)
  expect(other).toMatchObject({ created: true, file: { title: 'plano.txt #2' } })
  expect(t.layout().edges.map(edge => [edge.source, edge.target])).toEqual([[t.ANA, a.file.nodeId], [t.BIA, other.file.nodeId]])
})

it.runIf(process.platform === 'win32')('knows a card the person opened with another case, but not another file whose name differs only by case', async () => {
  const t = setup()
  const { node } = t.cards.create({ workspaceId: t.W, position: { x: 0, y: 900 } }, await validateSelection(join(t.worktree, 'PLANO.TXT')), t.ANA)
  expect(await t.opened('plano.txt')).toMatchObject({ created: false, file: { nodeId: node.id } })
  const folder = join(t.worktree, 'sensivel')
  mkdirSync(folder)
  try { execFileSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', folder, 'enable'], { stdio: 'ignore', windowsHide: true }) } catch { return }
  for (const name of ['A.txt', 'a.txt']) writeFileSync(join(folder, name), name)
  const upper = await t.opened(join(folder, 'A.txt')), lower = await t.opened(join(folder, 'a.txt'))
  expect([upper.created, lower.created]).toEqual([true, true])
  expect(lower.file.nodeId).not.toBe(upper.file.nodeId)
  expect(await t.opened(join(folder, 'a.txt'))).toMatchObject({ created: false, file: { nodeId: lower.file.nodeId } })
})

it('holds how many File cards an agent has and how often it asks', async () => {
  const t = setup()
  for (let index = 0; index <= FILE_OPEN_CARDS; index++) writeFileSync(join(t.worktree, `${index}.txt`), 'x')
  for (let index = 0; index < FILE_OPEN_CARDS; index++) await t.opened(`${index}.txt`)
  expect(await t.open(`${FILE_OPEN_CARDS}.txt`)).toMatchObject({ error: 'file_card_limit' })
  // One it has is still answered, and another agent has its own count.
  expect(await t.opened('0.txt')).toMatchObject({ created: false })
  expect(await t.opened('0.txt', t.bia)).toMatchObject({ created: true })
  // Refused calls count for the rate.
  for (let used = FILE_OPEN_CARDS + 2; used < FILE_OPENS_PER_MINUTE; used++) expect(await t.open('nada.txt')).toMatchObject({ error: 'file_path_not_found' })
  expect(await t.open('0.txt')).toMatchObject({ error: 'file_rate_limited' })
  t.clock.now += 60_000
  expect(await t.opened('0.txt')).toMatchObject({ created: false })
})

it('opens nothing for an agent no longer live, also when it ends while the file is looked at', async () => {
  const t = setup()
  const pending = t.open('plano.txt')
  t.status.live = false
  expect(await pending).toMatchObject({ error: 'file_unauthorized' })
  expect(await t.open('plano.txt')).toMatchObject({ error: 'file_unauthorized' })
  t.status.live = true
  // Its card left the canvas meanwhile.
  const late = t.open('plano.txt')
  t.store.saveLayout(t.W, { nodes: t.layout().nodes.filter(node => node.id !== t.ANA), edges: [] })
  expect(await late).toMatchObject({ error: 'file_unauthorized' })
  expect(t.layout().nodes.some(node => node.type === 'file')).toBe(false)
})
