// SPDX-License-Identifier: Apache-2.0
// The sandbox backend: server/memory-core.js with the bundled demo schemas and data, kept in IndexedDB so a reload
// or a second visit finds the visitor's own edits. Messages from tabs:
//   {type:'req', id, route, params} → {id, ok, value | error}
//   {type:'pub', channel:'presence', value}  passed on to the other tabs
// Saves are pushed to every tab as {type:'ind', channel:'change', value:{type:'change', form, key, fields, who, version}}.
import { createMemoryBackend } from '../../../server/memory-core.js';

const schemaFiles = import.meta.glob('../../schemas/*.json', { eager: true, import: 'default' });
const dataFiles = import.meta.glob('../../schemas/data/*.json', { eager: true, import: 'default' });
const schemas = Object.values(schemaFiles);
const data = Object.fromEntries(Object.entries(dataFiles).map(([p, d]) => [p.split('/').pop().replace(/\.json$/, ''), d]));

// fingerprint of the bundled schemas and demo data: a stored sandbox from an older release is dropped, not mixed in
const BUILD = (() => {
  let h = 0x811c9dc5;
  for (const c of JSON.stringify([schemas, data])) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(16);
})();

const sha256 = async (bytes) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (x) => x.toString(16).padStart(2, '0')).join('');

// --- IndexedDB: one store, one key holding the backend's snapshot ---
const DB = 'formcraft-sandbox', STORE = 'state', KEY = 'snapshot';
function db() {
  return new Promise((ok, fail) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
}
async function idb(mode, f) {
  const d = await db();
  return new Promise((ok, fail) => {
    const tx = d.transaction(STORE, mode);
    const r = f(tx.objectStore(STORE));
    tx.oncomplete = () => { d.close(); ok(r?.result); };
    tx.onerror = () => { d.close(); fail(tx.error); };
  });
}

const fresh = () => createMemoryBackend({ schemas, data: structuredClone(data), context: 'demo', sha256 });
let ready = (async () => {
  const backend = fresh();
  try {
    const snap = await idb('readonly', (s) => s.get(KEY));
    if (snap?.build === BUILD) backend.restore(snap.state);
  } catch { /* private mode or storage blocked: the sandbox still works, it just forgets on reload */ }
  return backend;
})();

let saveTimer = null;
function persist(backend) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { idb('readwrite', (s) => s.put({ build: BUILD, state: backend.snapshot() }, KEY)).catch(() => {}); }, 500);
}

const ports = new Set();
const send = (p, m) => { try { p.postMessage(m); } catch { ports.delete(p); } };
const everyone = (m, except) => { for (const p of ports) if (p !== except) send(p, m); };

async function handle(port, m) {
  if (m.type === 'pub') return everyone({ type: 'ind', channel: m.channel, value: m.value }, port);
  if (m.type !== 'req') return;
  const backend = await ready;
  try {
    let value;
    if (m.route === '_reset') {
      clearTimeout(saveTimer);
      await idb('readwrite', (s) => s.delete(KEY)).catch(() => {});
      ready = Promise.resolve(fresh());
      everyone({ type: 'ind', channel: 'reset', value: null }, port);
      value = { reset: true };
    } else if (m.route === 'save') {
      const { form, ...body } = m.params ?? {};
      value = await backend.save(form, body);
      if (!value.error && Object.keys(value.accepted ?? {}).length) {
        persist(backend);
        everyone({ type: 'ind', channel: 'change', value: { type: 'change', form, key: value.key, fields: value.accepted, who: body.who ?? null, version: value.version } });
      }
    } else {
      value = await backend.query(m.route, m.params ?? {});
    }
    send(port, { id: m.id, ok: true, value });
  } catch (e) {
    send(port, { id: m.id, ok: false, error: backend.translateError(e) });
  }
}

function attach(port) {
  ports.add(port);
  port.onmessage = (e) => handle(port, e.data);
}

if ('onconnect' in self) self.onconnect = (e) => { const p = e.ports[0]; attach(p); p.start(); };
else attach(self); // dedicated Worker fallback: the worker scope itself is the port
