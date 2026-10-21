const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const { hash, parse, render, bootstrap, normalizePrompt, turnKey } = require('./protocol.cjs');
const secret = () => crypto.randomBytes(32).toString('hex');
const now = () => new Date().toISOString();
function fail(message, code = -32000) { throw Object.assign(new Error(message), { code }); }
class Store {
  constructor(filename) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, provider TEXT NOT NULL,
        token_hash TEXT NOT NULL, generation TEXT NOT NULL, provider_id TEXT,
        bootstrap_nonce TEXT NOT NULL, bootstrap_turn TEXT, bootstrap_state TEXT NOT NULL,
        harness_id TEXT, harness_epoch INTEGER, active INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS edges (origin TEXT NOT NULL REFERENCES sessions(id), target TEXT NOT NULL REFERENCES sessions(id), PRIMARY KEY(origin,target));
      CREATE TABLE IF NOT EXISTS requests (
        request_id TEXT PRIMARY KEY, origin TEXT NOT NULL REFERENCES sessions(id), target TEXT NOT NULL REFERENCES sessions(id),
        body TEXT NOT NULL, body_hash TEXT NOT NULL, delivery_state TEXT NOT NULL DEFAULT 'queued',
        outcome TEXT NOT NULL DEFAULT 'pending', reason TEXT, result TEXT, late_result TEXT,
        submitted_turn TEXT, candidate TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS hook_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, event TEXT, turn_id TEXT, verdict TEXT, observed_at TEXT);
    `);
  }
  session(id) { return this.db.prepare('SELECT * FROM sessions WHERE id=?').get(id); }
  request(id) { return this.db.prepare('SELECT * FROM requests WHERE request_id=?').get(id); }
  createSession({ name, provider }) {
    if (!['codex', 'claude', 'fake'].includes(provider) || typeof name !== 'string' || !name.trim()) fail('Invalid session');
    const s = { id: crypto.randomUUID(), name, provider, token: secret(), generation: crypto.randomUUID(), bootstrap_nonce: secret().slice(0, 12) };
    this.db.prepare('INSERT INTO sessions(id,name,provider,token_hash,generation,bootstrap_nonce,bootstrap_state) VALUES(?,?,?,?,?,?,?)')
      .run(s.id, name, provider, hash(s.token), s.generation, s.bootstrap_nonce, provider === 'codex' ? 'awaiting' : 'ready');
    return { ...s, bootstrapPrompt: bootstrap(s) };
  }
  authenticate({ sessionId, token, generation }) {
    const s = this.session(sessionId);
    if (!s || !s.active || generation !== s.generation || typeof token !== 'string' || hash(token) !== s.token_hash) fail('Unauthorized session', -32001);
    return s;
  }
  connect(origin, target) {
    if (!this.session(origin) || !this.session(target) || origin === target) fail('Invalid edge');
    this.db.prepare('INSERT OR IGNORE INTO edges VALUES(?,?)').run(origin, target);
  }
  attach(id, harnessId, epoch) {
    if (!this.session(id) || !/^\d+$/.test(String(harnessId)) || !Number.isInteger(epoch)) fail('Invalid attachment');
    this.db.prepare('UPDATE sessions SET harness_id=?,harness_epoch=? WHERE id=?').run(String(harnessId), epoch, id);
    return this.publicSession(this.session(id));
  }
  publicSession(s) { return { id: s.id, name: s.name, provider: s.provider, providerId: s.provider_id, bootstrapState: s.bootstrap_state, active: !!s.active }; }
  list(actor) {
    const rows = actor === 'admin' ? this.db.prepare('SELECT * FROM sessions').all() :
      this.db.prepare('SELECT s.* FROM sessions s JOIN edges e ON s.id=e.target WHERE e.origin=?').all(actor.id);
    return rows.map(s => this.publicSession(s));
  }
  send(actor, { target, body, requestId = crypto.randomUUID() }) {
    if (typeof body !== 'string' || Buffer.byteLength(body) > 32768 || !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId)) fail('Invalid request/body');
    const existing = this.request(requestId);
    if (existing) {
      if (existing.origin !== actor.id || existing.target !== target || existing.body_hash !== hash(body)) fail('requestId conflict', -32009);
      return existing;
    }
    if (!this.db.prepare('SELECT 1 FROM edges WHERE origin=? AND target=?').get(actor.id, target)) fail('No send capability on this edge', -32003);
    const s = this.session(target);
    if (!s?.active) fail('Target unavailable');
    if (this.db.prepare("SELECT COUNT(*) AS n FROM requests WHERE target=? AND delivery_state='queued' AND outcome IN ('pending','unknown')").get(target).n >= 32) fail('Queue full');
    const time = now();
    this.db.prepare('INSERT INTO requests(request_id,origin,target,body,body_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .run(requestId, actor.id, target, body, hash(body), time, time);
    return this.request(requestId);
  }
  authorizeRequest(actor, id) {
    const row = this.request(id);
    if (!row || (actor !== 'admin' && row.origin !== actor.id && row.target !== actor.id)) fail('Request not found or forbidden', -32003);
    return row;
  }
  update(id, patch) {
    const allowed = ['delivery_state','outcome','reason','result','late_result','submitted_turn','candidate'];
    const fields = Object.keys(patch);
    if (fields.some(k => !allowed.includes(k))) fail('Internal field error');
    this.db.prepare('UPDATE requests SET '+fields.map(k=>k+'=?').join(',')+',updated_at=? WHERE request_id=?')
      .run(...fields.map(k=>patch[k]), now(), id);
    return this.request(id);
  }
  timeout(actor, id) {
    const r = this.authorizeRequest(actor, id);
    if (actor !== 'admin' && r.origin !== actor.id) fail('Only origin can expire its wait', -32003);
    // Expiring a wait does NOT cancel queued delivery or trigger a retry.
    return r.outcome === 'pending' ? this.update(id, { outcome:'unknown', reason:'client_deadline' }) : r;
  }
  cancel(actor, id) {
    const r = this.authorizeRequest(actor,id);
    if (actor !== 'admin' && r.origin !== actor.id) fail('Only origin can cancel', -32003);
    return ['pending','unknown'].includes(r.outcome) ? this.update(id,{outcome:'cancelled',reason:'origin_cancelled_no_rollback'}) : r;
  }
  reply(actor, { requestId, text }) {
    const r = this.authorizeRequest(actor,requestId);
    if (actor.id !== r.target) fail('Only expected target can reply', -32003);
    if (typeof text !== 'string' || Buffer.byteLength(text) > 131072) fail('Invalid reply');
    if (r.outcome === 'replied') { if (r.result !== text) fail('Conflicting second reply',-32009); return r; }
    if (r.outcome === 'failed') fail('Request failed before delivery',-32009);
    if (r.outcome === 'cancelled') {
      if (r.late_result !== null && r.late_result !== text) fail('Conflicting late reply',-32009);
      return this.update(requestId,{late_result:text});
    }
    return this.update(requestId,{outcome:'replied',result:text,reason:r.outcome==='unknown'?'late_reply':r.delivery_state!=='submitted'?'reply_before_submit':null});
  }
  markInjected(id) {
    const r=this.request(id);
    if (r?.delivery_state==='queued' && ['pending','unknown'].includes(r.outcome)) return this.update(id,{delivery_state:'injected_unconfirmed'});
    return null;
  }
  deliveryError(id, reason, definitelyNotDelivered=false) {
    const r=this.request(id);
    if (!r || !['pending','unknown'].includes(r.outcome)) return r;
    return this.update(id,{outcome:definitelyNotDelivered?'failed':'unknown',reason});
  }
  next(target) {
    return this.db.prepare("SELECT * FROM requests WHERE target=? AND delivery_state='queued' AND outcome IN ('pending','unknown') ORDER BY rowid LIMIT 1").get(target);
  }
  hook(actor, payload) {
    if (!payload || typeof payload.session_id !== 'string' || typeof payload.hook_event_name !== 'string') fail('Malformed hook');
    const s=this.session(actor.id); const event=payload.hook_event_name; let verdict='observed';
    const key=turnKey(s.provider,payload);
    // Never remap an existing main session on subagent/clear/fork hooks.
    if (payload.agent_id || payload.agent_type) fail('Subagent hook not accepted');
    if (event==='SessionStart') {
      if (!['startup','resume'].includes(payload.source)) fail('Unsupported SessionStart source');
      if (s.provider_id && s.provider_id!==payload.session_id) fail('Provider session conflict');
      this.db.prepare('UPDATE sessions SET provider_id=? WHERE id=?').run(payload.session_id,s.id);
      verdict='provider_bound';
    } else {
      if (!s.provider_id || s.provider_id!==payload.session_id) fail('Hook provider mismatch');
      if (event==='UserPromptSubmit') {
        const prompt=normalizePrompt(s.provider,payload.prompt);
        if (payload.prompt===bootstrap(s) && s.provider==='codex' && typeof payload.turn_id==='string') {
          this.db.prepare("UPDATE sessions SET bootstrap_turn=?,bootstrap_state='submitted' WHERE id=?").run(payload.turn_id,s.id);
          verdict='bootstrap_submitted';
        } else {
          const env=parse(prompt);
          if (!env) verdict='unrelated_prompt';
          else {
            const r=this.request(env.requestId);
            if (!r || r.target!==s.id || env.target!==s.id || env.origin!==r.origin || env.bodyHash!==r.body_hash || prompt!==render(r)) fail('Envelope mismatch');
            const turn=key;
            if (r.submitted_turn && r.submitted_turn!==turn) fail('Duplicate request submitted in another turn',-32009);
            this.update(r.request_id,{delivery_state:'submitted',submitted_turn:turn});
            verdict=turn?'request_submitted':'request_submitted_no_turn_id';
          }
        }
      } else if (event==='Stop') {
        if (payload.turn_id && payload.turn_id===s.bootstrap_turn && s.bootstrap_state==='submitted') {
          const ok=payload.last_assistant_message==='STCORE_READY_'+s.bootstrap_nonce;
          this.db.prepare('UPDATE sessions SET bootstrap_state=? WHERE id=?').run(ok?'ready':'failed',s.id);
          verdict=ok?'bootstrap_ready':'bootstrap_failed';
        } else if (key) {
          const r=this.db.prepare('SELECT * FROM requests WHERE target=? AND submitted_turn=?').get(s.id,key);
          if (r && typeof payload.last_assistant_message==='string') {
            this.update(r.request_id,{candidate:payload.last_assistant_message.slice(0,32768)});verdict='candidate_only';
          } else verdict='uncorrelated_stop';
        } else verdict='uncorrelated_stop_no_turn_id';
      }
    }
    this.db.prepare('INSERT INTO hook_events(session_id,event,turn_id,verdict,observed_at) VALUES(?,?,?,?,?)')
      .run(s.id,event,key,verdict,now());
    return {verdict,session:this.publicSession(this.session(s.id))};
  }
  recover() {
    this.db.exec("UPDATE requests SET outcome='unknown',reason='supervisor_restarted_no_retry' WHERE delivery_state!='queued' AND outcome='pending'; UPDATE sessions SET active=0;");
  }
  close() { this.db.close(); }
}
module.exports={Store,secret,fail};
