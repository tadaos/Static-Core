import path from 'node:path'
import type { ComponentBridge } from './bridge'
import { readContained, types } from './packages'
import { COMPONENT_SCROLLBAR_CSS } from './theme'

export const componentScheme = { scheme: 'stcore-component', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
export const componentSdk = `
const parentWindow = parent;
let hello;
let connected = false;
const requestId = () => {
  if (typeof crypto === 'undefined') throw new Error('component_protocol_invalid');
  if (typeof crypto.randomUUID === 'function') {
    try { return crypto.randomUUID(); } catch {}
  }
  if (typeof crypto.getRandomValues !== 'function') throw new Error('component_protocol_invalid');
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return hex.slice(0,8) + '-' + hex.slice(8,12) + '-' + hex.slice(12,16) + '-' + hex.slice(16,20) + '-' + hex.slice(20);
};
const describe = value => {
  try {
    if (value instanceof Error) return String(value.stack || value.message || value);
    if (typeof value === 'string') return value;
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    try { return String(value); } catch { return '[unprintable]'; }
  }
};
const describeError = e => describe(e.error ?? e.message) + (e.filename ? ' (' + e.filename + ':' + e.lineno + ':' + e.colno + ')' : '');
// Errors of the component's first run happen before the hello: kept here (20 at most, never sent) until the hello says
// whether this is the studio's preview; anything else drops them and stops listening.
const early = [];
const earlyError = e => { if (early.length < 20) early.push(['error', describeError(e)]); };
const earlyRejection = e => { if (early.length < 20) early.push(['error', 'Unhandled rejection: ' + describe(e.reason)]); };
addEventListener('error', earlyError);
addEventListener('unhandledrejection', earlyRejection);
const stopEarly = () => {
  try {
    removeEventListener('error', earlyError);
    removeEventListener('unhandledrejection', earlyRejection);
  } catch {}
};
// Preview mode only (hello.preview === true): console.*, window error and unhandledrejection go through the port,
// 2 KiB a line at most, 50 lines a second at most (the rest dropped silently).
const relayConsole = port => {
  let windowStart = 0, count = 0;
  const send = (level, text) => {
    const now = Date.now();
    if (now - windowStart >= 1000) { windowStart = now; count = 0; }
    if (++count > 50) return;
    try { port.postMessage({version:1, kind:'log', level, text: String(text).slice(0, 2048)}); } catch {}
  };
  for (const level of ['log', 'info', 'warn', 'error']) {
    const original = console[level];
    console[level] = function (...args) {
      send(level, args.map(describe).join(' '));
      return original.apply(this, args);
    };
  }
  stopEarly();
  addEventListener('error', e => send('error', describeError(e)));
  addEventListener('unhandledrejection', e => send('error', 'Unhandled rejection: ' + describe(e.reason)));
  for (const [level, text] of early.splice(0)) send(level, text);
};
addEventListener('message', e => {
  if (e.source !== parentWindow) return;
  const m = e.data;
  if (m?.version !== 1) return;
  if (m.kind === 'hello' && !hello) {
    hello = m;
    if (hello.preview !== true) { stopEarly(); early.length = 0; }
    parentWindow.postMessage(m, '*');
  }
  if (m.kind !== 'component:port' || !hello || m.instance !== hello.instance || e.ports.length !== 1 || connected) return;
  connected = true;
  const port = e.ports[0];
  const pending = new Map();
  const listeners = new Map();
  // expose/unexpose get their own room (up to 32 keys coalesced in one tick), above the common 16 in flight.
  const call = (method, params = {}, room = 16) => new Promise((resolve, reject) => {
    if (pending.size >= room) return reject(new Error('component_busy'));
    const id = requestId();
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Object.assign(new Error('component_timeout'), {mayHaveActed: ['storage.set','storage.remove','http.request','jira.search','actions.propose'].includes(method)}));
    }, method === 'http.request' || method === 'jira.search' || method === 'actions.propose' ? 17000 : 11000);
    pending.set(id, { resolve, reject, timer });
    port.postMessage({version:1, kind:'request', requestId:id, method, params});
  });
  port.onmessage = event => {
    const message = event.data;
    if (message?.version !== 1) return;
    if (message.kind === 'response') {
      const request = pending.get(message.requestId);
      if (!request) return;
      pending.delete(message.requestId);
      clearTimeout(request.timer);
      if (message.result?.ok === true) request.resolve(message.result.value);
      else request.reject(Object.assign(new Error(message.result?.code || 'component_transport_failed'), {mayHaveActed: message.result?.mayHaveActed === true}));
    }
    if (message.kind === 'event') {
      for (const listener of listeners.get(message.event) || []) {
        // v1.3: a message listener's exception goes to the console (the studio's log in the preview), never further.
        try { listener(message.value); } catch (error) { if (message.event === 'message') { try { console.error(error); } catch {} } }
      }
    }
  };
  // v1.2 expose: only JSON data (null is a value), checked here before sending; the host checks everything again.
  // One message per key per tick (microtask), the last call wins; every call of the tick gets that message's result.
  const exposeKey = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;
  const exposeFail = code => { throw new Error(code); };
  const exposeJson = value => {
    const stack = [];
    const walk = (item, depth) => {
      if (item === null || typeof item === 'boolean' || typeof item === 'string') return;
      if (typeof item === 'number') { if (!Number.isFinite(item)) exposeFail('component_invalid_value'); return; }
      if (typeof item !== 'object' || depth + 1 > 32 || stack.includes(item)) exposeFail('component_invalid_value');
      if (!Array.isArray(item)) {
        const proto = Object.getPrototypeOf(item);
        if (Object.prototype.toString.call(item) !== '[object Object]' || (proto !== null && Object.getPrototypeOf(proto) !== null)) exposeFail('component_invalid_value');
      }
      stack.push(item);
      for (const child of Array.isArray(item) ? item : Object.values(item)) walk(child, depth + 1);
      stack.pop();
    };
    if (value === undefined) exposeFail('component_invalid_value');
    walk(value, 0);
    const json = JSON.stringify(value);
    if (new TextEncoder().encode(json).length > 65536) exposeFail('component_limit_exceeded');
    return json;
  };
  const exposing = new Map();
  let exposeQueued = false;
  // Last value wins also past the host's rate: an update the host dropped (dropped: true) is kept here, in the iframe
  // only, and sent once more ~100 ms later (one timer for every key), unless a newer update of that key came since.
  // seq: the newest update queued per key; a dropped answer of an older one is never resent.
  const exposeSeq = new Map();
  const exposeRetry = new Map();
  let exposeRetryTimer = 0;
  const exposeRetryFlush = () => {
    exposeRetryTimer = 0;
    const batch = [...exposeRetry.entries()];
    exposeRetry.clear();
    for (const [key, item] of batch) if (exposeSeq.get(key) === item.seq) call(item.method, item.params, 80).catch(() => {});
  };
  const exposeFlush = () => {
    exposeQueued = false;
    const batch = [...exposing.entries()];
    exposing.clear();
    for (const [key, item] of batch) {
      call(item.method, item.params, 80).then(value => {
        if (value && value.dropped === true && exposeSeq.get(key) === item.seq) {
          exposeRetry.set(key, item);
          if (!exposeRetryTimer) exposeRetryTimer = setTimeout(exposeRetryFlush, 100);
        }
        for (const waiter of item.waiters) waiter.resolve(value);
      }, error => { for (const waiter of item.waiters) waiter.reject(error); });
    }
  };
  const exposeQueue = (key, method, params) => new Promise((resolve, reject) => {
    const waiters = exposing.get(key)?.waiters || [];
    waiters.push({ resolve, reject });
    const seq = (exposeSeq.get(key) || 0) + 1;
    exposeSeq.set(key, seq);
    exposeRetry.delete(key);
    exposing.delete(key);
    exposing.set(key, { method, params, waiters, seq });
    if (!exposeQueued) { exposeQueued = true; queueMicrotask(exposeFlush); }
  });
  const expose = (key, value) => {
    try {
      if (typeof key !== 'string' || !exposeKey.test(key)) exposeFail('component_invalid_key');
      // A copy taken now: a later change to the object in the same tick does not leak into the message.
      return exposeQueue(key, 'expose', { key, value: JSON.parse(exposeJson(value)) });
    } catch (error) {
      return Promise.reject(error);
    }
  };
  expose.list = () => call('expose.list');
  Object.freeze(expose);
  const unexpose = key => {
    if (typeof key !== 'string' || !exposeKey.test(key)) return Promise.reject(new Error('component_invalid_key'));
    return exposeQueue(key, 'unexpose', { key });
  };
  Object.defineProperty(window, 'staticcore', { value: Object.freeze({
    expose,
    unexpose,
    workspace: Object.freeze({info: () => call('workspace.info')}),
    // v2 V5: targets()/dispatch() are the dispatch grant (only the agents linked to this card; each send is approved in
    // the host's band and answers a receipt; delivered, never "accepted").
    agents: Object.freeze({list: () => call('agents.list'), status: id => call('agents.status', {id}), context: id => call('agents.context', {id}),
      targets: () => call('dispatch.targets'),
      dispatch: (target, text, requestId = (crypto.randomUUID ? crypto.randomUUID() : ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)))) => call('dispatch.send', {requestId, target, text})}),
    // GT1 (§25): status() and diff({id, side} | {commit, id?}); ids come from status or a commit's file list.
    // GT2 (§25.12): targets() and bind(target | null).
    git: Object.freeze({log: (opts = {}) => call('git.log', opts), status: () => call('git.status'), diff: opts => call('git.diff', opts),
      targets: () => call('git.targets'), bind: target => call('git.bind', {target: target === undefined ? null : target})}),
    // v2 V6: the notes linked to this card ({id, label}) and an append to the end of one (approved in the host's band).
    notes: Object.freeze({targets: () => call('notes.targets'),
      append: (target, text, requestId = (crypto.randomUUID ? crypto.randomUUID() : ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)))) => call('notes.append', {requestId, target, text})}),
    storage: Object.freeze({get: key => call('storage.get', {key}), set: (key, value) => call('storage.set', {key, value}), remove: key => call('storage.remove', {key})}),
    http: Object.freeze({request: options => call('http.request', options)}),
    jira: Object.freeze({search: options => call('jira.search', options)}),
    settings: Object.freeze({get: () => call('settings.get'), status: () => call('settings.status')}),
    theme: Object.freeze({get: () => call('theme.get')}),
    // v2 V1: {count} of terminal cards linked to this card (no grant; never who); on('readers') when it changes.
    readers: Object.freeze({get: () => call('readers.get')}),
    // v2 V3: propose a declared action as the user (only inside a click or key in this page); the host shows its band
    // and the user approves there. Resolves with the receipt (pending first); on('actions') brings this card's receipts.
    actions: Object.freeze({
      propose: (key, params = {}, requestId = (crypto.randomUUID ? crypto.randomUUID() : ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)))) => navigator.userActivation && !navigator.userActivation.isActive ? Promise.reject(new Error('component_permission_denied')) : call('actions.propose', {requestId, key, params}),
      receipts: () => call('actions.receipts')
    }),
    secrets: Object.freeze({status: () => call('secrets.status')}),
    usage: Object.freeze({get: () => call('usage.get'), refresh: () => call('usage.refresh')}),
    // v1.6: only inside a user gesture (a click or key in this page); the host checks origin, grant and rate.
    open: url => navigator.userActivation && !navigator.userActivation.isActive ? Promise.reject(new Error('component_permission_denied')) : call('open', {url}),
    escape: () => port.postMessage({version:1, kind:'host.escape'}),
    // v1.3 'message': the host's envelope {id, from:{agentId, name, provider}, at, payload}; payload is untrusted data.
    // The host delivers only while this connection has at least one listener (on at the first, off after the last).
    on: (event, listener) => {
      if (!['theme','agents','workspace','settings','usage','readers','actions','git','message'].includes(event) || typeof listener !== 'function') throw new Error('component_protocol_invalid');
      const set = listeners.get(event) || new Set();
      const first = set.size === 0;
      set.add(listener);
      listeners.set(event, set);
      if (first) void call('on', {event}).catch(() => {});
      return () => {
        // Idempotent: a second call of the same unsubscribe never sends another off.
        if (!set.delete(listener)) return;
        if (!set.size) void call('off', {event}).catch(() => {});
      };
    }
  }) });
  port.start();
  if (hello.preview === true) relayConsole(port);
  const applyTheme = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    for (const [key, text] of Object.entries(value)) {
      if (/^--stcore-[a-z][a-z0-9-]*$/.test(key) && typeof text === 'string' && /^[a-zA-Z0-9#.,% ()-]{1,128}$/.test(text) && !/url|expression/i.test(text)) document.documentElement.style.setProperty(key, text);
    }
  };
  window.staticcore.on('theme', applyTheme);
});
parentWindow.postMessage({version:1, kind:'ready'}, '*');
`
export function componentCsp(instance: string) {
  const origin = `stcore-component://${instance}`
  return `default-src 'none'; script-src ${origin}; style-src ${origin} 'unsafe-inline'; img-src ${origin} data:; font-src ${origin}; connect-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'; object-src 'none'`
}
export function componentProtocol(bridge: ComponentBridge, theme: () => Record<string, string>) {
  return async (request: Request): Promise<Response> => {
    try {
      const raw = request.url
      if (/[\\%]/.test(raw) || raw.includes('/../') || raw.includes('/./')) throw new Error('component_forbidden')
      const url = new URL(raw)
      const value = bridge.get(url.hostname)
      if (!value || !value.frame || url.protocol !== 'stcore-component:' || url.username || url.password || url.port || url.hash) throw new Error('component_forbidden')
      if (!['GET', 'HEAD'].includes(request.method)) throw new Error('component_forbidden')
      const initial = url.pathname === '/index.html'
      if (initial && (value.loaded || url.search !== `?token=${value.token}`)) throw new Error('component_document_changed')
      // Consume synchronously, before the first filesystem await (parallel fetch/replay).
      if (initial && request.method === 'GET') {
        value.loaded = true
        value.token = ''
      }
      if (!initial && url.search) throw new Error('component_forbidden')
      let data: Uint8Array
      let mime: string
      if (url.pathname === '/__sdk/v1.js') {
        data = Buffer.from(componentSdk)
        mime = 'text/javascript; charset=utf-8'
      } else if (url.pathname === '/__sdk/theme.css') {
        const entries = Object.entries(theme())
        if (entries.some(([key, text]) => !/^--stcore-[a-z][a-z0-9-]*$/.test(key) || !/^[a-zA-Z0-9#.,% ()-]{1,128}$/.test(text) || /url|expression/i.test(text))) throw new Error('component_protocol_invalid')
        data = Buffer.from(`:root{${entries.map(([key, text]) => `${key}:${text}`).join(';')}}${COMPONENT_SCROLLBAR_CSS}`)
        mime = 'text/css; charset=utf-8'
      } else {
        // B1 (decision 7): a preview's draft, only past every check above and only for kind preview. A draft entry is
        // a validated flat text name (never component.json, never __sdk), looked up case-insensitively as the disk
        // would; the MIME comes from the requested name exactly as the disk path's would (no type: forbidden). Any
        // other path is the disk's, with its containment.
        const relative = url.pathname.slice(1)
        const drafted = value.kind === 'preview' ? value.draft?.get(relative.toLowerCase()) : undefined
        if (drafted) {
          if (!Object.hasOwn(types, path.extname(relative)) || types[path.extname(relative)] !== drafted.mime) throw new Error('component_forbidden')
          data = drafted.data
          mime = drafted.mime
        } else {
          const file = await readContained(value.pkg.root, relative)
          data = file.data
          mime = file.mime
        }
      }
      if (bridge.get(value.binding.instance) !== value) throw new Error('component_document_changed')
      value.bytes += data.byteLength
      if (value.bytes > 16 * 1024 * 1024) throw new Error('component_limit_exceeded')
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(data), { headers: {
        'Content-Type': mime,
        'Content-Security-Policy': componentCsp(value.binding.instance),
        'Access-Control-Allow-Origin': 'null',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      } })
    } catch {
      return new Response('component_forbidden', { status: 403, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } })
    }
  }
}
