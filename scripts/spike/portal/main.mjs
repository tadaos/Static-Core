import { app, BrowserWindow, WebContentsView, ipcMain, session, Menu } from 'electron'
import { createServer } from 'node:http'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const directory = dirname(fileURLToPath(import.meta.url))
const variant = process.argv.find(value => value.startsWith('--variant='))?.slice(10)
if (!['webview', 'contents-view'].includes(variant)) throw new Error('Use --variant=webview|contents-view')
// Isolate Chromium state from staticCore and the user's normal Electron profile.
const profile = join(app.getPath('temp'), 'staticcore-portal-spike', variant)
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
app.setPath('sessionData', profile)
const events = []
const counts = {}
const views = new Map()
const portalContents = new Set()
let window
let origin
let closing = false
const record = (event, portal = 0) => {
  counts[event] = (counts[event] ?? 0) + 1
  if (events.length < 2000) events.push({ event, portal })
}
const routes = new Map([
  ['/renderer', [join(directory, 'renderer.html'), 'text/html']],
  ['/fixture', [join(directory, 'fixture.html'), 'text/html']],
  ['/xterm.mjs', [join(directory, '../../../node_modules/@xterm/xterm/lib/xterm.mjs'), 'text/javascript']],
  ['/xterm.css', [join(directory, '../../../node_modules/@xterm/xterm/css/xterm.css'), 'text/css']]
])
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname
  if (path === '/download') {
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="spike.txt"' })
    response.end('Local spike fixture only.\n')
    return
  }
  if (path === '/slow') {
    setTimeout(() => {
      response.writeHead(200, { 'Content-Type': 'text/plain' })
      response.end('Local delayed fixture')
    }, 1500).unref()
    return
  }
  const route = routes.get(path)
  if (!route) {
    response.writeHead(404)
    response.end()
    return
  }
  try {
    response.writeHead(200, { 'Content-Type': route[1], 'Cache-Control': 'no-store' })
    response.end(await readFile(route[0]))
  } catch {
    response.destroy()
  }
})

await app.whenReady()
Menu.setApplicationMenu(null)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
origin = `http://127.0.0.1:${server.address().port}`
const portalSession = session.fromPartition(`portal-spike-${variant}`)
session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith(origin + '/') }))
portalSession.webRequest.onBeforeRequest((details, callback) => {
  const allowed = details.url.startsWith(origin + '/')
  if (!allowed) record('network_denied')
  callback({ cancel: !allowed })
})
portalSession.setPermissionCheckHandler(() => {
  record('permission_check_denied')
  return false
})
portalSession.setPermissionRequestHandler((_contents, _permission, callback) => {
  record('permission_request_denied')
  callback(false)
})
portalSession.on('will-download', event => {
  event.preventDefault()
  record('download_denied')
})
const guard = (contents, portal) => {
  portalContents.add(contents)
  contents.once('destroyed', () => portalContents.delete(contents))
  contents.setWindowOpenHandler(() => {
    record('popup_denied', portal)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (!url.startsWith(origin + '/fixture')) {
      event.preventDefault()
      record('navigation_denied', portal)
    }
  })
  contents.on('will-redirect', (event, url) => {
    if (!url.startsWith(origin + '/fixture')) {
      event.preventDefault()
      record('redirect_denied', portal)
    }
  })
  contents.on('before-input-event', (event, input) => {
    if (input.key === 'F12' || input.control && input.shift && ['i', 'j', 'c'].includes(input.key.toLowerCase())) {
      event.preventDefault()
      record('devtools_shortcut_denied', portal)
    }
  })
  contents.on('devtools-opened', () => {
    record('devtools_opened_then_closed', portal)
    contents.closeDevTools()
  })
  contents.on('focus', () => record('portal_focus', portal))
}
window = new BrowserWindow({ width: 1440, height: 950, webPreferences: {
  // Trusted, local harness controller only. Never use these settings for remote Portal content.
  nodeIntegration: true, contextIsolation: false, sandbox: false, webviewTag: variant === 'webview', devTools: false
} })
window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
window.webContents.on('will-navigate', (event, url) => {
  if (url !== origin + '/renderer') event.preventDefault()
})
window.webContents.on('will-attach-webview', (event, preferences, params) => {
  if (variant !== 'webview' || params.src !== origin + '/fixture') {
    event.preventDefault()
    return
  }
  delete preferences.preload
  preferences.nodeIntegration = false
  preferences.contextIsolation = true
  preferences.sandbox = true
  preferences.webSecurity = true
  preferences.devTools = false
  preferences.session = portalSession
  preferences.partition = `portal-spike-${variant}`
})
window.webContents.on('did-attach-webview', (_event, contents) => guard(contents, 0))
const authorized = event => event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame
ipcMain.handle('spike:init', event => {
  if (!authorized(event)) throw new Error('Denied')
  if (variant === 'contents-view' && !views.size) {
    for (let id = 1; id <= 2; id++) {
      const view = new WebContentsView({ webPreferences: { session: portalSession, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, devTools: false } })
      guard(view.webContents, id)
      window.contentView.addChildView(view)
      view.setVisible(false)
      views.set(id, view)
      void view.webContents.loadURL(origin + '/fixture')
    }
  }
  return { variant, origin, partition: `portal-spike-${variant}`, electron: process.versions.electron }
})
ipcMain.on('spike:frame', (event, frame) => {
  if (!authorized(event) || !Number.isSafeInteger(frame.id) || !Array.isArray(frame.bounds) || frame.bounds.length > 2) return
  let calls = 0
  for (const item of frame.bounds) {
    const view = views.get(item.id)
    if (!view) continue
    const valid = ['x', 'y', 'width', 'height'].every(key => Number.isFinite(item[key]) && Math.abs(item[key]) <= 20000)
    if (!valid) continue
    view.setVisible(item.visible === true)
    if (item.visible) {
      view.setBounds({ x: Math.round(item.x), y: Math.round(item.y), width: Math.max(1, Math.round(item.width)), height: Math.max(1, Math.round(item.height)) })
      calls++
    }
  }
  counts[`frames_with_${calls}_bounds_calls`] = (counts[`frames_with_${calls}_bounds_calls`] ?? 0) + 1
  event.reply('spike:frame:ack', { id: frame.id, boundsCalls: calls })
})
ipcMain.handle('spike:security', event => {
  if (!authorized(event)) throw new Error('Denied')
  for (const contents of portalContents) {
    record('devtools_api_attempt')
    contents.openDevTools({ mode: 'detach' })
    record(contents.isDevToolsOpened() ? 'devtools_api_not_denied' : 'devtools_api_denied')
  }
  return { counts, targets: portalContents.size }
})
ipcMain.handle('spike:save', async (event, metrics) => {
  if (!authorized(event)) throw new Error('Denied')
  const numeric = {}
  for (const key of ['frames', 'slowFrames', 'boundsCalls', 'boundsCallsPerFrame', 'latencyP50', 'latencyP95', 'xtermChars', 'expectedChars', 'missingChars', 'unexpectedFocus', 'devicePixelRatio', 'portals', 'durationMs', 'pendingFrames']) {
    numeric[key] = Number.isFinite(metrics[key]) ? metrics[key] : null
  }
  const report = { schemaVersion: 1, variant, electron: process.versions.electron, platform: process.platform, nativeClipStrategy: 'intersect-bounds-resizes-viewport', metrics: numeric, counts, events }
  const output = join(directory, 'out')
  await mkdir(output, { recursive: true })
  await writeFile(join(output, `${variant}.json`), JSON.stringify(report, null, 2) + '\n')
  return { saved: true }
})
window.on('close', () => {
  if (closing) return
  closing = true
  for (const view of views.values()) view.webContents.close()
  server.close()
})
await window.loadURL(origin + '/renderer')
app.on('window-all-closed', () => app.quit())
