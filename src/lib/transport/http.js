// SPDX-License-Identifier: Apache-2.0
// HTTP transport: GET api/<route>?… for reads, POST JSON for save and upload, server-sent events for others' saves.
// Paths are relative to the page, so the app can be served under any sub-path.
import { t } from '../i18n.js';

const POST = new Set(['save', 'upload']);
const url = (path) => new URL(path, location.href);

function query(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) if (v != null) p.set(k, typeof v === 'object' ? JSON.stringify(v) : v);
  return p;
}

async function once(route, params, timeout) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    let r;
    if (POST.has(route)) {
      const { form, ...body } = params;
      r = await fetch(url(`api/${route}?${query({ form })}`), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal,
      });
    } else {
      r = await fetch(url(`api/${route}?${query(params)}`), { signal: ctl.signal });
    }
    const j = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error(j?.error ?? r.statusText), { fromServer: true });
    return j;
  } catch (e) {
    if (e.fromServer) throw e;
    throw Object.assign(new Error(e.name === 'AbortError' ? t('transport.timeout') : t('transport.offline')), { retry: true });
  } finally {
    clearTimeout(timer);
  }
}

export async function call(route, params, { timeout, retries }) {
  for (let n = 1; ; n++) {
    try { return await once(route, params, timeout); } catch (e) {
      // only network failures are retried, never an answer from the server
      if (!e.retry || n >= retries) throw new Error(e.message);
    }
  }
}

// --- others' saves: one shared event stream (changeWorker.js) fanned out over a BroadcastChannel ---
let changes = null;
const listeners = { change: new Set(), presence: new Set() };
function startChanges() {
  if (changes) return;
  changes = new BroadcastChannel('formcraft-changes');
  changes.onmessage = (e) => listeners.change.forEach((f) => f(e.data));
  const events = url('api/events').href;
  if (typeof SharedWorker === 'function') {
    const w = new SharedWorker(new URL('./changeWorker.js', import.meta.url), { type: 'module', name: 'formcraft-changes' });
    w.port.start();
    w.port.postMessage({ url: events });
  } else {
    const s = new EventSource(events);
    s.onmessage = (ev) => listeners.change.forEach((f) => f(JSON.parse(ev.data)));
  }
}

// presence stays inside this browser: tabs see each other, other machines do not (the server has no presence channel)
let presence = null;
function startPresence() {
  if (presence) return;
  presence = new BroadcastChannel('formcraft-presence');
  presence.onmessage = (e) => listeners.presence.forEach((f) => f(e.data));
}

export function subscribe(channel, fn) {
  if (channel === 'change') startChanges();
  else if (channel === 'presence') startPresence();
  else return () => {};
  listeners[channel].add(fn);
  return () => listeners[channel].delete(fn);
}

export function publish(channel, value) {
  if (channel !== 'presence') return;
  startPresence();
  presence.postMessage(value);
}

/** Signed-in user when the server runs behind a gateway (--user-header), else null. */
export async function user() {
  try {
    const r = await fetch(url('api/user'), { cache: 'no-store' });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
