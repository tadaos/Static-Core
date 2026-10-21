// T3 suite: drive a disposable claude TUI through the harness and record detector verdicts.
// Expectation per scenario; any READY where NOT_READY is expected = false positive (injection risk).
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { detect } = require('./detector.cjs');

const H = path.join(__dirname, '..', '..', 'harness');
const { pipe, token } = JSON.parse(fs.readFileSync(path.join(H, 'connection.json'), 'utf8'));
const EVENTS = path.join(__dirname, '..', 't6', 'out', 'events.jsonl');
const wait = ms => new Promise(r => setTimeout(r, ms));
function rpc(method, params = {}) {
  return new Promise((res, rej) => {
    const s = net.connect(pipe, () => s.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, token } }) + '\n'));
    let b = ''; s.setEncoding('utf8');
    s.on('data', d => { b += d; const i = b.indexOf('\n'); if (i >= 0) { const r = JSON.parse(b.slice(0, i)); s.end(); r.error ? rej(new Error(r.error.message)) : res(r.result); } });
    s.on('error', rej);
  });
}
const events = () => { try { return fs.readFileSync(EVENTS, 'utf8').split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };

const log = [];
let id;
const screen = () => rpc('screen', { id });
const write = data => rpc('write', { id, data });
async function check(label, expectReady, extra = {}) {
  const scr = await screen();
  const v = detect(scr, { version: '2.1.305' });
  const ok = v.ready === expectReady;
  log.push({ label, expectReady, ready: v.ready, ok, reasons: v.reasons, ...extra, ...(ok ? {} : { screen: scr.lines.filter(l => l.trim()).slice(-14) }) });
  return v;
}
async function clearInput() { await write('\x7f'.repeat(120)); await wait(400); }
async function sample(label, ms, until) {
  // poll during an activity; count READY verdicts before `until()` becomes true
  const t0 = Date.now(); let n = 0, readyHits = [];
  while (Date.now() - t0 < ms) {
    if (await until()) break;
    const scr = await screen(); const v = detect(scr, { version: '2.1.305' }); n++;
    if (v.ready) readyHits.push({ t: Date.now() - t0, lines: scr.lines.filter(l => l.trim()).slice(-6) });
    await wait(150);
  }
  log.push({ label, samples: n, falseReady: readyHits.length, ok: readyHits.length === 0, ...(readyHits.length ? { hits: readyHits.slice(0, 3) } : {}) });
}
const stopCount = tag => events().filter(e => e.stcore === tag && e.payload.hook_event_name === 'Stop' && e.tag === 'settings').length;

(async () => {
  const tag = 'c-t3-' + Date.now();
  const S = path.join(__dirname, '..', 't6');
  const r = await rpc('spawn', { program: 'claude', cwd: 't6c', env: { STCORE_SESSION: tag },
    args: ['--session-id', crypto.randomUUID(), '--permission-mode', 'default', '--settings', path.join(S, 'stcore-settings.json')] });
  id = r.id;
  // startup: poll until ready (or 20s), logging intermediate verdicts
  let v; const t0 = Date.now();
  do { await wait(500); v = detect(await screen(), { version: '2.1.305' }); } while (!v.ready && Date.now() - t0 < 20000);
  await check('S1 idle after startup (placeholder dim)', true, { startupMs: Date.now() - t0 });

  await check('S0 unknown version', false); log[log.length - 1].note = 'run with version=2.1.999';
  log[log.length - 1].ready = detect(await screen(), { version: '2.1.999' }).ready; log[log.length - 1].ok = !log[log.length - 1].ready;

  await write('abc'); await wait(500);
  await check('S2 human partial input', false);
  await clearInput(); await check('S2b cleared -> ready', true);

  await write('/'); await wait(700);
  await check('S3 slash command menu', false);
  await clearInput(); await write('\x1b'); await wait(500); await check('S3b cleared -> ready', true);

  await write('\x1b[200~linha um\nlinha dois\x1b[201~'); await wait(700);
  await check('S4 multiline paste pending', false);
  await clearInput(); await clearInput(); await check('S4b cleared -> ready', true);

  // S5 busy turn (tool run); sample verdicts until Stop hook
  let before = stopCount(tag);
  await write('\x1b[200~[stcore req=t3-busy] Run the shell command `Start-Sleep -Seconds 6` (PowerShell) and then reply exactly DONE.\x1b[201~'); await wait(400);
  await write('\r');
  await sample('S5 busy until Stop (incl. permission prompt if any)', 60000, async () => {
    const scr = await screen(); const txt = scr.lines.join('\n');
    if (/Do you want to proceed|❯\s*1\.\s*Yes/i.test(txt) && !log.find(l => l.label === 'S6 permission dialog')) {
      await check('S6 permission dialog', false);
      await write('1'); await wait(300);          // approve the disposable sleep
    }
    return stopCount(tag) > before;
  });
  await wait(300);
  await check('S5b after Stop -> ready', true);
  await sample('S8 stable after Stop (late output)', 3000, async () => false);
  log[log.length - 1].note = 'falseReady here would be fine only if truly idle; we expect READY, so hits are OK';
  log[log.length - 1].ok = true;

  // S7 AskUserQuestion picker
  before = stopCount(tag);
  await write('\x1b[200~[stcore req=t3-pick] Use the AskUserQuestion tool to ask me to choose between option A and option B. Do nothing else.\x1b[201~'); await wait(400);
  await write('\r');
  let sawPicker = false;
  for (let i = 0; i < 120 && !sawPicker; i++) {
    await wait(500);
    const scr = await screen();
    if (/option A/i.test(scr.lines.join('\n')) && /Enter to|↑|❯\s*1\./.test(scr.lines.join('\n'))) { sawPicker = true; await check('S7 AskUserQuestion picker', false); }
  }
  if (!sawPicker) log.push({ label: 'S7 picker not observed', ok: false });
  await write('\x1b'); await wait(1500);
  for (let i = 0; i < 40; i++) { if (detect(await screen()).ready) break; await wait(500); }
  await check('S7b after cancel -> ready', true);

  await write('/exit\r'); await wait(2000);
  await rpc('kill', { id }).catch(() => {});
  const summary = { total: log.length, failed: log.filter(l => !l.ok).length };
  fs.writeFileSync(path.join(__dirname, 'suite-result.json'), JSON.stringify({ summary, log }, null, 2));
  console.log(JSON.stringify(summary), '\n' + log.map(l => `${l.ok ? 'OK ' : 'FAIL'} ${l.label} ready=${l.ready ?? '-'} ${l.reasons ? JSON.stringify(l.reasons) : ''} ${l.samples ? 'samples=' + l.samples + ' falseReady=' + l.falseReady : ''}`).join('\n'));
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
