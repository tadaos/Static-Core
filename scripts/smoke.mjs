import { _electron as electron } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
const directory = mkdtempSync(resolve('.cache/smoke-'))
const project = resolve(directory, 'projeto com espaço'); mkdirSync(project)
const db = new DatabaseSync(resolve(directory, 'workspace.sqlite'))
db.exec('CREATE TABLE workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,cwd TEXT NOT NULL,layout TEXT NOT NULL)')
for (const name of ['Projeto A', 'Projeto B']) db.prepare('INSERT INTO workspaces VALUES(?,?,?,?)').run(randomUUID(), name, project, JSON.stringify({ nodes: [], edges: [] }))
db.close()
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ELECTRON_RUN_AS_NODE|CLAUDE|CODEX_|MAESTRI_|STCORE_)/.test(name)))
const application = await electron.launch({ args: ['.'], env: { ...env, STCORE_INSTANCE: `smoke-${Date.now()}`, STCORE_DATA_DIR: directory } })
const errors = []
try {
  const page = await application.firstWindow()
  page.on('pageerror', error => errors.push(String(error)))
  await page.getByRole('button', { name: 'Projeto A', exact: true }).waitFor()
  await page.getByRole('button', { name: '+ Nota', exact: true }).click()
  await page.getByRole('textbox', { name: 'Conteúdo da nota' }).fill('ação 🙂 persistida')
  await page.getByRole('button', { name: 'Salvar', exact: true }).click()
  await page.getByText('Salva', { exact: true }).waitFor()
  await page.getByRole('button', { name: '+ pwsh', exact: true }).click()
  await page.getByText('Ativo', { exact: true }).waitFor()
  const id = await page.evaluate(async () => (await window.stcore.workspaces())[0].layout.nodes.find(node => node.type === 'terminal').data.sessionId)
  // waitForFunction treats an async predicate's Promise as truthy; poll from Node instead.
  const until = async (label, predicate, timeout = 15000) => {
    for (const start = Date.now(); Date.now() - start < timeout; await page.waitForTimeout(200)) if (await predicate()) return
    throw new Error(`Tempo esgotado: ${label}`)
  }
  const screen = () => page.evaluate(id => window.stcore.snapshot(id), id).then(snapshot => snapshot.data)
  await until('prompt do pwsh', async () => (await screen()).includes('PS '))
  await page.evaluate(async id => { await window.stcore.input(id, "Write-Output ('SMOKE_' + 'ação_391')\r") }, id)
  await until('saída no snapshot', async () => (await screen()).includes('SMOKE_ação_391'))
  await until('saída renderizada no xterm', () => page.locator('.xterm-rows').innerText().then(text => text.includes('SMOKE_ação_391')))
  // Real keystrokes go through xterm's user-input path (renderer forwards only human input).
  await page.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type("Write-Output ('KEY_' + 'ação')")
  await page.keyboard.press('Enter')
  await until('teclado real no terminal', async () => (await screen()).includes('KEY_ação'))
  await page.getByRole('button', { name: 'Projeto B', exact: true }).click()
  await page.getByRole('button', { name: 'Projeto A', exact: true }).click()
  await page.getByText('Ativo', { exact: true }).waitFor()
  await page.reload()
  await page.getByText('Ativo', { exact: true }).waitFor()
  if (await page.getByRole('textbox', { name: 'Conteúdo da nota' }).inputValue() !== 'ação 🙂 persistida') throw new Error('Nota não persistiu')
  const snapshot = await page.evaluate(id => window.stcore.snapshot(id), id)
  if (!snapshot.data.includes('SMOKE_ação_391')) {
    writeFileSync(resolve(directory, 'snapshot-after-reload.json'), JSON.stringify(snapshot, null, 2))
    await page.screenshot({ path: resolve(directory, 'canvas-failed.png') })
    throw new Error(`Saída perdida no reload (evidência em ${directory})`)
  }
  await until('saída renderizada após reload', () => page.locator('.xterm-rows').innerText().then(text => text.includes('SMOKE_ação_391')))
  await page.screenshot({ path: resolve(directory, 'canvas.png') })
  await page.getByRole('button', { name: 'Encerrar', exact: true }).click()
  await page.getByText(/^Encerrado/).waitFor()
  if (errors.length) throw new Error(errors.join('\n'))
  writeFileSync(resolve(directory, 'result.json'), JSON.stringify({ passed: true, cases: ['note persist', 'shell Unicode', 'real keyboard input', 'workspace switch', 'renderer reload', 'terminal stop'], errors }, null, 2))
  console.log(`SMOKE PASS ${directory}`)
} finally { await application.close() }
