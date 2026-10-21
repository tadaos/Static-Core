import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { z } from 'zod'
import { LayoutSchema, LaunchSchema } from '../../packages/protocol'
import { Store } from './store'
import { Terminals } from './terminals'
import { Requests } from './requests'
import { roles } from './roles'

const instance = process.env.STCORE_INSTANCE || (app.isPackaged ? 'stable' : 'dev')
if (!/^[a-zA-Z0-9_-]{1,32}$/.test(instance)) throw new Error('STCORE_INSTANCE inválida')
app.setPath('userData', process.env.STCORE_DATA_DIR || join(app.getPath('appData'), 'staticCore', instance))
if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(() => {
  mkdirSync(app.getPath('userData'), { recursive: true })
  const store = new Store(join(app.getPath('userData'), 'workspace.sqlite'))
  const requests = new Requests(store.db)
  const window = new BrowserWindow({ width: 1450, height: 950, backgroundColor: '#12151d', title: `staticCore · ${instance}`, webPreferences: { preload: join(__dirname, '../preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } })
  let shuttingDown = false
  const terminals = new Terminals(event => { if (!window.isDestroyed()) window.webContents.send('terminal:event', event) }, id => { if (!shuttingDown) requests.targetExited(id) })
  const handle = (name: string, handler: (...args: any[]) => unknown) => ipcMain.handle(name, (event, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('Origem IPC recusada')
    return handler(...args)
  })
  const id = z.string().uuid()
  handle('workspace:list', () => store.list())
  handle('workspace:create', async () => {
    const result = await dialog.showOpenDialog(window, { title: 'Pasta do projeto', properties: ['openDirectory'] })
    if (result.canceled) return null
    return store.create(basename(result.filePaths[0]), result.filePaths[0])
  })
  handle('layout:save', (workspace, layout) => store.saveLayout(id.parse(workspace), LayoutSchema.parse(layout)))
  handle('note:save', (workspace, note, content, revision) => store.saveNote(id.parse(workspace), id.parse(note), z.string().max(65536).parse(content), z.number().int().nonnegative().parse(revision)))
  const roleList = (workspace: string) => roles(store.workspace(id.parse(workspace)).cwd, join(homedir(), '.stcore', 'roles'))
  handle('role:list', workspace => roleList(workspace).map(({ instructions: _, ...role }) => role))
  handle('terminal:launch', input => {
    const args = LaunchSchema.parse(input), workspace = store.workspace(args.workspaceId)
    const role = args.role ? roleList(workspace.id).find(role => role.name === args.role) : undefined
    if (args.role && !role) throw new Error('Role não encontrada')
    if (role && args.program === 'pwsh') throw new Error('Role disponível apenas para agentes')
    const options: string[] = []
    if (role) {
      if (args.program === 'codex') options.push('-c', 'developer_instructions=' + JSON.stringify(role.instructions))
      else {
        const directory = join(app.getPath('userData'), 'roles'); mkdirSync(directory, { recursive: true })
        const snapshot = join(directory, role.hash + '.md'); writeFileSync(snapshot, role.instructions)
        options.push('--append-system-prompt-file', snapshot)
      }
    }
    const terminal = terminals.launch(workspace.id, args.program, workspace.cwd, options)
    return { ...terminal, ...(role ? { role: { name: role.name, source: role.source, path: role.path, hash: role.hash } } : {}) }
  })
  handle('terminal:snapshot', session => terminals.snapshot(id.parse(session)))
  handle('terminal:input', (session, data) => terminals.input(id.parse(session), z.string().max(65536).parse(data)))
  handle('terminal:resize', (session, cols, rows) => terminals.resize(id.parse(session), z.number().int().min(10).max(400).parse(cols), z.number().int().min(3).max(200).parse(rows)))
  handle('terminal:stop', session => terminals.stop(id.parse(session)))
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  app.on('before-quit', () => { shuttingDown = true; terminals.close(); store.close() })
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
})
app.on('window-all-closed', () => app.quit())
