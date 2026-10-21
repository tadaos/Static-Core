const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const info = JSON.parse(fs.readFileSync(path.join(__dirname,'connection.json'),'utf8'));
const method = process.argv[2] || 'ping';
const badToken = process.argv.includes('--bad-token');
const request = {jsonrpc:'2.0',id:1,method,params:{token:badToken?'invalid':info.token,value:'ação PT-BR — espaços 🧪'}};
const socket = net.createConnection(info.pipe);
let pending = '';
const deadline = setTimeout(() => {console.error('CLIENT_TIMEOUT');socket.destroy();process.exitCode=2;},3000);
socket.setEncoding('utf8');
socket.on('connect', () => socket.write(JSON.stringify(request)+'\n'));
socket.on('data', chunk => {
  pending += chunk;
  if (pending.includes('\n')) {
    clearTimeout(deadline);
    const response = JSON.parse(pending.split('\n')[0]);
    console.log(JSON.stringify({clientPid:process.pid,...response}));
    process.exitCode=response.error?3:0;
    socket.end();
  }
});
socket.on('error', e => {clearTimeout(deadline);console.error(JSON.stringify({code:e.code,message:e.message}));process.exitCode=2;});
