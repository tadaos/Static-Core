// M0 PTY harness. Runs OUTSIDE any agent sandbox, owned by the user. Lets a sandboxed agent
// drive disposable claude/codex TUIs for spike tests (T3/T5/T6/T6a) over a named pipe.
// Guard rails: executable allowlist, denied args (sandbox/approval bypass), cwd limited to
// spike/harness/work, token auth, sandbox ACE added by the owner (see grant-sandbox.ps1).
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const pty = require('node-pty');
const { Terminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');

const PIPE = process.env.STCORE_HARNESS_PIPE || '\\\\.\\pipe\\stcore-harness-m0';
const TOKEN = crypto.randomBytes(32).toString('hex');
const ROOT = __dirname;
// Outside the git repo so agent folder-trust prompts never target the staticCore root.
const WORK = process.env.STCORE_HARNESS_WORK || path.join(process.env.LOCALAPPDATA, 'stcore-spike', 'work');
const LOGS = path.join(ROOT, 'logs');
fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(LOGS, { recursive: true });

const CODEX_JS = path.join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
const CLAUDE_EXE = path.join(process.env.USERPROFILE, '.local', 'bin', 'claude.exe');
const PROGRAMS = {
  codex: args => [process.execPath, [CODEX_JS, ...args]],
  claude: args => [CLAUDE_EXE, args],
  pwsh: args => ['pwsh.exe', ['-NoLogo', '-NoProfile', ...args]],
};
const DENY = /dangerously|bypass|yolo|danger-full-access|--sandbox\s*=?\s*none|skip-permissions/i;

const sessions = new Map();
let nextId = 1;

function spawn({ program, args = [], cwd = '.', env = {}, cols = 120, rows = 34 }) {
  if (!PROGRAMS[program]) throw new Error(`program not allowed: ${program}`);
  if (!Array.isArray(args) || args.some(a => typeof a !== 'string')) throw new Error('args must be string[]');
  if (DENY.test(args.join(' '))) throw new Error('denied argument');
  const dir = path.resolve(WORK, cwd);
  if (!dir.startsWith(WORK)) throw new Error('cwd outside work dir');
  fs.mkdirSync(dir, { recursive: true });
  const [file, argv] = PROGRAMS[program](args);
  const id = String(nextId++);
  const term = new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
  const ser = new SerializeAddon();
  term.loadAddon(ser);
  const log = fs.createWriteStream(path.join(LOGS, `s${id}-${program}.raw.log`));
  // Never leak the parent's agent identity (messaging tokens, child-session markers, Maestri ids).
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|MAESTRI_|CODEX_|STCORE_)/i.test(k)));
  const p = pty.spawn(file, argv, {
    name: 'xterm-256color', cols, rows, cwd: dir,
    env: { ...base, ...env, STCORE_HARNESS_SESSION: id },
  });
  const s = { id, program, args, cwd: dir, p, term, ser, log, seq: 0, chunks: [], exit: null, started: Date.now() };
  p.onData(d => {
    s.seq++;
    s.chunks.push({ seq: s.seq, t: Date.now(), d });
    if (s.chunks.length > 2000) s.chunks.shift();
    log.write(d);
    term.write(d);
  });
  p.onExit(e => { s.exit = e; log.end(); });
  sessions.set(id, s);
  return { id, pid: p.pid, cwd: dir };
}

function get(id) {
  const s = sessions.get(String(id));
  if (!s) throw new Error(`no session ${id}`);
  return s;
}

function screen(s) {
  const b = s.term.buffer.active;
  const lines = [], attrs = [];
  const cell = b.getNullCell();
  for (let i = 0; i < s.term.rows; i++) {
    const line = b.getLine(b.viewportY + i);
    lines.push(line?.translateToString(true) ?? '');
    // per-cell flags: d=dim, v=inverse, b=bold, .=plain (for placeholder vs typed text detection)
    let a = '';
    for (let x = 0; line && x < s.term.cols; x++) {
      line.getCell(x, cell);
      a += cell.isDim() ? 'd' : cell.isInverse() ? 'v' : cell.isBold() ? 'b' : '.';
    }
    attrs.push(a.replace(/\.+$/, ''));
  }
  return { lines, attrs, cursor: { x: b.cursorX, y: b.cursorY }, alt: b.type === 'alternate', seq: s.seq, exit: s.exit };
}

const methods = {
  ping: () => ({ pong: true, pid: process.pid }),
  spawn,
  list: () => [...sessions.values()].map(s => ({ id: s.id, program: s.program, args: s.args, pid: s.p.pid, exit: s.exit, seq: s.seq })),
  write: ({ id, data }) => { const s = get(id); if (s.exit) throw new Error('exited'); s.p.write(String(data)); return { ok: true, seq: s.seq }; },
  resize: ({ id, cols, rows }) => { const s = get(id); s.p.resize(cols, rows); s.term.resize(cols, rows); return { ok: true }; },
  screen: ({ id }) => screen(get(id)),
  raw: ({ id, since = 0 }) => { const s = get(id); return { seq: s.seq, chunks: s.chunks.filter(c => c.seq > since) }; },
  serialize: ({ id }) => { const s = get(id); return { seq: s.seq, cols: s.term.cols, rows: s.term.rows, data: s.ser.serialize() }; },
  // Fixture writer for tests (e.g. AGENTS.md); confined to WORK, small text files only.
  writeFile: ({ cwd = '.', name, content }) => {
    const file = path.resolve(WORK, cwd, String(name));
    if (!file.startsWith(WORK + path.sep)) throw new Error('path outside work dir');
    if (typeof content !== 'string' || content.length > 65536) throw new Error('content must be string <= 64KiB');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    return { ok: true, file };
  },
  workDir: () => ({ work: WORK }),
  kill: ({ id }) => { const s = get(id); if (!s.exit) s.p.kill(); return { ok: true }; },
};

const server = net.createServer(sock => {
  sock.setEncoding('utf8');
  let buf = '';
  sock.on('error', () => {});
  sock.on('data', chunk => {
    buf += chunk;
    if (buf.length > 1 << 20) return sock.destroy();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let req, res;
      try { req = JSON.parse(line); } catch { sock.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'); continue; }
      try {
        if (req.params?.token !== TOKEN) throw Object.assign(new Error('Unauthorized'), { code: -32001 });
        const fn = methods[req.method];
        if (!fn) throw Object.assign(new Error('Method not found'), { code: -32601 });
        res = { result: fn(req.params) };
      } catch (e) { res = { error: { code: e.code && Number.isInteger(e.code) ? e.code : -32000, message: e.message } }; }
      sock.write(JSON.stringify({ jsonrpc: '2.0', id: req.id ?? null, ...res }) + '\n');
      console.log(JSON.stringify({ t: new Date().toISOString(), method: req.method, ok: !res.error, err: res.error?.message }));
    }
  });
});
server.listen(PIPE, () => {
  fs.writeFileSync(path.join(ROOT, 'connection.json'), JSON.stringify({ pipe: PIPE, token: TOKEN, pid: process.pid }, null, 2));
  console.log(JSON.stringify({ event: 'listening', pipe: PIPE, pid: process.pid }));
});
process.on('exit', () => { for (const s of sessions.values()) if (!s.exit) try { s.p.kill(); } catch {} });
