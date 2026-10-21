// Reviewed M0 observer. Never prints payload/logs into the model's context.
const fs = require('node:fs');
const path = require('node:path');
let body = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {body += chunk; if(body.length > 262144) process.exit(0);});
process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(body);
    if(process.env.STCORE_SPIKE_SESSION){
      const dir = path.join(__dirname,'hooks-out');fs.mkdirSync(dir,{recursive:true});
      fs.appendFileSync(path.join(dir,'events.jsonl'),JSON.stringify({observedAt:new Date().toISOString(),probe:process.env.STCORE_SPIKE_SESSION,payload})+'\n');
    }
  } catch { /* Observer must not prevent user work. */ }
  process.stdout.write('{}\n');
});
