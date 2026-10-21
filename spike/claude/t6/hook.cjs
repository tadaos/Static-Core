// Claude-side M0 observer: append payload (only for stcore spike sessions) and print NOTHING.
const fs = require('node:fs');
const path = require('node:path');
const tag = process.argv[2] || 'settings';
let body = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => { body += c; if (body.length > 262144) process.exit(0); });
process.stdin.on('end', () => {
  try {
    if (process.env.STCORE_SESSION) {
      fs.appendFileSync(path.join(__dirname, 'out', 'events.jsonl'),
        JSON.stringify({ at: new Date().toISOString(), tag, stcore: process.env.STCORE_SESSION, payload: JSON.parse(body) }) + '\n');
    }
  } catch {}
  process.exit(0);
});
