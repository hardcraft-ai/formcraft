// SPDX-License-Identifier: Apache-2.0
// FormCraft PostgreSQL backend: query, record, reference search and save of the forms in src/schemas against a database.
// Same contract as server/memory.mjs (skill/formcraft-backend/contract.md); generate the schemas from the database with
// tools/schema-from-db.mjs, and the attachment tables with tools/attachments.sql.
//
// Configuration (environment):
//   FC_DATABASE_URL        connection string, libpq style incl. hostaddr (else PGHOST, PGUSER, PGPASSWORD, PGDATABASE)
//   FC_PG_SCHEMA           database schema of the tables (default public)
//   FC_CONTEXT             source.context value for new records (default demo)
//   FC_PG_WHO_SETTING      session setting your triggers read the writer from, e.g. app.who (default: not set)
//   FC_PG_VERSION_COLUMN   row version column kept by a trigger, served as _version (default version)
//   FC_SCHEMAS             schema folder (default src/schemas)
//
//   query    { form, search, filter, sort, offset, limit } → { rows: [{_key, field: display value…}], matched, total }
//   position { form, key, search, filter, sort }          → { position }
//   record   { form, key }                                → record in form shape (+ _key, _version)
//   search   { form, table, q, limit, context }           → { rows, matched }  reference search
//   fetch    { form, table, key, context }                → referenced row
//   attachment { form, key, field, variant: thumb|full, offset } → { mime, data (base64), offset, bytes, done } | null
//   upload   { upload, part, parts, data (base64) }       → { received }  image or file in chunks before the save
//   save(form, { key|null, changes, base, who, context }, who) → { accepted, conflicts, key, version, created } | { error }
//            Field-level optimistic locking: a field is saved if its stored value still equals its base value.
// Params are plain objects; filter, sort and key may be objects or JSON text (the HTTP query string form).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import { parse as parseConnection } from 'pg-connection-string';
import { t } from '../src/lib/i18n.js';
import { detectMessage, fieldLabel as labelOf } from '../src/lib/messages.js';
import { KINDS, IMAGE_KINDS, detectContent, detect, kindFromMime } from '../src/lib/fileKinds.js';

const ROOT = new URL('../', import.meta.url).pathname;
const config = {
  url: process.env.FC_DATABASE_URL,
  schema: process.env.FC_PG_SCHEMA ?? 'public',
  context: process.env.FC_CONTEXT ?? 'demo',
  whoSetting: process.env.FC_PG_WHO_SETTING || null,
  versionColumn: process.env.FC_PG_VERSION_COLUMN ?? 'version',
  schemas: path.resolve(ROOT, process.env.FC_SCHEMAS ?? 'src/schemas'),
};
// The connection string as libpq reads it, also its hostaddr: connect to that address, check the TLS certificate against
// the host name (postgresql://user@db.example.org/app?hostaddr=10.0.0.5&sslmode=verify-full&sslrootcert=ca.pem).
function connection(url) {
  if (!url) return {};
  const u = new URL(url);
  const hostaddr = u.searchParams.get('hostaddr');
  if (!hostaddr) return { connectionString: url };
  u.searchParams.delete('hostaddr');
  const c = parseConnection(u.href);
  return { ...c, host: hostaddr, ssl: c.ssl && typeof c.ssl === 'object' ? { ...c.ssl, servername: u.hostname } : c.ssl };
}
let pool = null;
function db() {
  // search_path = the tables' schema, so triggers that name their own tables unqualified (e.g. a history table) work
  if (!pool) pool = new pg.Pool({ ...connection(config.url), max: 4,
    options: `-c search_path=${id(config.schema)},public` });
  return pool;
}
// dates as text (form shape), numeric and bigint as numbers
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(1700, (v) => (v == null ? null : Number(v)));
pg.types.setTypeParser(20, (v) => (v == null ? null : Number(v)));

const id = (s) => '"' + String(s).replace(/"/g, '""') + '"';
// a numeric parameter from the client: an integer within limits, else the default (never pasted into SQL as text)
const int = (x, min, max, d) => { const n = Math.floor(Number(x)); return x != null && x !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
// LIKE pattern: the user's % and _ are letters, not wildcards (the default ESCAPE is backslash)
const containsPattern = (x) => `%${String(x).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
const T = (table) => `${id(config.schema)}.${id(table)}`;
const schemas = new Map();
function schemaOf(form) {
  if (!/^[a-z_][a-z0-9_]*$/.test(form ?? '')) throw new Error('unknown form');
  if (!schemas.has(form)) schemas.set(form, JSON.parse(readFileSync(path.join(config.schemas, `${form}.json`), 'utf8')));
  return schemas.get(form);
}
const fieldsOf = (s) => s.sections.flatMap((x) => x.fields);
const ATTACHMENT = new Set(['image', 'file']); // in their own tables, not on the list
const listFields = (s) => fieldsOf(s).filter((k) => k.type !== 'rows' && !ATTACHMENT.has(k.type));

// --- images and files ---
const IMAGE_MAX = 25 << 20, FILE_MAX = 100 << 20, THUMB_MAX = 256 << 10, UPLOAD_CHUNK = 512 << 10;
const imageMime = (b) => KINDS[detectContent(b, null, IMAGE_KINDS)]?.mime ?? null;
const maxBytes = (k) => (k.type === 'image' ? IMAGE_MAX : Math.min(FILE_MAX, (k.max ?? 25) * (1 << 20)));
// uploaded chunks wait for the save in memory (15 min expiry, at most 200 MB in all)
const uploads = new Map();
function pruneUploads() {
  const now = Date.now();
  for (const [t, x] of uploads) if (now - x.time > 15 * 60_000) uploads.delete(t);
}
function fromUpload(u) {
  const x = uploads.get(u);
  if (!x) throw new Error(t('server.uploadExpired'));
  if (x.parts.filter(Boolean).length !== x.count) throw new Error(t('server.uploadIncomplete'));
  return Buffer.concat(x.parts);
}
const imageDesc = (r) => (r ? { sha: r.sha256, mime: r.mime, width: r.width, height: r.height, bytes: r.bytes, name: r.name ?? undefined } : undefined);
const fileDesc = (r) => (r ? { sha: r.sha256, mime: r.mime, kind: kindFromMime(r.mime, r.name), bytes: r.bytes, name: r.name ?? undefined } : undefined);
const attachmentWhere = (k, s, r) => ({ where: k.source.key.map((a, i) => `${id(a)} = $${i + 1}`).join(' and '), values: s.source.key.map((a) => r[a]) });

// --- SQL expressions for fields ---
function expr(k, alias = 't') {
  if (k.type === 'reference') {
    const r = k.reference;
    const on = Object.entries(r.map).map(([own, theirs]) => `r.${id(theirs)} = ${alias}.${id(own)}`).join(' and ');
    const parts = r.display.split(/(\{\w+\})/).filter(Boolean).map((o) => (o.startsWith('{') ? `coalesce(r.${id(o.slice(1, -1))}::text, '')` : `'${o.replace(/'/g, "''")}'`));
    return `(select trim(${parts.join(' || ')}) from ${T(r.table)} r where ${on})`;
  }
  return `${alias}.${id(k.name)}`;
}
const cast = (k) => (k.type === 'number' ? '::numeric' : k.type === 'date' ? '::date' : '::text');

function whereOf(s, p, values) {
  const lf = listFields(s);
  const K = Object.fromEntries(lf.map((k) => [k.name, k]));
  const w = [];
  const param = (v) => { values.push(v); return `$${values.length}`; };
  for (const word of (p.get('search') ?? '').split(/\s+/).filter(Boolean)) {
    const x = param(containsPattern(word));
    w.push('(' + lf.filter((k) => k.type !== 'toggle').map((k) => `${expr(k)}::text ilike ${x}`).join(' or ') + ')');
  }
  for (const [n, c] of Object.entries(JSON.parse(p.get('filter') || '{}'))) {
    const k = K[n];
    if (!k) continue;
    const e = expr(k);
    if (c.empty != null) w.push(`${c.empty ? '' : 'not '}(${e} is null or ${e}::text = '')`);
    else if (c.contains != null) w.push(`${e}::text ilike ${param(containsPattern(c.contains))}`);
    else if (c.values) w.push(`coalesce(${e}::text, '') = any(${param(c.values)})`);
    else if (c.is != null) w.push(`coalesce(${e}, false) = ${param(c.is)}`);
    else {
      if (c.min != null) w.push(`${e} >= ${param(c.min)}${cast(k)}`);
      if (c.max != null) w.push(`${e} <= ${param(c.max)}${cast(k)}`);
    }
  }
  return w.length ? 'where ' + w.join(' and ') : '';
}
function orderOf(s, p) {
  const K = Object.fromEntries(listFields(s).map((k) => [k.name, k]));
  const o = JSON.parse(p.get('sort') || '[]').filter((x) => K[x.field])
    .map((x) => `${expr(K[x.field])} ${x.dir < 0 ? 'desc nulls last' : 'asc nulls last'}`);
  return 'order by ' + [...o, ...s.source.key.map((a) => `t.${id(a)}`)].join(', ');
}
const selectList = (s) => [...s.source.key.map((a) => `t.${id(a)} as ${id('_k_' + a)}`),
  ...listFields(s).map((k) => `${expr(k)} as ${id(k.name)}`)].join(', ');
function toListRow(s, r) {
  const o = { _key: {} };
  for (const a of s.source.key) o._key[a] = r['_k_' + a];
  for (const k of listFields(s)) o[k.name] = r[k.name] instanceof Date ? r[k.name].toISOString().slice(0, 10) : r[k.name];
  return o;
}
const keyWhere = (s, key, values, alias = 't') => s.source.key.map((a) => { values.push(key[a]); return `${alias}.${id(a)} = $${values.length}`; }).join(' and ');

// --- database row ↔ form values ---
const toForm = (v) => (v == null ? undefined : v instanceof Date ? v.toISOString().slice(0, 10) : v);
async function record(c, s, key, lock = false) {
  const values = [];
  const { rows: [r] } = await c.query(`select * from ${T(s.source.table)} t where ${keyWhere(s, key, values)}${lock ? ' for update' : ''}`, values);
  if (!r) return null;
  const e = { _key: Object.fromEntries(s.source.key.map((a) => [a, r[a]])), _version: r[config.versionColumn] ?? null };
  for (const k of fieldsOf(s)) {
    if (k.type === 'reference') {
      const own = Object.keys(k.reference.map).filter((x) => x !== s.source.context);
      e[k.name] = own.every((x) => r[x] == null) ? undefined : Object.fromEntries(Object.entries(k.reference.map).map(([o, t]) => [t, r[o]]));
    } else if (k.type === 'image') {
      const { where, values: v } = attachmentWhere(k, s, r);
      const { rows: [x] } = await c.query(`select sha256, mime, width, height, bytes, name from ${T(k.source.table)} where ${where}`, v);
      e[k.name] = imageDesc(x);
    } else if (k.type === 'file') {
      const { where, values: v } = attachmentWhere(k, s, r);
      const { rows: [x] } = await c.query(`select sha256, mime, bytes, name from ${T(k.source.table)} where ${where}`, v);
      e[k.name] = fileDesc(x);
    } else if (k.type === 'rows') {
      const v = [];
      const where = k.source.key.map((a, i) => { v.push(r[s.source.key[i]]); return `${id(a)} = $${v.length}`; }).join(' and ');
      const { rows } = await c.query(`select * from ${T(k.source.table)} where ${where} order by ${k.source.rowKey?.map(id).join(', ') || '1'}`, v);
      e[k.name] = rows.map((x) => Object.fromEntries(k.columns.map((col) => [col.name, toForm(x[col.name])]).filter(([, y]) => y !== undefined)));
    } else e[k.name] = toForm(r[k.name]);
  }
  if (s.source.context) e[s.source.context] = r[s.source.context];
  return e;
}
const same = (a, b) => JSON.stringify(normal(a)) === JSON.stringify(normal(b));
function normal(v) {
  if (v === '' || v === undefined) return null;
  if (Array.isArray(v)) return v.map((r) => Object.fromEntries(Object.entries(r).filter(([, x]) => x != null && x !== '').sort()));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort());
  return v;
}
// empty value: null, except '' for NOT NULL text columns (e.g. a maker column with default '')
const toDb = (k, v, emptyText) => (v === '' || v == null ? (emptyText.has(k.name) ? '' : null) : v);
const emptyTextCache = new Map(); // table → Set(column)
async function emptyTextColumns(c, table) {
  if (!emptyTextCache.has(table)) {
    const { rows } = await c.query(`select column_name from information_schema.columns where table_schema = $1 and table_name = $2
      and is_nullable = 'NO' and data_type in ('text', 'character varying')`, [config.schema, table]);
    emptyTextCache.set(table, new Set(rows.map((x) => x.column_name)));
  }
  return emptyTextCache.get(table);
}

// --- save ---
async function saveForm(s, body, who) {
  const { changes = {}, base = {} } = body;
  const writer = `formcraft:${who ?? body.who?.name ?? 'unknown'}`;
  const K = Object.fromEntries(fieldsOf(s).map((k) => [k.name, k]));
  const c = await db().connect();
  try {
    await c.query('begin');
    // your triggers may keep version, changed time, writer and history; they read the writer from this setting
    if (config.whoSetting) await c.query('select set_config($1, $2, true)', [config.whoSetting, writer]);
    let key = typeof body.key === 'string' ? JSON.parse(body.key) : body.key;
    const current = key ? await record(c, s, key, true) : null;
    if (key && !current) throw new Error(t('server.deleted'));
    const accepted = {}, conflicts = {};
    for (const [n, v] of Object.entries(changes)) {
      if (!K[n]) continue;
      if (current && !same(current[n], base[n])) conflicts[n] = current[n] ?? null;
      else accepted[n] = v;
    }
    // nothing accepted on a saved record: no write, version stays
    if (current && !Object.keys(accepted).length) {
      await c.query('rollback');
      return { accepted: {}, conflicts, key: current._key, version: current._version, created: false };
    }
    const columns = {}; // column → value
    const emptyText = await emptyTextColumns(c, s.source.table);
    // the context comes from the stored record or the server's setting, never from the client
    const ownContext = current ? current[s.source.context] : config.context;
    for (const [n, v] of Object.entries(accepted)) {
      const k = K[n];
      if (k.type === 'rows' || ATTACHMENT.has(k.type)) continue;
      if (k.type === 'reference') {
        for (const [own, theirs] of Object.entries(k.reference.map)) if (own !== s.source.context) columns[own] = v?.[theirs] ?? null;
        // new records too: the referenced row's context must be the record's context
        const ctxCol = s.source.context ? k.reference.map[s.source.context] : null;
        if (ctxCol && v?.[ctxCol] != null && v[ctxCol] !== ownContext) throw new Error(t('server.foreignContext', { field: labelOf(k) }));
      } else columns[n] = toDb(k, v, emptyText);
    }
    if (current) {
      for (const a of s.source.key) if (a in columns && columns[a] !== current._key[a]) throw new Error(t('server.keyChange', { field: K[a] ? labelOf(K[a]) : a }));
      const values = [];
      const set = Object.entries(columns).map(([col, v]) => { values.push(v); return `${id(col)} = $${values.length}`; });
      if (set.length) await c.query(`update ${T(s.source.table)} t set ${set.join(', ')} where ${keyWhere(s, key, values)}`, values);
    } else {
      if (s.source.context) columns[s.source.context] = config.context;
      const names = Object.keys(columns);
      const { rows: [r] } = await c.query(`insert into ${T(s.source.table)} (${names.map(id).join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(columns));
      key = Object.fromEntries(s.source.key.map((a) => [a, r[a]]));
    }
    // attachments: replaced or deleted
    const done = [];
    for (const [n, v] of Object.entries(accepted)) {
      const k = K[n];
      if (!ATTACHMENT.has(k.type)) continue;
      const { where, values: kv } = attachmentWhere(k, s, key);
      if (!v) { await c.query(`delete from ${T(k.source.table)} where ${where}`, kv); continue; }
      const data = fromUpload(v.upload);
      const name = typeof v.name === 'string' ? v.name.slice(0, 200) : null;
      if (data.length > maxBytes(k)) throw new Error(t('server.fileTooBig', { field: labelOf(k), max: maxBytes(k) >> 20 }));
      const sha = createHash('sha256').update(data).digest('hex');
      let cols, vals;
      if (k.type === 'file') {
        const d = detect(data, name, k.types);
        if (d.error) throw new Error(`${labelOf(k)}: ${detectMessage(d)}`);
        cols = ['data', 'mime', 'bytes', 'sha256', 'name', 'changed', 'who'];
        vals = [data, KINDS[d.kind]?.mime ?? 'application/octet-stream', data.length, sha, name, new Date(), writer];
      } else {
        const mime = imageMime(data);
        if (!mime) throw new Error(t('server.notImage', { field: labelOf(k) }));
        const thumb = v.thumb ? Buffer.from(v.thumb, 'base64') : null;
        if (thumb && (thumb.length > THUMB_MAX || !imageMime(thumb))) throw new Error(t('server.badThumb', { field: labelOf(k) }));
        const size = (x) => (Number.isInteger(x) && x > 0 && x < 100_000 ? x : null);
        cols = ['data', 'mime', 'thumb', 'width', 'height', 'bytes', 'sha256', 'name', 'changed', 'who'];
        vals = [data, mime, thumb, size(v.width), size(v.height), data.length, sha, name, new Date(), writer];
      }
      const all = [...k.source.key, ...cols];
      await c.query(`insert into ${T(k.source.table)} (${all.map(id).join(', ')}) values (${all.map((_, i) => `$${i + 1}`).join(', ')})
        on conflict (${k.source.key.map(id).join(', ')}) do update set ${cols.map((x) => `${id(x)} = excluded.${id(x)}`).join(', ')}`, [...kv, ...vals]);
      done.push(v.upload);
    }
    // child rows: replaced as a whole
    for (const [n, v] of Object.entries(accepted)) {
      const k = K[n];
      if (k.type !== 'rows') continue;
      const parent = k.source.key.map((_, i) => key[s.source.key[i]]);
      await c.query(`delete from ${T(k.source.table)} where ${k.source.key.map((a, i) => `${id(a)} = $${i + 1}`).join(' and ')}`, parent);
      for (const row of v ?? []) {
        const cols = k.columns.filter((col) => row[col.name] != null && row[col.name] !== '');
        const names = [...k.source.key, ...cols.map((col) => col.name)];
        await c.query(`insert into ${T(k.source.table)} (${names.map(id).join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
          [...parent, ...cols.map((col) => row[col.name])]);
      }
    }
    await c.query('commit');
    for (const u of done) uploads.delete(u);
    const saved = await record(c, s, key);
    return { accepted: Object.fromEntries(Object.keys(accepted).map((n) => [n, saved[n] ?? null])), conflicts, key, version: saved._version, created: !body.key };
  } catch (e) {
    await c.query('rollback').catch(() => {});
    return { error: translateError(e) };
  } finally {
    c.release();
  }
}
export function translateError(e) {
  if (e.code === '23505') return t('server.duplicate', { detail: e.detail ?? e.constraint });
  if (e.code === '23503') return t('server.refMissing', { detail: e.constraint });
  if (e.code === '23514') return t('server.check', { detail: e.constraint });
  if (e.code === '23502') return t('server.required', { field: e.column });
  if (e.code === '22P02' || e.code === '22007' || e.code === '22008') return t('server.invalid', { detail: e.message });
  return e.message;
}

// search and fetch see only rows of the server's context (FC_CONTEXT; never a context sent by the client)
function contextWhere(s, ref, values) {
  const col = s.source.context ? ref.map?.[s.source.context] : null;
  if (!col) return null;
  values.push(config.context);
  return `${id(col)}::text = $${values.length}`;
}
const refOf = (s, table) => fieldsOf(s).find((k) => k.type === 'reference' && k.reference.table === table)?.reference;

const routes = {
  async query(p) {
    const s = schemaOf(p.get('form'));
    const values = [];
    const w = whereOf(s, p, values);
    const offset = int(p.get('offset'), 0, 1e9, 0), limit = int(p.get('limit'), 1, 20000, 50);
    const [rows, counts] = await Promise.all([
      db().query(`select ${selectList(s)} from ${T(s.source.table)} t ${w} ${orderOf(s, p)} limit $${values.length + 1} offset $${values.length + 2}`, [...values, limit, offset]),
      db().query(`select (select count(*) from ${T(s.source.table)} t ${w}) as n, (select count(*) from ${T(s.source.table)}) as total`, values),
    ]);
    return { rows: rows.rows.map((r) => toListRow(s, r)), matched: counts.rows[0].n, total: counts.rows[0].total };
  },
  async position(p) {
    const s = schemaOf(p.get('form'));
    const values = [];
    const w = whereOf(s, p, values);
    const key = JSON.parse(p.get('key'));
    const { rows: [r] } = await db().query(`select n - 1 as position from (select ${s.source.key.map((a) => `t.${id(a)}`).join(', ')}, row_number() over (${orderOf(s, p)}) as n
      from ${T(s.source.table)} t ${w}) t where ${keyWhere(s, key, values)}`, values);
    return { position: r ? r.position : -1 };
  },
  async record(p) {
    return record(db(), schemaOf(p.get('form')), JSON.parse(p.get('key')));
  },
  async search(p) {
    const s = schemaOf(p.get('form'));
    const r = refOf(s, p.get('table'));
    if (!r) throw new Error('unknown table');
    const cols = [...new Set([...r.key, ...(r.columns ?? []).map((x) => x.name)])];
    const values = [];
    const words = (p.get('q') ?? '').split(/\s+/).filter(Boolean);
    const w = words.map((word) => { values.push(containsPattern(word)); return '(' + cols.map((x) => `${id(x)}::text ilike $${values.length}`).join(' or ') + ')'; });
    const ctx = contextWhere(s, r, values);
    if (ctx) w.push(ctx);
    const exact = words.length === 1 ? (values.push(words[0].toLowerCase()), `case when ${cols.map((x) => `lower(${id(x)}::text) = $${values.length}`).join(' or ')} then 0 else 1 end, `) : '';
    const limit = int(p.get('limit'), 1, 200, 50);
    const { rows } = await db().query(`select ${cols.map(id).join(', ')}, count(*) over () as _n from ${T(r.table)} ${w.length ? 'where ' + w.join(' and ') : ''}
      order by ${exact}${r.key.map(id).join(', ')} limit $${values.push(limit)}`, values);
    return { rows: rows.map(({ _n, ...x }) => x), matched: rows[0]?._n ?? 0 };
  },
  async fetch(p) {
    const s = schemaOf(p.get('form'));
    // only tables a reference field of this form points to (never an arbitrary table)
    const r = refOf(s, p.get('table'));
    if (!r) throw new Error('unknown table');
    const a = JSON.parse(p.get('key') || 'null');
    // match on the reference's key columns only and select only its columns: no peeking at other columns
    if (!a || typeof a !== 'object' || r.key.some((x) => a[x] == null)) return null;
    const values = r.key.map((x) => String(a[x]));
    const w = r.key.map((k, i) => `${id(k)} = $${i + 1}`);
    const ctx = contextWhere(s, r, values);
    if (ctx) w.push(ctx);
    const cols = [...new Set([...r.key, ...(r.columns ?? []).map((x) => x.name)])];
    const { rows: [row] } = await db().query(`select ${cols.map(id).join(', ')} from ${T(r.table)} where ${w.join(' and ')}`, values);
    return row ?? null;
  },
  async attachment(p) {
    const s = schemaOf(p.get('form'));
    const k = fieldsOf(s).find((x) => x.name === p.get('field') && ATTACHMENT.has(x.type));
    if (!k) throw new Error('unknown field');
    const { where, values } = attachmentWhere(k, s, JSON.parse(p.get('key')));
    if (p.get('variant') !== 'full' && k.type === 'image') {
      // the thumbnail; without one the original if it fits one chunk (otherwise the browser fetches the full image)
      const { rows: [r] } = await db().query(`select case when thumb is not null or bytes <= ${UPLOAD_CHUNK} then coalesce(thumb, data) end as d, bytes
        from ${T(k.source.table)} where ${where}`, values);
      if (!r) return null;
      if (!r.d) return { needFull: true, bytes: r.bytes };
      return { mime: imageMime(r.d), data: r.d.toString('base64'), offset: 0, bytes: r.d.length, done: true };
    }
    const offset = int(p.get('offset'), 0, 2 ** 31 - 1, 0);
    const { rows: [r] } = await db().query(`select mime, bytes, substring(data from $${values.push(offset + 1)} for ${UPLOAD_CHUNK}) as d from ${T(k.source.table)} where ${where}`, values);
    if (!r) return null;
    return { mime: r.mime, data: r.d.toString('base64'), offset, bytes: r.bytes, done: offset + r.d.length >= r.bytes };
  },
  async upload(p) {
    const u = p.get('upload'), n = +p.get('part'), count = +p.get('parts');
    if (!/^[0-9a-f-]{16,64}$/.test(u ?? '')) throw new Error('bad upload id');
    if (!Number.isInteger(count) || count < 1 || count > Math.ceil(FILE_MAX / UPLOAD_CHUNK) || !Number.isInteger(n) || n < 0 || n >= count) throw new Error('bad part');
    const data = Buffer.from(p.get('data') ?? '', 'base64');
    if (!data.length || data.length > UPLOAD_CHUNK) throw new Error('bad part');
    pruneUploads();
    let held = 0;
    for (const x of uploads.values()) held += x.bytes;
    if (held + data.length > 200 << 20) throw new Error(t('server.uploadsBusy'));
    const x = uploads.get(u) ?? { parts: [], count, bytes: 0, time: Date.now() };
    if (x.count !== count) throw new Error('bad part');
    if (!x.parts[n]) x.bytes += data.length;
    x.parts[n] = data;
    x.time = Date.now();
    uploads.set(u, x);
    return { received: x.parts.filter(Boolean).length };
  },
};

// plain object → get like URLSearchParams (objects as JSON text, so one parser serves both transports)
const asParams = (o) => ({
  get: (k) => (o[k] == null ? null : typeof o[k] === 'object' ? JSON.stringify(o[k]) : String(o[k])),
  has: (k) => o[k] != null,
});
export const ROUTES = Object.keys(routes);
export async function query(route, params = {}) {
  if (!Object.hasOwn(routes, route)) throw new Error(`no route ${route}`);
  return routes[route](asParams(params));
}
export const save = (form, body, who) => saveForm(schemaOf(form), body, who);
export const close = () => pool?.end();
