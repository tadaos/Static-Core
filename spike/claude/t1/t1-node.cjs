// T1 spike: ConPTY via node-pty under plain Node. Checks PT-BR text, paths with spaces,
// multiline paste, resize and Ctrl-C. Prints a JSON report.
const pty = require('node-pty');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const shell = process.argv[2] || 'pwsh.exe';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stcore t1 ação '));
fs.writeFileSync(path.join(dir, 'arquivo com espaço.txt'), 'conteúdo: ção ñ € 🙂\n', 'utf8');

const p = pty.spawn(shell, ['-NoLogo', '-NoProfile'], {
  name: 'xterm-256color', cols: 100, rows: 30, cwd: dir,
  env: { ...process.env, STCORE_SPIKE: '1' },
});

let out = '';
p.onData(d => { out += d; });
const wait = ms => new Promise(r => setTimeout(r, ms));
const waitFor = async (re, ms = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (re.test(out)) return true; await wait(50); }
  return false;
};
const strip = s => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[=>()][0-9A-Za-z]?/g, '');

(async () => {
  const report = { shell, pid: p.pid, cwd: dir };
  await waitFor(/PS .*>/);
  p.write('[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::InputEncoding=[Text.Encoding]::UTF8\r');
  await wait(400);

  // 1. PT-BR typed input echoed back through the shell
  out = '';
  p.write("Write-Output ('MARK1:' + 'ação çãõ é ü ñ €')\r");
  report.ptbr_echo = await waitFor(/MARK1:ação çãõ é ü ñ €/);

  // 2. Path with spaces and accents, read file content (UTF-8)
  out = '';
  p.write("Get-Content -Encoding utf8 '.\\arquivo com espaço.txt' | % { 'MARK2:' + $_ }\r");
  report.path_spaces = await waitFor(/MARK2:conteúdo: ção ñ €/);
  report.emoji = /🙂/.test(out);

  // 3. Multiline paste: a here-string block pasted at once
  out = '';
  p.write("$t = @'\rlinha 1 ação\rlinha 2 com espaço\r'@\r$t.Split(\"`n\").Count | % { 'MARK3:' + $_ }\r");
  report.multiline_paste = await waitFor(/MARK3:\s*[23]/);
  report.multiline_raw = (strip(out).match(/MARK3:\s*\d+/) || [null])[0];

  // 4. Resize: shell must see the new size
  p.resize(132, 40);
  await wait(300);
  out = '';
  p.write("'MARK4:' + $Host.UI.RawUI.WindowSize.Width + 'x' + $Host.UI.RawUI.WindowSize.Height\r");
  report.resize = await waitFor(/MARK4:132x40/);

  // 5. Ctrl-C interrupts a long-running command and shell stays usable
  out = '';
  p.write("1..1000 | % { Start-Sleep -Milliseconds 200; \"tick $_\" }\r");
  await waitFor(/tick 3/);
  p.write('\x03');
  await wait(800);
  out = '';
  p.write("'MARK5:alive'\r");
  report.ctrl_c = await waitFor(/MARK5:alive/);

  console.log(JSON.stringify(report, null, 2));
  const exited = new Promise(r => p.onExit(e => r(e)));
  p.write('exit\r');
  report.exit = await Promise.race([exited, wait(3000).then(() => 'timeout')]);
  if (report.exit === 'timeout') p.kill();
  console.log('exit:', JSON.stringify(report.exit));
  await wait(300);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { console.log('cleanup:', e.code); }
  process.exit(0);
})().catch(e => { console.error(e); p.kill(); process.exit(1); });
