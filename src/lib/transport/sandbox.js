// SPDX-License-Identifier: Apache-2.0
// Sandbox transport: the reference backend runs inside the browser (sandboxWorker.js). One SharedWorker serves every
// tab of the site, so two tabs edit the same records and see each other's saves and presence, as two people would.
// Browsers without SharedWorker get a dedicated Worker: everything works, but each tab is on its own.
import { t } from '../i18n.js';

let port = null, nextId = 1;
const pending = new Map();
const listeners = { change: new Set(), presence: new Set() };

function connect() {
  if (port) return port;
  // the URL must be written inside each constructor call: that is how Vite finds and bundles the worker
  if (typeof SharedWorker === 'function') {
    port = new SharedWorker(new URL('./sandboxWorker.js', import.meta.url), { type: 'module', name: 'formcraft-sandbox' }).port;
    port.start();
  } else {
    port = new Worker(new URL('./sandboxWorker.js', import.meta.url), { type: 'module', name: 'formcraft-sandbox' });
  }
  port.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ind') {
      if (m.channel === 'reset') return location.reload(); // another tab reset the sandbox
      return listeners[m.channel]?.forEach((f) => f(m.value));
    }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.value); else p.reject(new Error(m.error));
  };
  return port;
}

// Svelte state proxies cannot be posted: plain data only
const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function call(route, params, { timeout }) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    // the first call waits for the worker to build its data: allow more time than for a network round trip
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(t('transport.timeout'))); }, Math.max(timeout, 30_000));
    pending.set(id, { resolve, reject, timer });
    connect().postMessage({ type: 'req', id, route, params: plain(params) });
  });
}

export function subscribe(channel, fn) {
  if (!listeners[channel]) return () => {};
  connect();
  listeners[channel].add(fn);
  return () => listeners[channel].delete(fn);
}

export function publish(channel, value) {
  connect().postMessage({ type: 'pub', channel, value: plain(value) });
}

export const user = async () => null;

/** Clear the stored sandbox and reload every page from the demo data. */
export function reset() {
  return call('_reset', {}, { timeout: 10_000 }).then(() => location.reload());
}
