// Tiny TUI fixture for T2: normal-screen colored spam ('n'), alternate screen drawing ('a'),
// leave alternate screen ('x'), redraw on resize, quit ('q').
const out = s => process.stdout.write(s);
let alt = false; let timer = null; let tick = 0;
process.stdin.setRawMode?.(true);
process.stdin.setEncoding('utf8');

function drawAlt() {
  const { columns: w = 80, rows: h = 24 } = process.stdout;
  out('\x1b[2J\x1b[H');
  out('\x1b[44;97m' + ` stcore T2 alt ${w}x${h} tick ${tick} `.padEnd(w).slice(0, w) + '\x1b[0m');
  for (let y = 2; y < h - 1; y++) out(`\x1b[${y};1H\x1b[33m│\x1b[0m linha ${y} ação ✓ ${'·'.repeat(Math.max(0, (tick + y) % 20))}`);
  out(`\x1b[${h};1H\x1b[7m status: ok \x1b[0m`);
  out(`\x1b[${Math.min(5, h)};${Math.min(10, w)}H`); // park cursor somewhere specific
}

process.stdin.on('data', k => {
  if (k === 'q') { if (alt) out('\x1b[?1049l'); process.exit(0); }
  if (k === 'n') {
    let i = 0;
    clearInterval(timer);
    timer = setInterval(() => {
      out(`\x1b[3${i % 7 + 1}mlinha ${i} — ação çãõ 🙂\x1b[0m ${'#'.repeat(i % 50)}\r\n`);
      if (++i > 120) clearInterval(timer);
    }, 5);
  }
  if (k === 'a') {
    alt = true; out('\x1b[?1049h');
    clearInterval(timer);
    timer = setInterval(() => { tick++; drawAlt(); if (tick > 60) clearInterval(timer); }, 15);
  }
  if (k === 'x') { clearInterval(timer); alt = false; out('\x1b[?1049l'); out('voltou ao normal\r\n'); }
});
process.stdout.on('resize', () => { if (alt) drawAlt(); });
out('fixture pronta\r\n');
