// SPDX-License-Identifier: Apache-2.0
// Backend routes as the app uses them (contract: skill/formcraft-backend/contract.md). Every call carries the form name.
import * as transport from './transport/index.js';

/** The open form: ?form=<name>, or whatever the app picks with useForm() (the first schema). */
export let FORM = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('form') : null;
export function useForm(name) { FORM = name; }

/** Key object → short text, e.g. {org:'demo', id:'P0001'} → "demo/P0001". */
export const keyText = (key) => (key ? Object.values(key).join('/') : '');
const sameKey = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const defined = (o) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v != null));

/** Read route; throws Error(message). */
export function call(route, params) {
  return transport.call(route, { form: FORM, ...defined(params) });
}

/** Save {key, changes, base, who, context}. Never retried: a second try would see its own first save as a conflict.
 *  Never throws: a failure comes back as {error}. */
export function save(body) {
  return transport.call('save', { form: FORM, ...body }, { timeout: 15_000, retries: 1 }).catch((e) => ({ error: e.message }));
}

/** Others' saves of one record (the own ones, by who.id, are left out). */
export function onChange(key, myId, fn) {
  return transport.subscribe('change', (v) => {
    if (v?.type === 'change' && v.form === FORM && sameKey(v.key, key) && v.who?.id !== myId) fn(v);
  });
}

/** Search a reference table: every word must match some column; exact id matches first (the backend decides). */
export function search(table, q, { limit = 50 } = {}) {
  return call('search', { table, q, limit });
}

export function fetchRow(table, key) {
  return call('fetch', { table, key });
}

// --- attachments: sent in chunks as soon as a file is picked; the save then refers to the upload id ---
// 512 KiB keeps every message under the 1 MiB that WebSocket gateways commonly allow.
export const UPLOAD_CHUNK = 512 * 1024;
async function base64(blob) {
  const b = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
// crypto.randomUUID needs https; getRandomValues also works on plain http in a LAN
const uploadId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');

/** Send a file; progress(fraction) after each chunk. Returns the upload id for the field value {upload, …}. */
export async function upload(blob, progress) {
  const id = uploadId(), parts = Math.max(1, Math.ceil(blob.size / UPLOAD_CHUNK));
  for (let part = 0; part < parts; part++) {
    const data = await base64(blob.slice(part * UPLOAD_CHUNK, (part + 1) * UPLOAD_CHUNK));
    await transport.call('upload', { form: FORM, upload: id, part, parts, data }, { timeout: 20_000, retries: 2 });
    progress?.((part + 1) / parts);
  }
  return id;
}

const urls = new Map(); // sha|variant → Promise<object URL | null>
/** Object URL of a stored attachment. 'thumb' falls back to the full file when the backend has no thumbnail. */
export function attachmentUrl(key, field, sha, variant = 'thumb') {
  const id = `${sha}|${variant}`;
  if (!urls.has(id)) {
    const p = (async () => {
      if (variant === 'thumb') {
        const r = await call('attachment', { key, field, variant });
        if (!r) return null;
        if (r.needFull) return attachmentUrl(key, field, sha, 'full');
        return URL.createObjectURL(new Blob([bytes(r.data)], { type: r.mime }));
      }
      const chunks = [];
      let offset = 0, r;
      do {
        r = await call('attachment', { key, field, variant, offset });
        if (!r) return null;
        chunks.push(bytes(r.data));
        offset += chunks.at(-1).length;
      } while (!r.done && chunks.at(-1).length);
      return URL.createObjectURL(new Blob(chunks, { type: r.mime }));
    })();
    p.catch(() => urls.delete(id));
    urls.set(id, p);
  }
  return urls.get(id);
}
