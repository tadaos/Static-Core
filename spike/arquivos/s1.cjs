// Run via the repository Electron, with a disposable --user-data-dir.
const { app, BrowserWindow, protocol, session } = require('electron')
const { createServer, get } = require('node:http')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const assert = require('node:assert/strict')
const { setTimeout: sleep } = require('node:timers/promises')
const { performance } = require('node:perf_hooks')

const scheme = 'stcore-file-proof'
protocol.registerSchemesAsPrivileged([{ scheme, privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
} }])
// Bounds the V8 heap in this entire harness, not a per-job Electron option.
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=96')
app.commandLine.appendSwitch('disable-background-timer-throttling')

const run = 'p' + randomBytes(12).toString('hex')
const fixture = createServer((request, response) => {
  requests.push(request.url)
  response.end('unexpected')
})
const requests = []
let tcp = 0
fixture.on('connection', () => tcp++)
const log = (event, data) => console.log(event, JSON.stringify(data))
const crash = (contents, expected) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('no render-process-gone')), 18000)
  contents.once('render-process-gone', (_event, details) => {
    clearTimeout(timer)
    if (!expected.includes(details.reason)) reject(new Error(JSON.stringify(details)))
    else resolve(details)
  })
})
const spin = 'for (;;) {}'
const exhaust = 'globalThis.hold=[]; for (;;) hold.push(new Array(262144).fill(1))'

async function main() {
  fixture.listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  const loopback = 'http://127.0.0.1:' + fixture.address().port
  await new Promise((resolve, reject) => {
    get(loopback + '/control', response => { response.resume(); response.on('end', resolve) }).on('error', reject)
  })
  assert.deepEqual(requests.splice(0), ['/control'])
  assert.equal(tcp, 1)
  tcp = 0
  const host = new BrowserWindow({ show: false, webPreferences: {
    webviewTag: true, sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false,
  } })
  const tickets = new Map()
  const blocked = []
  const denied = { check: 0, permission: 0, popup: 0, download: 0 }
  let attaching
  let unexpected = 0
  const beats = []
  const rejected = []
  host.webContents.on('console-message', details => {
    if (details.message === 'host-beat' && details.frame === host.webContents.mainFrame) beats.push(performance.now())
  })

  function provision(type, generation) {
    const key = randomBytes(14).toString('hex')
    const partition = (type === 'portal' ? 'persist:' : '') + run + '-' + key
    const profile = session.fromPartition(partition)
    const base = scheme + '://' + run + key + '.test'
    let live = true
    profile.setPermissionCheckHandler(() => { denied.check++; return false })
    profile.setPermissionRequestHandler((_contents, _permission, callback) => { denied.permission++; callback(false) })
    profile.on('will-download', event => { denied.download++; event.preventDefault() })
    profile.webRequest.onBeforeRequest((details, callback) => {
      // The internal origin includes a per-view token. Session policy covers requests with no webContentsId too.
      const internal = details.url.startsWith(base + '/')
      const inline = details.url.startsWith('data:')
      if (!internal && !inline) blocked.push(details.url)
      callback({ cancel: !live || (!internal && !inline) })
    })
    profile.protocol.handle(scheme, request => {
      if (!live || !request.url.startsWith(base + '/g' + generation + '/')) return new Response('denied', { status: 403 })
      const leaf = new URL(request.url).pathname.split('/').at(-1)
      if (leaf === 'worker.js') return new Response("fetch('revision').then(r=>r.text()).then(postMessage)", { headers: { 'Content-Type': 'text/javascript' } })
      if (leaf === 'revision') return new Response('synthetic-revision-' + generation)
      if (leaf === 'index') return new Response('<!doctype html><title>proof</title>', { headers: { 'Content-Type': 'text/html' } })
      return new Response('denied', { status: 404 })
    })
    return { type, key, partition, profile, url: base + '/g' + generation + '/', revoke: () => { live = false } }
  }

  host.webContents.on('will-attach-webview', (event, prefs, params) => {
    const match = /^about:blank#stcore-(portal|file)-([a-f0-9]{28})$/.exec(params.src)
    const entry = match && tickets.get(match[2])
    if (entry) tickets.delete(entry.key)
    if (attaching || !entry || entry.type !== match[1] || !entry.active || entry.expires < performance.now()) {
      rejected.push(params.src)
      event.preventDefault()
      return
    }
    delete prefs.preload
    delete prefs.additionalArguments
    delete params.preload
    delete params.allowpopups
    params.src = 'about:blank'
    params.partition = entry.partition
    Object.assign(prefs, {
      session: entry.profile, partition: entry.partition, webviewTag: false, sandbox: true,
      nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
      contextIsolation: true, webSecurity: true, allowRunningInsecureContent: false, backgroundThrottling: false,
    })
    attaching = entry
  })
  host.webContents.on('did-attach-webview', (_event, guest) => {
    const entry = attaching
    attaching = undefined
    if (!entry?.active || guest.session !== entry.profile) { unexpected++; guest.close(); return }
    guest.setWindowOpenHandler(() => { denied.popup++; return { action: 'deny' } })
    guest.on('will-navigate', event => event.preventDefault())
    guest.setBackgroundThrottling(false)
    entry.attached(guest)
  })
  await host.loadURL('data:text/html,' + encodeURIComponent('<!doctype html><title>host</title><script>setInterval(()=>console.log("host-beat"),25)</script>'))
  const add = src => host.webContents.executeJavaScript(`(() => {
    const view = document.createElement('webview')
    view.src = ${JSON.stringify(src)}
    document.body.append(view)
    return true
  })()`)
  const attach = async (type, generation) => {
    const entry = provision(type, generation)
    let timer
    const attached = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('attach deadline: ' + type)), 4000)
      entry.attached = guest => { clearTimeout(timer); resolve(guest) }
    })
    Object.assign(entry, { active: true, expires: performance.now() + 4000 })
    tickets.set(entry.key, entry)
    const src = 'about:blank#stcore-' + type + '-' + entry.key
    await add(src)
    const guest = await attached
    if (guest.isLoading()) await once(guest, 'did-stop-loading')
    await guest.loadURL(entry.url + 'index')
    return { ...entry, src, guest }
  }
  const portal = await attach('portal', 1) // Synthetic Portal ticket on the same embedder.
  const preview = await attach('file', 2)
  const oomPreview = await attach('file', 3)
  const wrong = provision('file', 5)
  tickets.set(wrong.key, { ...wrong, active: true, expires: performance.now() + 4000 })
  await add('about:blank#stcore-portal-' + wrong.key)
  await add('about:blank#stcore-file-' + wrong.key)
  await add(preview.src)
  await add(loopback + '/unauthorized')
  const extractor = provision('extractor', 4)
  const worker = new BrowserWindow({ show: false, webPreferences: {
    session: extractor.profile, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } })
  await worker.loadURL(extractor.url + 'index')
  await sleep(200)
  assert.equal(unexpected, 0)
  assert.equal(rejected.length, 4)
  const pids = Object.fromEntries(Object.entries({
    main: process, host: host.webContents, portal: portal.guest,
    preview: preview.guest, oomPreview: oomPreview.guest, extractor: worker.webContents,
  }).map(([name, item]) => [name, item.pid ?? item.getOSProcessId()]))
  assert.ok(Object.values(pids).every(pid => pid > 0))
  assert.equal(new Set(Object.values(pids)).size, 6)
  assert.equal(preview.profile.isPersistent(), false)
  log('processes', { electron: process.versions.electron, pids, rejected: rejected.length })

  const probes = await preview.guest.executeJavaScript(`(async () => {
    const external = ${JSON.stringify(loopback)}
    const fail = url => fetch(url).then(()=>false,()=>true)
    const workerResult = new Promise((resolve,reject)=>{const w=new Worker('worker.js'); w.onmessage=e=>resolve(e.data); w.onerror=e=>reject(e.message)})
    const frameResult = new Promise(resolve=>{const frame=document.createElement('iframe'); frame.src='revision'; frame.onload=()=>resolve(frame.contentDocument?.body.innerText); document.body.append(frame)})
    const popup = window.open(external+'/popup') === null
    const image = new Promise(resolve=>{const img=new Image(); img.onload=()=>resolve(false); img.onerror=()=>resolve(true); img.src=external+'/image'})
    const ws = new Promise(resolve=>{const socket=new WebSocket(external.replace('http:','ws:')+'/socket'); socket.onopen=()=>resolve(false); socket.onerror=()=>resolve(true)})
    const download = document.createElement('a')
    download.download='test.txt'; download.href='data:text/plain,discard'; download.click()
    navigator.sendBeacon(external+'/beacon', 'test')
    return {
      node: typeof require, popup, image: await image, ws: await ws,
      permission: await Notification.requestPermission(),
      fetchDenied: await fail(external+'/fetch'),
      crossDenied: await fail(${JSON.stringify(oomPreview.url + 'revision')}),
      wrongGeneration: (await fetch('../g9/revision')).status,
      own: await fetch('revision').then(r=>r.text()), worker: await workerResult, frame: await frameResult,
    }
  })()`, true)
  assert.deepEqual(probes, {
    node: 'undefined', popup: true, image: true, ws: true, permission: 'denied', fetchDenied: true,
    crossDenied: true, wrongGeneration: 403, own: 'synthetic-revision-2', worker: 'synthetic-revision-2', frame: 'synthetic-revision-2',
  })
  for (const route of ['/image', '/socket', '/beacon', '/fetch']) assert.ok(blocked.some(url => url.endsWith(route)), route)
  if (!denied.download) {
    preview.guest.downloadURL('data:text/plain,discard')
    for (let tries = 0; tries < 20 && !denied.download; tries++) await sleep(25)
  }
  assert.equal(requests.length, 0)
  assert.equal(tcp, 0)
  log('isolation', { ...probes, denied, filtered: blocked.length, loopbackHttp: requests.length, loopbackTcp: tcp })
  assert.ok(denied.download && (denied.permission || denied.check))
  assert.equal(await worker.webContents.executeJavaScript(`fetch(${JSON.stringify(loopback + '/extractor')}).then(()=>false,()=>true)`), true)
  assert.ok(blocked.some(url => url.endsWith('/extractor')))
  oomPreview.revoke()
  assert.equal(await oomPreview.guest.executeJavaScript("fetch('revision').then(()=>false,()=>true)"), true)

  async function stress(name, target, script, kill) {
    const start = performance.now()
    const dead = crash(target, kill ? ['killed', 'crashed'] : ['oom', 'crashed'])
    let settled = false
    void target.executeJavaScript(script).catch(() => {}).finally(() => { settled = true })
    if (kill) {
      await sleep(200)
      assert.equal(settled, false, 'hang must still be outstanding before termination')
    }
    const inputStart = performance.now()
    const hostReply = await host.webContents.executeJavaScript('document.title')
    const hostReplyMs = Math.round(performance.now() - inputStart)
    if (kill) {
      await sleep(650)
      assert.equal(settled, false, 'hang must still be outstanding before termination')
      target.forcefullyCrashRenderer()
    }
    const details = await dead
    const duration = performance.now() - start
    assert.equal(hostReply, 'host')
    assert.equal(host.webContents.getOSProcessId(), pids.host)
    assert.equal(await host.webContents.executeJavaScript('6 * 7'), 42)
    const marks = [start, ...beats.filter(time => time >= start && time <= start + duration), start + duration]
    const gap = Math.max(...marks.slice(1).map((time, i) => time - marks[i]))
    assert.ok(gap < 350, 'host heartbeat gap ' + gap)
    if (kill) assert.ok(marks.length > 12)
    log(name, { elapsedMs: Math.round(duration), beats: marks.length - 2, maxGapMs: Math.round(gap), hostReplyMs, reason: details.reason, exitCode: details.exitCode, hostPid: pids.host })
  }
  await stress('preview-loop', preview.guest, spin, true)
  await stress('preview-heap', oomPreview.guest, exhaust, false)
  await stress('extractor-loop', worker.webContents, spin, true)
  const oomExtractor = provision('extractor', 6)
  const nextWorker = new BrowserWindow({ show: false, webPreferences: {
    session: oomExtractor.profile, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } })
  await nextWorker.loadURL(oomExtractor.url + 'index')
  assert.ok(![pids.host, pids.portal].includes(nextWorker.webContents.getOSProcessId()))
  await stress('extractor-heap', nextWorker.webContents, exhaust, false)
  assert.equal(await portal.guest.executeJavaScript('document.title'), 'proof')
  assert.equal(tcp, 0)
}

const watchdog = setTimeout(() => { console.error('spike timeout'); app.exit(1) }, 40000)
app.whenReady().then(main).then(() => {
  clearTimeout(watchdog)
  fixture.close()
  app.exit(0)
}, error => {
  clearTimeout(watchdog)
  console.error(error)
  fixture.close()
  app.exit(1)
})
