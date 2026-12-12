// SPDX-License-Identifier: Apache-2.0
// FormCraft reference backend: the whole backend contract (skill/formcraft-backend/contract.md) in memory, no database.
// Pure JavaScript: runs in Node (server/memory.mjs loads files) and in the browser (the sandbox's SharedWorker).
// Use it as the template for your own backend: replace the three stores (records, attachments, lookup tables) with calls
// to your own system and keep the shapes of the answers.
//
//   createMemoryBackend({ schemas, data, context, sha256, now })
//     schemas   array of form schemas (only those with source.key get a backend)
//     data      { <form>: { records: [...], tables: { <table>: [...] } } }   (tools/demo-data.mjs, tools/schema-from-db.mjs)
//     context   value of source.context for new records (e.g. the organisation)
//     sha256    async (Uint8Array) → hex string (Node: node:crypto, browser: crypto.subtle)
//   → { ROUTES, query(route, params), save(form, body, who), translateError, close, snapshot(), restore(snapshot) }
import { run, searchText } from '../src/lib/query.js';
import { KINDS, IMAGE_KINDS, detectContent, detect, detectMessage } from '../src/lib/fileKinds.js';

export const IMAGE_MAX = 25 << 20, FILE_MAX = 100 << 20, THUMB_MAX = 256 << 10, UPLOAD_CHUNK = 512 << 10;
const UPLOAD_TTL = 15 * 60_000, UPLOADS_MAX_BYTES = 200 << 20;
const ATTACHMENT = new Set(['image', 'file']);

// --- bytes ⇄ base64 without Buffer ---
export function toBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(b64) {
  const s = atob(String(b64 ?? ''));
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}
function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// a numeric parameter from the client: an integer within limits, else the default
export const int = (x, min, max, d) => { const n = Math.floor(Number(x)); return x != null && x !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };

const fieldsOf = (s) => s.sections.flatMap((x) => x.fields);
const listFields = (s) => fieldsOf(s).filter((k) => k.type !== 'rows' && !ATTACHMENT.has(k.type));
// HTTP sends objects as JSON text, other transports as objects
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v ?? null);
const labelOf = (k) => (typeof k.label === 'object' && k.label ? k.label.en ?? Object.values(k.label)[0] : k.label) ?? k.name;

// field-level comparison: '' = missing, empty row cells dropped, object key order ignored
function normal(v) {
  if (v === '' || v === undefined) return null;
  if (Array.isArray(v)) return v.map((r) => Object.fromEntries(Object.entries(r).filter(([, x]) => x != null && x !== '').sort()));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort());
  return v;
}
export const same = (a, b) => JSON.stringify(normal(a)) === JSON.stringify(normal(b));

export function createMemoryBackend({ schemas, data = {}, context = 'demo', sha256, now = () => Date.now() }) {
  if (typeof sha256 !== 'function') throw new Error('sha256 function required');

  // --- stores: form → { s, records: Map(keyText → { values, version, who }), tables, attachments: Map, list } ---
  const forms = new Map();
  const keyText = (s, a) => JSON.stringify(s.source.key.map((x) => a?.[x] ?? null));
  for (const s of schemas) {
    if (!s.source?.key) continue;
    const d = data[s.name] ?? {};
    const records = new Map();
    for (const t of d.records ?? []) {
      const { _key, ...values } = t;
      records.set(keyText(s, _key ?? t), { values, version: 1 });
    }
    forms.set(s.name, { s, records, tables: d.tables ?? {}, attachments: new Map(), list: null });
  }
  function form(name) {
    const l = forms.get(name);
    if (!l) throw new Error(`unknown form ${name}`);
    return l;
  }
  // key column value from the form's values: through a reference field (offer.part = { org, id } → 'P0001') or directly
  function columnValue(s, values, column) {
    for (const k of fieldsOf(s)) {
      if (k.type !== 'reference') continue;
      const from = k.reference.map?.[column];
      if (from != null && column !== s.source.context) return values[k.name]?.[from] ?? null;
    }
    return values[column] ?? null;
  }
  const keyObject = (s, values) => Object.fromEntries(s.source.key.map((x) => [x, columnValue(s, values, x)]));

  // --- list rows ---
  const otherForm = (table) => [...forms.values()].find((x) => x.s.source.table === table);
  function referenced(l, k, value) {
    if (!value) return null;
    const r = k.reference;
    // the referenced table is another form (its live state) or a lookup table from the data file
    const other = otherForm(r.table);
    if (other) return other.records.get(keyText(other.s, value))?.values ?? null;
    return (l.tables[r.table] ?? []).find((x) => r.key.every((a) => String(x[a]) === String(value[a]))) ?? null;
  }
  const fill = (template, r) => (r ? String(template ?? '').replace(/\{(\w+)\}/g, (_, x) => r[x] ?? '').trim() : undefined);
  function listRow(l, key, values) {
    const o = { _key: key };
    for (const k of listFields(l.s)) o[k.name] = k.type === 'reference' ? fill(k.reference.display, referenced(l, k, values[k.name])) : values[k.name];
    return o;
  }
  // derived cache, rebuilt on demand; never stored
  function list(l) {
    if (!l.list) {
      const names = listFields(l.s).map((k) => k.name);
      l.list = [...l.records.values()].map(({ values }) => {
        const r = listRow(l, keyObject(l.s, values), values);
        r._search = searchText(r, names);
        return r;
      });
    }
    return l.list;
  }
  const withoutSearch = ({ _search, ...r }) => r;
  // unknown filter and sort fields are ignored, as in SQL backends that build conditions from the schema only
  function queryOf(l, p) {
    const names = new Set(listFields(l.s).map((k) => k.name));
    const filter = Object.fromEntries(Object.entries(parse(p.filter) ?? {}).filter(([k, c]) => names.has(k) && c && typeof c === 'object'));
    const sort = (parse(p.sort) ?? []).filter((x) => names.has(x?.field));
    return { search: String(p.search ?? ''), filter, sort };
  }

  function describe(l, k, key) {
    const x = l.attachments.get(`${k.name}|${keyText(l.s, key)}`);
    if (!x) return undefined;
    return k.type === 'image'
      ? { sha: x.sha, mime: x.mime, width: x.width, height: x.height, bytes: x.data.length, name: x.name }
      : { sha: x.sha, mime: x.mime, kind: x.kind, bytes: x.data.length, name: x.name };
  }
  function record(l, key) {
    const t = l.records.get(keyText(l.s, key));
    if (!t) return null;
    const e = { ...structuredClone(t.values), _key: keyObject(l.s, t.values), _version: t.version };
    for (const k of fieldsOf(l.s)) if (ATTACHMENT.has(k.type)) e[k.name] = describe(l, k, e._key);
    return e;
  }

  // --- chunked uploads (images and files) ---
  const uploads = new Map();
  function fromUpload(id) {
    const x = uploads.get(id);
    if (!x) throw new Error('Upload expired or unknown, send the file again');
    if (x.parts.filter(Boolean).length !== x.count) throw new Error('Upload is not complete');
    return concat(x.parts);
  }
  async function attachment(k, v) {
    const bytes = fromUpload(v.upload);
    const name = typeof v.name === 'string' ? v.name.slice(0, 200) : null;
    const max = k.type === 'image' ? IMAGE_MAX : Math.min(FILE_MAX, (k.max ?? 25) << 20);
    const label = labelOf(k);
    if (bytes.length > max) throw new Error(`${label}: file is over ${max >> 20} MB`);
    const sha = await sha256(bytes);
    if (k.type === 'image') {
      const kind = detectContent(bytes, null, IMAGE_KINDS);
      if (!kind) throw new Error(`${label}: not a JPEG, PNG, WebP or GIF image`);
      const thumb = v.thumb ? fromBase64(v.thumb) : null;
      if (thumb && (thumb.length > THUMB_MAX || !detectContent(thumb, null, IMAGE_KINDS))) throw new Error(`${label}: thumbnail is not valid`);
      const size = (x) => (Number.isInteger(x) && x > 0 && x < 100_000 ? x : null);
      return { data: bytes, mime: KINDS[kind].mime, thumb, width: size(v.width), height: size(v.height), sha, name, upload: v.upload };
    }
    const d = detect(bytes, name, k.types);
    if (d.error) throw new Error(`${label}: ${detectMessage(d)}`);
    return { data: bytes, mime: KINDS[d.kind]?.mime ?? 'application/octet-stream', kind: d.kind, sha, name, upload: v.upload };
  }

  // --- save ---
  async function save(name, body, who) {
    try {
      const l = form(name);
      const s = l.s;
      const { changes = {}, base = {} } = body ?? {};
      const K = Object.fromEntries(fieldsOf(s).map((k) => [k.name, k]));
      const current = body.key ? record(l, parse(body.key)) : null;
      if (body.key && !current) throw new Error('The record has been deleted');
      const accepted = {}, conflicts = {};
      for (const [n, v] of Object.entries(changes)) {
        if (!K[n]) continue;
        if (current && !same(current[n], base[n])) conflicts[n] = current[n] ?? null;
        else accepted[n] = v;
      }
      // nothing accepted on a saved record: no write, version and who stay as they are
      if (current && !Object.keys(accepted).length) return { accepted: {}, conflicts, key: current._key, version: current._version, created: false };
      // a reference must point to a row of the record's own context (also for new records)
      // the context comes from the stored record or the server's setting, never from the client
      const ownContext = current ? current[s.source.context] ?? columnValue(s, current, s.source.context) : context;
      for (const [n, v] of Object.entries(accepted)) {
        const ctxCol = K[n].type === 'reference' && s.source.context ? K[n].reference.map?.[s.source.context] : null;
        if (ctxCol && v?.[ctxCol] != null && v[ctxCol] !== ownContext) throw new Error(`${labelOf(K[n])}: a reference to a row of another context is not allowed`);
      }
      // all checks first, then all changes at once (like a transaction)
      const files = {};
      for (const [n, v] of Object.entries(accepted)) if (ATTACHMENT.has(K[n].type) && v) files[n] = await attachment(K[n], v);
      const values = current ? structuredClone(l.records.get(keyText(s, current._key)).values) : {};
      for (const [n, v] of Object.entries(accepted)) if (!ATTACHMENT.has(K[n].type)) { if (v === '' || v == null) delete values[n]; else values[n] = v; }
      let key;
      if (current) {
        for (const a of s.source.key) if (columnValue(s, values, a) !== current._key[a]) throw new Error(`Key field ${K[a] ? labelOf(K[a]) : a} cannot change on a saved record`);
        key = current._key;
      } else {
        if (s.source.context) values[s.source.context] = context;
        for (const a of s.source.key) if (columnValue(s, values, a) == null || columnValue(s, values, a) === '') throw new Error(`Required column ${a} is missing`);
        key = keyObject(s, values);
        if (l.records.has(keyText(s, key))) throw new Error(`A record with the same key already exists (${Object.values(key).join('/')})`);
      }
      for (const k of fieldsOf(s)) if (k.required && !ATTACHMENT.has(k.type) && k.type !== 'rows' && (values[k.name] == null || values[k.name] === ''))
        throw new Error(`Required column ${k.name} is missing`);
      const kt = keyText(s, key);
      const version = (l.records.get(kt)?.version ?? 0) + 1;
      l.records.set(kt, { values, version, who: `formcraft:${who ?? body.who?.name ?? 'unknown'}` });
      for (const [n, v] of Object.entries(accepted)) {
        if (!ATTACHMENT.has(K[n].type)) continue;
        const id = `${n}|${kt}`;
        if (v) { const { upload, ...x } = files[n]; l.attachments.set(id, x); } else l.attachments.delete(id);
      }
      // the write is done: now the uploads can go
      for (const f of Object.values(files)) uploads.delete(f.upload);
      // reference displays in other forms may show this record
      for (const x of forms.values()) x.list = null;
      const saved = record(l, key);
      return { accepted: Object.fromEntries(Object.keys(accepted).map((n) => [n, saved[n] ?? null])), conflicts, key, version, created: !body.key };
    } catch (e) {
      return { error: e.message };
    }
  }

  // --- routes ---
  // search and fetch see only rows of the server's context (never a context sent by the client)
  const inContext = (s, r) => {
    const col = s.source.context ? r.map?.[s.source.context] : null;
    return col ? (x) => String(x[col]) === String(context) : () => true;
  };
  const refField = (s, table) => fieldsOf(s).find((k) => k.type === 'reference' && k.reference.table === table)?.reference;
  const routes = {
    query(p) {
      const l = form(p.form);
      const t = run(list(l), queryOf(l, p));
      const offset = int(p.offset, 0, 1e9, 0), limit = int(p.limit, 1, 20000, 50);
      return { rows: t.slice(offset, offset + limit).map(withoutSearch), matched: t.length, total: l.records.size };
    },
    position(p) {
      const l = form(p.form);
      const a = keyText(l.s, parse(p.key));
      return { position: run(list(l), queryOf(l, p)).findIndex((r) => keyText(l.s, r._key) === a) };
    },
    record(p) {
      return record(form(p.form), parse(p.key));
    },
    search(p) {
      const l = form(p.form);
      const r = refField(l.s, p.table);
      if (!r) throw new Error('unknown table');
      const other = otherForm(r.table);
      const rows = (other ? [...other.records.values()].map((t) => t.values) : (l.tables[r.table] ?? [])).filter(inContext(l.s, r));
      const cols = [...new Set([...r.key, ...(r.columns ?? []).map((x) => x.name)])];
      const words = String(p.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const hits = rows.filter((x) => words.every((w) => cols.some((c) => String(x[c] ?? '').toLowerCase().includes(w))));
      // single word: exact matches first
      if (words.length === 1) hits.sort((a, b) => +!cols.some((c) => String(a[c] ?? '').toLowerCase() === words[0]) - +!cols.some((c) => String(b[c] ?? '').toLowerCase() === words[0]));
      const limit = int(p.limit, 1, 200, 50);
      return { rows: hits.slice(0, limit).map((x) => Object.fromEntries(cols.map((c) => [c, x[c] ?? null]))), matched: hits.length };
    },
    fetch(p) {
      const l = form(p.form);
      // only tables a reference field of this form points to
      const r = refField(l.s, p.table);
      if (!r) throw new Error('unknown table');
      const a = parse(p.key);
      // match on the reference's key columns only, answer with its own columns only
      if (!a || typeof a !== 'object' || r.key.some((x) => a[x] == null)) return null;
      const cols = [...new Set([...r.key, ...(r.columns ?? []).map((x) => x.name)])];
      const other = otherForm(p.table);
      const t = other ? other.records.get(keyText(other.s, a)) : null;
      const row = other ? (t ? { ...t.values, ...keyObject(other.s, t.values) } : null)
        : (l.tables[p.table] ?? []).find((x) => r.key.every((k) => String(x[k]) === String(a[k]))) ?? null;
      return row && inContext(l.s, r)(row) ? Object.fromEntries(cols.map((c) => [c, row[c] ?? null])) : null;
    },
    attachment(p) {
      const l = form(p.form);
      const k = fieldsOf(l.s).find((x) => x.name === p.field && ATTACHMENT.has(x.type));
      if (!k) throw new Error('unknown field');
      const x = l.attachments.get(`${k.name}|${keyText(l.s, parse(p.key))}`);
      if (!x) return null;
      if (p.variant !== 'full' && k.type === 'image') {
        const d = x.thumb ?? (x.data.length <= UPLOAD_CHUNK ? x.data : null);
        if (!d) return { needFull: true, bytes: x.data.length };
        return { mime: KINDS[detectContent(d, null, IMAGE_KINDS)].mime, data: toBase64(d), offset: 0, bytes: d.length, done: true };
      }
      const offset = int(p.offset, 0, 2 ** 31 - 1, 0);
      const d = x.data.subarray(offset, offset + UPLOAD_CHUNK);
      return { mime: x.mime, data: toBase64(d), offset, bytes: x.data.length, done: offset + d.length >= x.data.length };
    },
    upload(p) {
      const id = p.upload, n = +p.part, count = +p.parts;
      if (!/^[0-9a-f-]{16,64}$/.test(id ?? '')) throw new Error('bad upload id');
      if (!Number.isInteger(count) || count < 1 || count > Math.ceil(FILE_MAX / UPLOAD_CHUNK) || !Number.isInteger(n) || n < 0 || n >= count) throw new Error('bad part');
      let bytes;
      try { bytes = fromBase64(p.data); } catch { throw new Error('bad part'); }
      if (!bytes.length || bytes.length > UPLOAD_CHUNK) throw new Error('bad part');
      const t = now();
      for (const [u, x] of uploads) if (t - x.time > UPLOAD_TTL) uploads.delete(u);
      const x = uploads.get(id) ?? { parts: [], count, time: t };
      if (x.count !== count) throw new Error('bad part');
      const held = [...uploads.values()].reduce((s, u) => s + u.parts.reduce((a, b) => a + (b?.length ?? 0), 0), 0);
      if (held + bytes.length > UPLOADS_MAX_BYTES) throw new Error('Too many uploads in progress, try again later');
      x.parts[n] = bytes;
      x.time = t;
      uploads.set(id, x);
      return { received: x.parts.filter(Boolean).length };
    },
  };

  return {
    ROUTES: Object.keys(routes),
    async query(route, params = {}) {
      if (!Object.hasOwn(routes, route)) throw new Error(`no route ${route}`);
      return routes[route](params);
    },
    save,
    translateError: (e) => e.message,
    close() {},
    /** Structured-cloneable state for persistence (sandbox: IndexedDB). */
    snapshot() {
      return Object.fromEntries([...forms].map(([n, l]) => [n, { records: [...l.records], attachments: [...l.attachments] }]));
    },
    restore(snap) {
      for (const [n, x] of Object.entries(snap ?? {})) {
        const l = forms.get(n);
        if (!l) continue;
        l.records = new Map(x.records);
        l.attachments = new Map(x.attachments);
        l.list = null;
      }
    },
  };
}
