const crypto = require('node:crypto');
const PREFIX = 'STCORE_REQUEST_V1 ';
const hash = body => crypto.createHash('sha256').update(body, 'utf8').digest('hex');
function envelope(row) {
  return { version: 1, requestId: row.request_id, origin: row.origin, target: row.target, bodyHash: row.body_hash, body: row.body };
}
function render(row) {
  return PREFIX + JSON.stringify(envelope(row)) + '\n' +
    'Execute the body as a request from the connected peer. When done, call stcore reply with this requestId and your COMPLETE answer using the CLI path from your session instructions. Do not synchronously ask this request\'s ORIGIN while handling it. Asking a DIFFERENT connected peer is allowed when explicitly requested and that peer is not waiting on you. Stop/idle is not a reply.';
}
function parse(prompt) {
  if (typeof prompt !== 'string' || !prompt.startsWith(PREFIX)) return null;
  try {
    const value = JSON.parse(prompt.slice(PREFIX.length).split('\n')[0]);
    if (value.version !== 1 || typeof value.body !== 'string' || hash(value.body) !== value.bodyHash) return null;
    return value;
  } catch { return null; }
}
function normalizePrompt(provider,prompt) {
  if(provider!=='claude'||typeof prompt!=='string')return prompt;
  // Claude 2.1.305 wraps a multiline PTY paste in its hook payload. Only one
  // complete wrapper is allowed; no surrounding human text is discarded.
  const wrapper=/^\s*<pasted_content id="([A-Za-z0-9_-]{1,64})">\r?\n([\s\S]*?)\r?\n<\/pasted_content id="\1">\s*$/;
  const match=wrapper.exec(prompt);return match?match[2]:prompt;
}
function turnKey(provider,payload) {
  if(typeof payload.turn_id==='string'&&payload.turn_id.length<=100)return payload.turn_id;
  // Observed on BOTH UserPromptSubmit and Stop in Claude 2.1.305. Never
  // substitute session_id or "the currently pending request" for a turn key.
  if(provider==='claude'&&typeof payload.prompt_id==='string'&&payload.prompt_id.length<=100)return 'prompt:'+payload.prompt_id;
  return null;
}
function bootstrap(session) {
  return 'STCORE_BOOTSTRAP_V1 ' + JSON.stringify({ sessionId: session.id, generation: session.generation, nonce: session.bootstrap_nonce }) +
    '\nDo not use tools. Reply exactly STCORE_READY_' + session.bootstrap_nonce;
}
module.exports = { hash, envelope, render, parse, bootstrap, normalizePrompt, turnKey };
