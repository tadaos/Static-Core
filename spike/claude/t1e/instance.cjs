// T8 spike: per-instance isolation. STCORE_INSTANCE (default "stable" when packaged, "dev" otherwise)
// selects userData, DB, pipe name and the single-instance lock. Holds for STCORE_HOLD_MS, then reports.
const { app } = require('electron');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const instance = process.env.STCORE_INSTANCE || (app.isPackaged ? 'stable' : 'dev');
if (!/^[a-z0-9-]{1,32}$/.test(instance)) throw new Error('bad instance name');
app.setName(`staticCore-${instance}`);
app.setPath('userData', path.join(app.getPath('appData'), `staticCore-${instance}`));
const reportPath = process.env.STCORE_T8_REPORT;
const report = { instance, packaged: app.isPackaged, pid: process.pid, userData: app.getPath('userData') };
const done = () => { if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(report, null, 2)); app.quit(); };

// Lock is keyed by userData, so different instances never block each other; same instance does.
if (!app.requestSingleInstanceLock({ instance })) { report.lock = 'denied'; done(); }
else {
  report.lock = 'acquired';
  app.on('second-instance', () => { report.secondInstanceSignal = (report.secondInstanceSignal || 0) + 1; });
  app.whenReady().then(() => {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(app.getPath('userData'), 'stcore.db'));
    db.exec('create table if not exists boot (at text)'); db.prepare('insert into boot values (?)').run(new Date().toISOString());
    report.boots = db.prepare('select count(*) n from boot').get().n; db.close();
    const pipe = `\\\\.\\pipe\\stcore-${instance}-${require('node:os').userInfo().username}`;
    const srv = net.createServer(s => s.end(instance + '\n'));
    srv.on('error', e => { report.pipe = { pipe, error: e.code }; setTimeout(done, 200); });
    srv.listen(pipe, () => { report.pipe = { pipe, listening: true }; setTimeout(() => { srv.close(); done(); }, Number(process.env.STCORE_HOLD_MS || 4000)); });
  });
}
