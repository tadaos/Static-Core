// Disposable M0 server. Run OUTSIDE Codex's sandbox. No external dependencies.
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const pipe = process.env.STCORE_SPIKE_PIPE || '\\\\.\\pipe\\stcore-spike-m0';
const token = crypto.randomBytes(32).toString('hex');
const infoPath = path.join(__dirname, 'connection.json');
const MAX = 65536;
const server = net.createServer(socket => {
  socket.setTimeout(5000, () => socket.destroy());
  let pending = '';
  socket.setEncoding('utf8');
  socket.on('error', e => console.log(JSON.stringify({ event: 'client-error', code: e.code })));
  socket.on('data', chunk => {
    pending += chunk;
    if (Buffer.byteLength(pending) > MAX) return socket.destroy();
    let pos;
    while ((pos = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, pos); pending = pending.slice(pos + 1);
      let request;
      try { request = JSON.parse(line); } catch { socket.end(JSON.stringify({jsonrpc:'2.0', id:null, error:{code:-32700,message:'Parse error'}})+'\n'); return; }
      const { id, method, params } = request;
      let response;
      if (request.jsonrpc !== '2.0' || id === undefined) response = {error:{code:-32600,message:'Invalid request'}};
      else if (params?.token !== token) response = {error:{code:-32001,message:'Unauthorized'}};
      else if (method === 'ping') response = {result:{pong:true, serverPid:process.pid}};
      else if (method === 'echo') response = {result:params.value};
      else response = {error:{code:-32601,message:'Method not found'}};
      socket.write(JSON.stringify({jsonrpc:'2.0', id:id ?? null, ...response})+'\n');
      console.log(JSON.stringify({event:'request', method, authorized: params?.token === token, serverPid:process.pid}));
    }
  });
});
server.on('error', e => { console.error(e.code, e.message); process.exitCode = 1; });
server.listen(pipe, () => {
  fs.writeFileSync(infoPath, JSON.stringify({pipe,token,serverPid:process.pid,acl:'Node default; not inspected'}, null, 2));
  console.log(JSON.stringify({event:'listening', pipe, serverPid:process.pid, connectionFile:infoPath}));
});
// Intentionally no broad ACL or sandbox bypass. connection.json is disposable, local test data.
