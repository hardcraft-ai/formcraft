// SPDX-License-Identifier: Apache-2.0
// WebSocket transport, generic protocol (JSON text frames):
//   client → server  {id, type:'req', route, params}           a backend call
//                    {type:'pub', channel, value}               presence; the server passes it on to the others
//   server → client  {id, type:'res', ok:true, value}
//                    {id, type:'res', ok:false, error:{code, message}}
//                    {type:'ind', channel, value}               push: 'change' (saves), 'presence'
//                    {type:'hello', value:{user, name}}         optional, who the gateway says this is
// Reconnects by itself with backoff. A close with code 4401 means "not signed in": no retry; if VITE_FC_LOGIN_URL is set
// the page goes there with ?return=<this page>.
import { t } from '../i18n.js';

const env = import.meta.env ?? {};
const address = () => {
  if (env.VITE_FC_WS_URL) return env.VITE_FC_WS_URL;
  const u = new URL('ws', location.href);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.href;
};

let ws = null, open = false, signedOut = false, attempt = 0, nextId = 1;
const pending = new Map();   // id → {resolve, reject, timer}
const waiting = [];          // frames waiting for the connection
const listeners = { change: new Set(), presence: new Set() };
let hello = null, helloWaiters = [], helloSettled = false;

function connect() {
  if (ws || signedOut) return;
  ws = new WebSocket(address());
  ws.onopen = () => {
    open = true; attempt = 0;
    for (const f of waiting.splice(0)) ws.send(f);
    // the gateway sends hello right away if it has one; don't keep user() waiting forever otherwise
    setTimeout(() => { helloSettled = true; if (!hello) helloWaiters.splice(0).forEach((f) => f(null)); }, 1500);
  };
  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === 'res') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.value);
      else p.reject(Object.assign(new Error(m.error?.message ?? m.error?.code ?? 'error'), { code: m.error?.code }));
    } else if (m.type === 'ind') {
      listeners[m.channel]?.forEach((f) => f(m.value));
    } else if (m.type === 'hello') {
      hello = m.value ?? null;
      helloSettled = true;
      helloWaiters.splice(0).forEach((f) => f(hello));
    }
  };
  ws.onclose = (e) => {
    ws = null; open = false;
    if (e.code === 4401) {
      signedOut = true;
      for (const [id, p] of pending) { clearTimeout(p.timer); p.reject(Object.assign(new Error(t('transport.signedOut')), { code: 'auth' })); pending.delete(id); }
      if (env.VITE_FC_LOGIN_URL) location.assign(`${env.VITE_FC_LOGIN_URL}?return=${encodeURIComponent(location.href)}`);
      return;
    }
    // requests in flight are lost with the socket; they fail now instead of waiting for their timeout
    for (const [id, p] of pending) { clearTimeout(p.timer); p.reject(Object.assign(new Error(t('transport.offline')), { code: 'connection' })); pending.delete(id); }
    const delay = Math.min(10_000, 500 * 2 ** attempt++);
    setTimeout(connect, delay);
  };
}

function send(frame) {
  connect();
  const s = JSON.stringify(frame);
  if (open) ws.send(s); else waiting.push(s);
}

function once(route, params, timeout) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Object.assign(new Error(t('transport.timeout')), { code: 'timeout' }));
    }, timeout);
    pending.set(id, { resolve, reject, timer });
    send({ id, type: 'req', route, params });
  });
}

export async function call(route, params, { timeout, retries }) {
  for (let n = 1; ; n++) {
    try { return await once(route, params, timeout); } catch (e) {
      if (e.code === 'forbidden') throw new Error(t('transport.forbidden', { route }));
      // a timeout or a dropped connection may be retried; a refusal from the backend is final
      if (!(e.code === 'timeout' || e.code === 'connection') || n >= retries) throw new Error(e.message);
    }
  }
}

export function subscribe(channel, fn) {
  if (!listeners[channel]) return () => {};
  connect();
  listeners[channel].add(fn);
  return () => listeners[channel].delete(fn);
}

export function publish(channel, value) {
  if (open) ws.send(JSON.stringify({ type: 'pub', channel, value }));
  else connect(); // presence is a heartbeat: a lost one is replaced by the next
}

export function user() {
  connect();
  if (helloSettled) return Promise.resolve(hello);
  return new Promise((ok) => helloWaiters.push(ok));
}

if (typeof document !== 'undefined') {
  // a sleeping laptop's socket may look open but be dead: reconnect quickly when the tab is shown again
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !ws && !signedOut) { attempt = 0; connect(); } });
}
