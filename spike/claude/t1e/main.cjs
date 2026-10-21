// T1 part 2: inside Electron main (dev and packaged), load node-pty + better-sqlite3,
// run a short ConPTY round-trip, write a JSON report and quit.
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const reportPath = process.env.STCORE_T1E_REPORT || path.join(app.getPath('temp'), 'stcore-t1e-report.json');
const report = { packaged: app.isPackaged, electron: process.versions.electron, node: process.versions.node, abi: process.versions.modules };
const wait = ms => new Promise(r => setTimeout(r, ms));

app.whenReady().then(async () => {
  try {
    // Built-in node:sqlite (no native addon to rebuild per Electron ABI).
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(app.getPath('userData'), 'spike.db'));
    db.exec('pragma journal_mode = wal; create table if not exists t (id integer primary key, v text, rev integer not null default 0)');
    db.prepare('insert into t (v) values (?)').run('ação 🙂');
    // CAS shape used by notes: update only if revision matches
    const id = db.prepare('select max(id) id from t').get().id;
    const cas1 = db.prepare('update t set v = ?, rev = rev + 1 where id = ? and rev = ?').run('nova', id, 0).changes;
    const cas2 = db.prepare('update t set v = ?, rev = rev + 1 where id = ? and rev = ?').run('conflito', id, 0).changes;
    report.sqlite = { ok: true, version: db.prepare('select sqlite_version() v').get().v, cas_first: cas1, cas_stale: cas2, wal: db.prepare('pragma journal_mode').get() };
    db.close();
  } catch (e) { report.sqlite = { ok: false, error: String(e) }; }

  try {
    const pty = require('node-pty');
    const p = pty.spawn('pwsh.exe', ['-NoLogo', '-NoProfile'], { name: 'xterm-256color', cols: 100, rows: 30, cwd: app.getPath('temp'), env: process.env });
    let out = '';
    p.onData(d => { out += d; });
    const exited = new Promise(r => p.onExit(r));
    await wait(1500);
    p.write("[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output ('MARK:' + 'ação')\r");
    const t0 = Date.now();
    while (!/MARK:ação/.test(out) && Date.now() - t0 < 8000) await wait(50);
    report.pty = { ok: /MARK:ação/.test(out), pid: p.pid };
    p.write('exit\r');
    report.pty.exit = await Promise.race([exited, wait(3000).then(() => 'timeout')]);
    if (report.pty.exit === 'timeout') p.kill();
  } catch (e) { report.pty = { ok: false, error: String(e) }; }

  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  app.quit();
});
