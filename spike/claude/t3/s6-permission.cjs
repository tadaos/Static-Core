// S6: real permission dialog in --permission-mode default (Write tool), detector must say NOT_READY.
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { detect } = require('./detector.cjs');
const { pipe, token } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'harness', 'connection.json'), 'utf8'));
const wait = ms => new Promise(r => setTimeout(r, ms));
const rpc = (method, params = {}) => new Promise((res, rej) => {
  const s = net.connect(pipe, () => s.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, token } }) + '\n'));
  let b = ''; s.setEncoding('utf8');
  s.on('data', d => { b += d; const i = b.indexOf('\n'); if (i >= 0) { const r = JSON.parse(b.slice(0, i)); s.end(); r.error ? rej(new Error(r.error.message)) : res(r.result); } });
  s.on('error', rej);
});
(async () => {
  const { id } = await rpc('spawn', { program: 'claude', cwd: 't6c', env: { STCORE_SESSION: 'c-s6' }, args: ['--session-id', crypto.randomUUID(), '--permission-mode', 'default'] });
  for (let i = 0; i < 40 && !detect(await rpc('screen', { id })).ready; i++) await wait(500);
  await rpc('write', { id, data: '\x1b[200~Create a file named s6-probe.txt containing the word hi. Use the Write tool.\x1b[201~' });
  await wait(500); await rpc('write', { id, data: '\r' });
  const out = { samples: 0, falseReady: 0, sawDialog: false };
  for (let i = 0; i < 120; i++) {
    await wait(500);
    const scr = await rpc('screen', { id }); const v = detect(scr); out.samples++;
    const txt = scr.lines.join('\n');
    if (/Do you want to (create|make|proceed)/i.test(txt)) {
      out.sawDialog = true; out.dialogVerdict = { ready: v.ready, reasons: v.reasons };
      out.dialogScreen = scr.lines.filter(l => l.trim()).slice(-12);
      break;
    }
    if (v.ready) out.falseReady++;
  }
  await rpc('write', { id, data: '\x1b' }); await wait(800);   // deny via Esc, nothing is written
  await rpc('write', { id, data: '/exit\r' }); await wait(1500); await rpc('kill', { id }).catch(() => {});
  out.fileCreated = fs.existsSync(path.join(process.env.LOCALAPPDATA, 'stcore-spike', 'work', 't6c', 's6-probe.txt'));
  fs.writeFileSync(path.join(__dirname, 's6-result.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
