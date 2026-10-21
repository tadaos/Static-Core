// Launch a disposable Claude Code TUI as a stcore session (owned by Claude Code #2).
// Role/instructions via --append-system-prompt-file (cwd never changes), hooks via --settings
// (merges with user/project hooks, verified in T6), fixed provider id via --session-id.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const admin = require('./admin.cjs');
const { harness } = require('./delivery.cjs');
const { sessionEnv } = require('./env.cjs');

const name = process.argv[2] || 'T7 Claude worker';
(async () => {
  const s = await admin('session.create', { name, provider: 'claude' });
  const runtime = path.join(__dirname, 'runtime');
  const cli = path.join(__dirname, 'cli.cjs');
  const hook = path.join(__dirname, 'hook.cjs');
  const role = path.join(runtime, `role-${s.id}.md`);
  fs.writeFileSync(role, [
    '# stcore session (M0 disposable worker)',
    'Messages that start with STCORE_REQUEST_V1 come from a connected peer through stcore.',
    'Execute the request body. Then send your COMPLETE answer with the shell command:',
    `node "${cli}" reply <requestId> <answer>   (use --stdin for multiline answers)`,
    'The STCORE_* environment variables authenticate you; never print or change them.',
    'A final chat message is NOT a reply; the reply command is required. Do not edit files.',
  ].join('\n'));
  const settings = path.join(runtime, `claude-settings-${s.id}.json`);
  const cmd = { type: 'command', command: `node "${hook}"`, timeout: 3 };
  fs.writeFileSync(settings, JSON.stringify({
    hooks: Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'Stop'].map(e => [e, [{ hooks: [cmd] }]])),
    // Let the worker run only the reply command without a permission prompt.
    permissions: { allow: [`Bash(node "${cli}" reply:*)`, `PowerShell(node "${cli}" reply:*)`] },
  }, null, 2));
  const providerId = crypto.randomUUID();
  const args = ['--session-id', providerId, '--append-system-prompt-file', role, '--settings', settings];
  const proc = await harness('spawn', { program: 'claude', cwd: 'stcore-t7-claude', args, env: sessionEnv(s, s.pipe), cols: 120, rows: 36 });
  await admin('session.attach', { id: s.id, harnessId: proc.id });
  const record = { ...s, harnessId: proc.id, harnessPid: proc.pid, providerId };
  const file = path.join(runtime, 'session-' + s.id + '.json');
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
  fs.writeFileSync(path.join(runtime, 'claude-worker.json'), JSON.stringify(record, null, 2));
  console.log(JSON.stringify({ id: s.id, name: s.name, harnessId: proc.id, providerId, credentialsFile: file, note: 'folder trust prompt may need one Yes in the harness (authorized for WORK dirs)' }));
})().catch(e => { console.error(e.message); process.exitCode = 1; });
