// M1 integrated acceptance with REAL, paid Claude and Codex sessions launched by the app. Run only with the user's
// explicit OK; the user watches the window and makes every trust decision (folder trust, Codex hook review).
// Flow: Claude A and Codex B, edges A→B and B→A with `ask`; the opt-in for the installed Claude through the same IPC
// as the queue panel button; then A asks B (codex queue delivery) and B asks A (PTY delivery into Claude).
// Evidence (no tokens) goes to progress/m1/evidence/acceptance-*.json. Stop: create <data dir>/stop.
import { _electron as electron } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const directory = mkdtempSync(resolve('.cache/accept-'))
const project = mkdtempSync(join(process.env.LOCALAPPDATA, 'stcore-accept-'))
const db = new DatabaseSync(join(directory, 'workspace.sqlite')), workspaceId = randomUUID()
db.exec('CREATE TABLE workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,cwd TEXT NOT NULL,layout TEXT NOT NULL)')
db.prepare('INSERT INTO workspaces VALUES(?,?,?,?)').run(workspaceId, 'Aceite M1', project, '{"nodes":[],"edges":[]}'); db.close()
const codexConfig = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'config.toml')
const configBefore = existsSync(codexConfig) ? readFileSync(codexConfig, 'utf8') : ''
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ELECTRON_RUN_AS_NODE|CLAUDE|CODEX_|MAESTRI_|STCORE_)/i.test(key)))
const evidence = { startedAt: new Date().toISOString(), project, steps: [] }
const step = (label, data = {}) => { const entry = { t: new Date().toISOString(), label, ...data }; evidence.steps.push(entry); console.log('STEP', JSON.stringify(entry)) }
const application = await electron.launch({ args: ['.'], env: { ...env, STCORE_INSTANCE: `accept-${Date.now()}`, STCORE_DATA_DIR: directory } })
const stopped = () => existsSync(join(directory, 'stop'))
try {
  const page = await application.firstWindow()
  const until = async (label, predicate, timeout) => {
    for (const start = Date.now(); Date.now() - start < timeout; await page.waitForTimeout(1000)) { if (stopped()) throw new Error('stop requested'); const value = await predicate(); if (value) return value }
    throw new Error(`Tempo esgotado: ${label}`)
  }
  const queue = id => page.evaluate(id => window.stcore.queue(id), id)
  // Logs every change of a session's delivery reason (why the last attempt was deferred) and its terminal size.
  const reasons = new Map()
  const watch = async (label, id) => {
    const [state, snapshot] = await Promise.all([queue(id), page.evaluate(id => window.stcore.snapshot(id), id)])
    const key = `${state.delivery.reason}|${snapshot.cols}x${snapshot.rows}`
    if (reasons.get(id) !== key) {
      reasons.set(id, key); step(`delivery ${label}`, { enabled: state.delivery.enabled, reason: state.delivery.reason, size: `${snapshot.cols}x${snapshot.rows}` })
      // Local only (may hold conversation text): the serialized screen keeps SGR attributes such as dim ghost text.
      writeFileSync(join(directory, `screen-${label}-${evidence.steps.length}.ans`), snapshot.data)
    }
    return state
  }
  // Human input path (terminal:input), as typing in the card; text first, Enter separately.
  const type = async (id, text) => { await page.evaluate(({ id, text }) => window.stcore.input(id, text), { id, text }); await page.waitForTimeout(600); await page.evaluate(id => window.stcore.input(id, '\r'), id) }
  await page.getByRole('button', { name: 'Aceite M1', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Aceite M1', exact: true }).click()
  for (const program of ['claude', 'codex']) { await page.getByRole('button', { name: `+ ${program}`, exact: true }).click(); await page.waitForTimeout(1500) }
  const nodes = await page.evaluate(async id => (await window.stcore.workspaces()).find(w => w.id === id).layout.nodes, workspaceId)
  const A = nodes.find(n => n.data.title === 'claude'), B = nodes.find(n => n.data.title === 'codex')
  const a = A.data.sessionId, b = B.data.sessionId
  step('launched', { claude: a, codex: b })
  const edges = await page.evaluate(async ({ workspaceId, A, B }) => {
    const workspace = (await window.stcore.workspaces()).find(w => w.id === workspaceId)
    const ab = { id: crypto.randomUUID(), source: A, target: B }, ba = { id: crypto.randomUUID(), source: B, target: A }
    await window.stcore.saveLayout(workspaceId, { ...workspace.layout, edges: [ab, ba] })
    const before = await window.stcore.edgeStatus(workspaceId)
    await window.stcore.authorizeEdge(workspaceId, ab.id, ['ask']); await window.stcore.authorizeEdge(workspaceId, ba.id, ['ask'])
    return { before: [before[ab.id], before[ba.id]], after: Object.values(await window.stcore.edgeStatus(workspaceId)) }
  }, { workspaceId, A: A.id, B: B.id })
  step('edges', edges)
  console.log('USER: aceite o trust da pasta no card do Claude e, no card do Codex, o trust do diretório e a revisão dos hooks (/hooks). Depois faça um turno humano curto no Codex (ex.: "responda apenas OK").')

  const offer = await until('oferta de opt-in do Claude', async () => (await queue(a)).delivery.trust, 600000)
  step('claude trust offer', { offer })
  if (offer.state === 'available') await page.evaluate(async id => window.stcore.trustClaude(id, (await window.stcore.queue(id)).agent.invocationId, true), a)
  await until('entrega ao Claude habilitada', async () => (await queue(a)).delivery.enabled, 600000)
  step('claude deliverable', { delivery: (await queue(a)).delivery })
  await until('entrega ao Codex habilitada (hooks entregues)', async () => (await queue(b)).delivery.enabled, 900000)
  // N2: Codex hooks reach the app only via a direct Node connection (`stcore hook` has no .NET fallback), which the
  // pipe ACL denies to the sandbox identity (T4: EPERM). A bootstrapped Codex session proves the hook ran outside it.
  step('codex deliverable', { delivery: (await queue(b)).delivery })

  await type(a, `Execute exatamente este comando no shell e depois me diga a resposta: stcore ask ${b} "Quanto é 17*23? Responda só o número."`)
  const ab = await until('A→B respondido', async () => (await watch('codex', b)).requests.find(r => r.origin === a && r.outcome !== 'pending'), 600000)
  step('A→B (Claude→Codex)', { request: ab })
  await page.waitForTimeout(20000)
  await type(b, `Execute exatamente este comando no shell e depois me diga a resposta: stcore ask ${a} "Qual é a capital da Austrália? Responda só o nome."`)
  const ba = await until('B→A respondido', async () => (await watch('claude', a)).requests.find(r => r.origin === b && r.outcome !== 'pending'), 900000)
  step('B→A (Codex→Claude)', { request: ba })
  console.log('ACCEPTANCE ROUND-TRIP DONE. Inspecione a janela; encerre com', join(directory, 'stop'))
  await until('stop', async () => stopped(), 1800000).catch(() => {})
} catch (error) { step('error', { message: String(error?.message ?? error) }) }
finally {
  const configAfter = existsSync(codexConfig) ? readFileSync(codexConfig, 'utf8') : ''
  const before = new Set(configBefore.split(/\r?\n/))
  evidence.codexConfigAdded = configAfter.split(/\r?\n/).filter(line => line.trim() && !before.has(line))
  evidence.finishedAt = new Date().toISOString()
  mkdirSync(resolve('progress/m1/evidence'), { recursive: true })
  writeFileSync(resolve('progress/m1/evidence', `acceptance-${Date.now()}.json`), JSON.stringify(evidence, null, 2))
  await application.close()
}
