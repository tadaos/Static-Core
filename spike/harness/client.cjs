// Harness client: node client.cjs <method> ['<json params>']
// Example: node client.cjs spawn '{"program":"codex","args":[],"cwd":"t6a"}'
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { pipe, token } = JSON.parse(fs.readFileSync(path.join(__dirname, 'connection.json'), 'utf8'));
const [method, json] = process.argv.slice(2);
const params = { ...(json ? JSON.parse(json) : {}), token };
const sock = net.connect(pipe, () => sock.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n'));
let buf = '';
sock.setEncoding('utf8');
sock.on('data', d => {
  buf += d;
  const i = buf.indexOf('\n');
  if (i < 0) return;
  const res = JSON.parse(buf.slice(0, i));
  if (method === 'screen' && res.result) console.log(res.result.lines.join('\n') + `\n--- cursor ${JSON.stringify(res.result.cursor)} alt=${res.result.alt} seq=${res.result.seq} exit=${JSON.stringify(res.result.exit)}`);
  else console.log(JSON.stringify(res.error ?? res.result, null, 2));
  process.exitCode = res.error ? 1 : 0;
  sock.end();
});
sock.on('error', e => { console.error(e.code, e.message); process.exitCode = 2; });
setTimeout(() => { console.error('timeout'); process.exit(3); }, 10000).unref();
