// T2 spike: reattach a renderer to a live PTY via @xterm/headless snapshot (serialize) + seq deltas.
// "Supervisor" terminal A mirrors the PTY. At random points we take an atomic snapshot
// {data, cols, rows, seq}; a fresh "renderer" terminal B replays snapshot + chunks with seq > watermark.
// B must match A: visible text, cursor, alternate-screen flag, and (normal buffer) scrollback.
const pty = require('node-pty');
const path = require('node:path');
const { Terminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');

const wait = ms => new Promise(r => setTimeout(r, ms));
const writeAsync = (t, d) => new Promise(r => t.write(d, r));

function state(t) {
  const b = t.buffer.active;
  const lines = [];
  // compare scrollback + viewport for normal buffer, viewport for alternate
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return { alt: b.type === 'alternate', cx: b.cursorX, cy: b.cursorY, cols: t.cols, rows: t.rows, text: lines.join('\n') };
}

function firstDiff(a, b) {
  const la = a.split('\n'), lb = b.split('\n');
  let i = 0; while (i < Math.max(la.length, lb.length) && la[i] === lb[i]) i++;
  return { linesA: la.length, linesB: lb.length, firstDiffLine: i, a: la.slice(Math.max(0, i - 1), i + 2), b: lb.slice(Math.max(0, i - 1), i + 2) };
}

async function run(name, script, actions) {
  const A = new Terminal({ cols: 80, rows: 24, scrollback: 1000, allowProposedApi: true });
  const ser = new SerializeAddon(); A.loadAddon(ser);
  const chunks = []; let seq = 0; let parsedSeq = 0; let pending = Promise.resolve();
  const p = pty.spawn(process.execPath, [path.join(__dirname, script)], { name: 'xterm-256color', cols: 80, rows: 24, cwd: __dirname, env: process.env });
  p.onData(d => { const s = ++seq; chunks.push({ seq: s, d }); pending = pending.then(() => writeAsync(A, d).then(() => { parsedSeq = s; })); });
  const exited = new Promise(r => p.onExit(r));

  const results = [];
  for (const act of actions) {
    if (act.wait) await wait(act.wait);
    if (act.resize) { p.resize(...act.resize); A.resize(...act.resize); }
    if (act.input) p.write(act.input);
    if (act.snapshot) {
      // Atomic snapshot: drain parser queue, then read seq + serialize + dims together.
      await pending;
      // Watermark = last chunk the emulator has PARSED (not received); serialize reflects exactly that.
      const snap = { seq: parsedSeq, cols: A.cols, rows: A.rows, data: ser.serialize({ scrollback: 1000 }) };
      await wait(act.after ?? 300); // more output keeps flowing after the snapshot
      await pending;
      const B = new Terminal({ cols: snap.cols, rows: snap.rows, scrollback: 1000, allowProposedApi: true });
      await writeAsync(B, snap.data);
      for (const c of chunks) if (c.seq > snap.seq) await writeAsync(B, c.d);
      if (B.cols !== A.cols || B.rows !== A.rows) B.resize(A.cols, A.rows);
      const sa = state(A), sb = state(B);
      const diff = Object.keys(sa).filter(k => sa[k] !== sb[k]);
      results.push({ label: act.snapshot, watermark: snap.seq, total: seq, alt: sa.alt, match: diff.length === 0, diff, ...(diff.includes('text') ? firstDiff(sa.text, sb.text) : {}) , ...(diff.length && !diff.includes('text') ? { sa: { ...sa, text: undefined }, sb: { ...sb, text: undefined } } : {}) });
      B.dispose();
    }
  }
  p.write('q');
  await Promise.race([exited, wait(2000)]);
  try { p.kill(); } catch {}
  return { name, results };
}

(async () => {
  const out = [];
  out.push(await run('normal-scrollback', 'tui-fixture.cjs', [
    { wait: 300, input: 'n' },          // normal-screen spam with colors, > rows lines
    { wait: 600, snapshot: 'mid-stream' },
    { wait: 300, snapshot: 'idle' },
  ]));
  out.push(await run('alternate-screen', 'tui-fixture.cjs', [
    { wait: 300, input: 'a' },          // enter alt screen, draw boxes, cursor moves
    { wait: 400, snapshot: 'alt-drawing', after: 200 },
    { wait: 400, snapshot: 'alt-idle' },
    { resize: [100, 30], wait: 400, snapshot: 'alt-after-resize' },
    { input: 'x', wait: 400, snapshot: 'back-to-normal' },  // leave alt screen
  ]));
  out.push(await run('resize-between-snapshot-and-deltas', 'tui-fixture.cjs', [
    { wait: 300, input: 'n' },
    { wait: 200, snapshot: 'before-resize', after: 0 },
    { resize: [60, 20], wait: 500, snapshot: 'after-resize' },
  ]));
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
})();
