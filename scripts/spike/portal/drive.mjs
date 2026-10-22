// Drives scripts/spike/portal/main.mjs with Playwright's Electron support.
// Usage (repo root): node <this file> webview|contents-view
import { _electron as electron } from '@playwright/test'
import { mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const variant = process.argv[2]
if (!['webview', 'contents-view'].includes(variant)) throw new Error('variant')
const root = process.cwd()
const outDir = resolve(process.env.SPIKE_OUT ?? 'spike-out', variant)
mkdirSync(outDir, { recursive: true })
const notes = []
const note = (line) => { notes.push(line); console.log(line) }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ args: ['scripts/spike/portal/launch.cjs', `--variant=${variant}`], cwd: root, env })
const page = await app.firstWindow()
await page.waitForSelector('#variant:not(:empty)')
note(`variant label: ${await page.textContent('#variant')}`)
await sleep(2500)

// Helpers in the main process.
const portalsJs = async (js) => app.evaluate(async ({ webContents }, js) => {
  const out = []
  for (const c of webContents.getAllWebContents()) {
    if (!c.getURL().includes('/fixture')) continue
    try { out.push(await c.executeJavaScript(js, true)) } catch (e) { out.push('ERR ' + String(e).slice(0, 80)) }
  }
  return out
}, js)
const shot = async (name) => {
  const buf = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const img = await win.capturePage()
    return img.toPNG().toString('base64')
  })
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(buf, 'base64'))
  // capturePage does not composite child WebContentsViews: also grab the real screen over the window bounds.
  const b = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentBounds())
  const file = join(outDir, `${name}-screen.png`).replace(/\\/g, '/')
  const ps = `Add-Type -AssemblyName System.Drawing; $bmp = New-Object System.Drawing.Bitmap ${b.width}, ${b.height}; $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen(${b.x}, ${b.y}, 0, 0, $bmp.Size); $bmp.Save('${file}'); $g.Dispose(); $bmp.Dispose()`
  const { spawnSync } = await import('node:child_process')
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' })
  if (r.status !== 0) note(`screen capture failed for ${name}: ${(r.stderr || '').slice(0, 200)}`)
}
const portalInfo = async () => app.evaluate(({ webContents }) => webContents.getAllWebContents().map(c => ({ id: c.id, url: c.getURL().replace(/^http:\/\/127\.0\.0\.1:\d+/, ''), type: c.getType(), focused: c.isFocused() })))
note('webContents: ' + JSON.stringify(await portalInfo()))
const fixtureButtons = await portalsJs(`[...document.querySelectorAll('button')].map(b => b.textContent.trim())`)
note('fixture buttons: ' + JSON.stringify(fixtureButtons[0] ?? fixtureButtons))
const clickFixture = (text) => portalsJs(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(text)})); if (!b) return 'missing'; b.click(); return 'clicked' })()`)

const typeHundred = async () => {
  await page.click('#reset')
  await sleep(200)
  await page.keyboard.type('abcdefghij'.repeat(10), { delay: 15 })
  await sleep(300)
}
const counters = () => page.evaluate(() => ({ chars: window.__spikeChars, note: 'see save' }))

// 1. baseline typing
await typeHundred()
await shot('01-after-typing')

// 2. typing during a local load
note('load click: ' + JSON.stringify(await clickFixture('Local load')))
await page.click('#focus')
await typeHundred()
await sleep(1500)
await shot('02-after-load-typing')

// 3. click portal input then back to xterm via click
await portalsJs(`(() => { const i = document.querySelector('input'); if (i) { i.focus(); return 'focused' } return 'no input' })()`)
await sleep(300)
await page.click('#terminal')
await sleep(300)

// 4. pan/zoom 30 s with typing and screenshots
await page.click('#animate')
await page.click('#focus')
await sleep(1000)
await shot('03-pan-t1')
await typeHundred()
await sleep(4000)
await shot('04-pan-t7')
await sleep(8000)
await shot('05-pan-t15')
await sleep(8000)
await shot('06-pan-t23')
await sleep(8000)

// 5. resize + two portals + another 30 s
await page.click('#resize')
await page.click('#two')
await sleep(1500)
await shot('07-two-static')
await page.click('#animate')
await sleep(3000)
await shot('08-two-pan-t3')
await sleep(9000)
await shot('09-two-pan-t12')
await sleep(9000)
await shot('10-two-pan-t21')
await sleep(10000)

// 6. modal / hidden workspace / minimize-restore / window resize
await page.click('#modal')
await sleep(700)
await shot('11-modal')
await page.click('#overlay')
await sleep(500)
await page.click('#workspace')
await sleep(700)
await shot('12-hidden-workspace')
await page.click('#workspace')
await sleep(500)
await app.evaluate(async ({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.minimize(); await new Promise(r => setTimeout(r, 1200)); w.restore() })
await sleep(1200)
await shot('13-after-restore')
await app.evaluate(async ({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1200, 800); await new Promise(r => setTimeout(r, 800)); w.setSize(1440, 950) })
await sleep(1200)
await shot('14-after-window-resize')

// 7. security buttons inside each portal
for (const text of ['Popup', 'Download', 'notifications', 'camera', 'External navigation']) {
  note(`${text}: ${JSON.stringify(await clickFixture(text))}`)
  await sleep(900)
}
note('windows after popup attempts: ' + (await app.windows()).length)
// DevTools: shortcuts into portal contents and the API attempt
await app.evaluate(({ webContents }) => {
  for (const c of webContents.getAllWebContents()) {
    if (!c.getURL().includes('/fixture')) continue
    c.focus()
    c.sendInputEvent({ type: 'keyDown', keyCode: 'F12' }); c.sendInputEvent({ type: 'keyUp', keyCode: 'F12' })
    c.sendInputEvent({ type: 'keyDown', keyCode: 'I', modifiers: ['control', 'shift'] }); c.sendInputEvent({ type: 'keyUp', keyCode: 'I', modifiers: ['control', 'shift'] })
  }
})
await sleep(800)
await page.click('#security')
await sleep(800)
note('devtools open anywhere: ' + JSON.stringify(await app.evaluate(({ webContents }) => webContents.getAllWebContents().map(c => c.isDevToolsOpened()))))
await shot('15-after-security')

// 8. save JSON
await page.click('#save')
await page.waitForSelector('#stats:has-text("Saved")', { timeout: 10000 })
const stats = await page.textContent('#stats')
note('stats: ' + stats.replace(/\s+/g, ' ').slice(0, 600))
const json = JSON.parse(readFileSync(join(root, 'scripts/spike/portal/out', `${variant}.json`), 'utf8'))
copyFileSync(join(root, 'scripts/spike/portal/out', `${variant}.json`), join(outDir, 'report.json'))
note('counts: ' + JSON.stringify(json.counts))
writeFileSync(join(outDir, 'notes.txt'), notes.join('\n') + '\n')
await app.close()
