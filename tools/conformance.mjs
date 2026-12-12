#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Conformance test of the FormCraft backend contract (skill/formcraft-backend/contract.md). It talks HTTP, so it fits any
// implementation that speaks the same API (server/http.mjs + your backend module, or a server of your own).
//
//   node tools/conformance.mjs --base http://127.0.0.1:5191/ --form part          read tests
//   node tools/conformance.mjs --base … --form part --write                        + save, conflict, SSE, keys, rows, attachments
//   node tools/conformance.mjs --base … --form offer --write --create              + create a record (left behind: no delete route)
//   node tools/conformance.mjs --self                                              in-process memory backend, every form, all tests
//
// --write changes one record (the first query row) and restores it at the end: run it only against a test copy or the
// memory backend, never production data. Its version grows. The schema is read from src/schemas/<form>.json (--schemas),
// the same file the browser gets.
import { readFileSync, readdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import path from 'node:path';

const UPLOAD_CHUNK = 512 << 10;
const isEmpty = (v) => v == null || v === '';
const labelOf = (x) => (x && typeof x === 'object' ? x.en ?? Object.values(x)[0] : x);
// same comparison as the backends: '' = missing, empty row cells dropped, object key order ignored
function normal(v) {
  if (v === '' || v === undefined) return null;
  if (Array.isArray(v)) return v.map((r) => Object.fromEntries(Object.entries(r).filter(([, x]) => x != null && x !== '').sort()));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x != null).sort());
  return v;
}

export async function runConformance({ base, form, schemasDir, write = false, create = false, log = console.log }) {
  const API = new URL('api/', base.endsWith('/') ? base : base + '/');
  const s = JSON.parse(readFileSync(path.join(schemasDir, `${form}.json`), 'utf8'));
  const fields = s.sections.flatMap((x) => x.fields);
  const listed = fields.filter((k) => !['rows', 'image', 'file'].includes(k.type));
  const ctx = s.source.context;
  const WHO = { id: 'conformance', name: 'Conformance' };

  let ok = 0, failed = 0;
  async function test(name, f) {
    try { await f(); ok++; log(`  ok   ${name}`); }
    catch (e) { failed++; log(`  FAIL ${name}: ${e.message}`); }
  }
  const check = (cond, msg) => { if (!cond) throw new Error(msg); };
  const equal = (a, b, msg) => check(JSON.stringify(a) === JSON.stringify(b), `${msg}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
  const same = (a, b, msg) => equal(normal(a), normal(b), msg);

  async function get(route, p = {}, expect = 200) {
    const u = new URL(route, API);
    u.searchParams.set('form', form);
    for (const [k, v] of Object.entries(p)) if (v != null) u.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : v);
    const r = await fetch(u);
    const j = await r.json();
    check(r.status === expect, `${route}: status ${r.status}, expected ${expect} (${JSON.stringify(j).slice(0, 120)})`);
    return j;
  }
  async function post(route, body) {
    const u = new URL(route, API);
    u.searchParams.set('form', form);
    const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  }
  const save = (body) => post('save', { who: WHO, ...body });

  log(`FormCraft backend ${API} form ${form}`);
  let first;

  await test('query: shape (rows, _key, matched, total), list fields only', async () => {
    const r = await get('query', { limit: 5 });
    check(Array.isArray(r.rows) && Number.isInteger(r.matched) && Number.isInteger(r.total), 'fields missing');
    check(r.rows.length <= 5 && r.rows.length === Math.min(5, r.matched), `limit 5 → ${r.rows.length} rows`);
    check(r.rows.length > 0, 'the test needs at least one record');
    for (const x of r.rows) {
      equal(Object.keys(x._key ?? {}).sort(), [...s.source.key].sort(), '_key');
      for (const k of fields.filter((k) => !listed.includes(k))) check(!(k.name in x), `${k.name} (${k.type}) does not belong on a list row`);
      for (const k of listed.filter((k) => k.type === 'reference')) check(x[k.name] == null || typeof x[k.name] === 'string', `${k.name}: reference as display text on the list`);
    }
    first = r.rows[0];
  });

  await test('query: paging with offset/limit is consistent', async () => {
    const a = await get('query', { offset: 0, limit: 6 }), b = await get('query', { offset: 3, limit: 3 });
    equal(b.rows.map((x) => x._key), a.rows.slice(3, 6).map((x) => x._key), 'offset 3');
  });

  const textField = listed.find((k) => ['text', 'textarea'].includes(k.type) && !s.source.key.includes(k.name) && first?.[k.name]);
  await test(`query: search narrows (word from field ${textField?.name})`, async () => {
    check(textField, 'no text field with a value');
    const word = String(first[textField.name]).split(/\s+/).find((w) => w.length >= 3) ?? String(first[textField.name]);
    const r = await get('query', { search: word, limit: 200 });
    const all = await get('query', { limit: 1 });
    check(r.matched >= 1 && r.matched <= all.matched, `matched ${r.matched}`);
    check(r.rows.some((x) => JSON.stringify(x._key) === JSON.stringify(first._key)), 'the searched row is missing');
    for (const x of r.rows) check(listed.some((k) => String(x[k.name] ?? '').toLowerCase().includes(word.toLowerCase())), `row ${JSON.stringify(x._key)} lacks the word`);
  });

  await test('query: filter contains / empty', async () => {
    const word = String(first[textField.name]).slice(0, 3);
    const r = await get('query', { filter: { [textField.name]: { contains: word } }, limit: 500 });
    for (const x of r.rows) check(String(x[textField.name] ?? '').toLowerCase().includes(word.toLowerCase()), 'contains');
    const t = await get('query', { filter: { [textField.name]: { empty: true } }, limit: 500 });
    for (const x of t.rows) check(isEmpty(x[textField.name]), 'empty');
    const e = await get('query', { filter: { [textField.name]: { empty: false } }, limit: 1 });
    equal(t.matched + e.matched, (await get('query', { limit: 1 })).matched, 'empty + not empty = all');
  });

  await test('query: sort ascending and descending, empties last', async () => {
    // collation may differ between backends: test empties, reversal and the extremes
    const k = textField.name;
    const n = (await get('query', { filter: { [k]: { empty: false } }, limit: 1 })).matched;
    const total = (await get('query', { limit: 1 })).matched;
    const [up, down] = [await get('query', { sort: [{ field: k, dir: 1 }], limit: 20000 }), await get('query', { sort: [{ field: k, dir: -1 }], limit: 20000 })];
    for (const [name, r] of [['ascending', up], ['descending', down]]) {
      const v = r.rows.map((x) => x[k]);
      equal(v.length, total, `${name}: row count`);
      check(v.slice(0, n).every((x) => !isEmpty(x)) && v.slice(n).every(isEmpty), `${name}: empties are not last`);
    }
    const a = up.rows.slice(0, n).map((x) => x[k]), d = down.rows.slice(0, n).map((x) => x[k]);
    equal(a[0], d.at(-1), 'first ascending = last descending');
    equal(a.at(-1), d[0], 'last ascending = first descending');
    equal([...a].reverse().filter((v, i, t) => v !== t[i - 1]), d.filter((v, i, t) => v !== t[i - 1]), 'descending is ascending reversed');
  });

  await test('position: place of a row in the query', async () => {
    equal((await get('position', { key: first._key })).position, 0, 'position of the first row');
    const r = await get('query', { offset: 2, limit: 1 });
    if (r.rows[0]) equal((await get('position', { key: r.rows[0]._key })).position, 2, 'position of the third row');
  });

  let orig;
  await test('record: form shape, _key and _version; unknown → null', async () => {
    orig = await get('record', { key: first._key });
    equal(orig._key, first._key, '_key');
    check(orig._version != null, '_version missing');
    for (const k of fields.filter((k) => k.type === 'rows')) check(orig[k.name] === undefined || Array.isArray(orig[k.name]), `${k.name}: rows as an array`);
    for (const k of fields.filter((k) => k.type === 'reference')) check(orig[k.name] == null || typeof orig[k.name] === 'object', `${k.name}: reference as a key object`);
    for (const k of fields.filter((k) => k.type === 'image' || k.type === 'file')) check(orig[k.name] == null || typeof orig[k.name]?.sha === 'string', `${k.name}: attachment descriptor under the field name`);
    const unknown = Object.fromEntries(s.source.key.map((a) => [a, `__none_${a}`]));
    equal(await get('record', { key: unknown }), null, 'unknown record');
  });

  for (const k of fields.filter((k) => k.type === 'reference').slice(0, 1)) {
    await test(`search + fetch: reference ${k.name} → ${k.reference.table}`, async () => {
      const r = await get('search', { table: k.reference.table, q: '', limit: 3 });
      check(Array.isArray(r.rows) && Number.isInteger(r.matched) && r.rows.length <= 3, 'shape');
      if (!r.rows[0]) return;
      for (const a of k.reference.key) check(a in r.rows[0], `search row has key ${a}`);
      const ctxCol = ctx ? k.reference.map?.[ctx] : null;
      if (ctxCol) for (const x of r.rows) equal(String(x[ctxCol]), String(r.rows[0][ctxCol]), 'search stays in one context');
      const a = Object.fromEntries(k.reference.key.map((x) => [x, r.rows[0][x]]));
      const n = await get('fetch', { table: k.reference.table, key: a });
      for (const x of k.reference.key) equal(String(n?.[x]), String(a[x]), `fetch ${x}`);
    });
  }
  await test('fetch: a table no reference field points to → 400', async () => {
    const r = await get('fetch', { table: '__no_such_table', key: { id: 1 } }, 400);
    check(typeof r.error === 'string', 'error text missing');
  });

  await test('unknown route → 400 { error }', async () => {
    const r = await get('nosuchroute', {}, 400);
    check(typeof r.error === 'string', 'error text missing');
  });

  // --- input handling: values are data, never SQL or paths ---
  const anyText = listed.find((k) => ['text', 'textarea'].includes(k.type));
  await test('input: quote and semicolon in search → rows or none, not an error', async () => {
    const r = await get('query', { search: "'; drop table x; --", limit: 2 });
    check(Array.isArray(r.rows), 'rows missing');
    const f = await get('query', { filter: { [anyText.name]: { contains: "') or 1=1--" } }, limit: 2 });
    check(Array.isArray(f.rows), 'rows missing');
  });
  await test('input: % and _ in search are letters, not wildcards', async () => {
    const r = await get('query', { search: '%_%', limit: 1 });
    const hits = (await get('query', { limit: 20000 })).rows.filter((x) => listed.some((k) => String(x[k.name] ?? '').toLowerCase().includes('%_%'))).length;
    equal(r.matched, hits, 'matched');
  });
  await test('input: unknown filter and sort fields are ignored', async () => {
    const all = (await get('query', { limit: 1 })).matched;
    equal((await get('query', { filter: { 'x";drop': { contains: 'a' } }, limit: 1 })).matched, all, 'unknown filter field');
    equal((await get('query', { sort: [{ field: 'id";drop', dir: 1 }], limit: 1 })).matched, all, 'unknown sort field');
  });
  await test('input: huge, negative and non-numeric limit/offset are clamped', async () => {
    const a = await get('query', { limit: '1e999', offset: -5 });
    check(Array.isArray(a.rows) && a.rows.length <= 20000, 'limit 1e999');
    const b = await get('query', { limit: 'abc', offset: '1;drop' });
    check(Array.isArray(b.rows) && b.rows.length <= 50, 'limit abc → default');
    const c = await get('query', { limit: -1 });
    check(c.rows.length <= 1, 'limit -1 → 1');
  });
  await test('input: a path-like form name is rejected', async () => {
    const u = new URL('query', API);
    u.searchParams.set('form', '../../etc/passwd');
    const r = await fetch(u);
    check(r.status === 400, `status ${r.status}`);
  });
  for (const k of fields.filter((k) => k.type === 'reference').slice(0, 1)) {
    await test(`input: fetch with an extra key column returns only the reference's columns (${k.reference.table})`, async () => {
      const r = await get('search', { table: k.reference.table, q: '', limit: 1 });
      if (!r.rows[0]) return;
      const a = { ...Object.fromEntries(k.reference.key.map((x) => [x, r.rows[0][x]])), who: 'x', version: 1 };
      const n = await get('fetch', { table: k.reference.table, key: a });
      const allowed = new Set([...k.reference.key, ...(k.reference.columns ?? []).map((x) => x.name)]);
      check(n, 'the row was not found by its key');
      for (const c of Object.keys(n).filter((x) => x !== 'ms')) check(allowed.has(c), `column ${c} is not the reference's`);
    });
  }

  if (write && orig) {
    const k = fields.find((x) => ['text', 'textarea'].includes(x.type) && !s.source.key.includes(x.name) && !x.pattern && !x.required && !x.options) ?? textField;
    const key = orig._key;
    const marker = `conformance ${Date.now()}`;
    const events = [];
    const ctrl = new AbortController();
    // SSE: all saves (the browser's shared change watcher)
    const sse = fetch(new URL('events', API), { signal: ctrl.signal }).then(async (r) => {
      const dec = new TextDecoder();
      let buf = '';
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)));
        }
      }
    }).catch(() => {});
    await new Promise((r) => setTimeout(r, 300));

    let saved;
    await test(`save: field ${k.name} accepted, version grows, change as SSE`, async () => {
      const r = await save({ key, changes: { [k.name]: marker }, base: { [k.name]: orig[k.name] ?? null } });
      check(r.status === 200 && !r.error, `error ${r.error}`);
      equal(r.accepted, { [k.name]: marker }, 'accepted');
      equal(r.conflicts, {}, 'conflicts');
      equal(r.key, key, 'key');
      check(r.created === false, 'created');
      saved = r;
      const now = await get('record', { key });
      equal(now[k.name], marker, 'record after save');
      check(String(now._version) !== String(orig._version), '_version did not change');
      await new Promise((res) => setTimeout(res, 300));
      const t = events.find((x) => x.type === 'change' && x.fields?.[k.name] === marker);
      check(t, 'SSE event missing');
      equal(t.key, key, 'event key');
      check(t.form === form && t.who?.id === WHO.id, 'event form and who');
    });

    await test('save: stale base → conflict with the stored value, no write, version unchanged', async () => {
      const before = await get('record', { key });
      const r = await save({ key, changes: { [k.name]: 'must not be saved' }, base: { [k.name]: orig[k.name] ?? null } });
      equal(r.accepted, {}, 'accepted');
      equal(r.conflicts, { [k.name]: marker }, 'conflicts');
      const after = await get('record', { key });
      equal(after[k.name], marker, 'value unchanged');
      equal(after._version, before._version, '_version unchanged');
    });

    // every key field, not just the first: as form values (plain or a reference object, e.g. offer.part = { org, id })
    const keyFields = fields.filter((x) => s.source.key.includes(x.name) && x.name !== ctx
      || x.type === 'reference' && Object.keys(x.reference.map ?? {}).some((c) => s.source.key.includes(c) && c !== ctx));
    for (const kf of keyFields) {
      await test(`save: key field ${kf.name} cannot change → { error }, status 409`, async () => {
        const v = orig[kf.name];
        const changed = v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([x, y]) => [x, x === kf.reference?.map?.[ctx] ? y : `${y}x`])) : `${v}x`;
        const r = await save({ key, changes: { [kf.name]: changed }, base: { [kf.name]: v } });
        check(r.status === 409 && typeof r.error === 'string', `status ${r.status}`);
      });
    }

    for (const rf of fields.filter((x) => x.type === 'rows').slice(0, 1)) {
      await test(`save: rows ${rf.name} round-trip (replace whole list, read back, restore)`, async () => {
        const row = {};
        for (const c of rf.columns) {
          if (!c.required && !(rf.source?.rowKey ?? []).includes(c.name)) continue;
          if (c.type === 'number') row[c.name] = Math.max(1, c.min ?? 1);
          else if (c.type === 'date') row[c.name] = '2026-01-02';
          else if (c.type === 'link') row[c.name] = 'https://example.com/conformance';
          else if (c.options?.length) row[c.name] = c.options[0];
          else if (c.pattern) throw new Error(`column ${c.name} has a pattern: cannot make a value`);
          else row[c.name] = 'conformance';
        }
        const was = orig[rf.name] ?? [];
        const r = await save({ key, changes: { [rf.name]: [row] }, base: { [rf.name]: was } });
        check(!r.error, `save: ${r.error}`);
        same((await get('record', { key }))[rf.name], [row], 'rows after save');
        const back = await save({ key, changes: { [rf.name]: was }, base: { [rf.name]: [row] } });
        check(!back.error, `restore: ${back.error}`);
        same((await get('record', { key }))[rf.name] ?? [], was, 'rows restored');
      });
    }

    for (const af of fields.filter((x) => x.type === 'image' || x.type === 'file')) {
      await test(`attachment ${af.name} (${af.type}): chunked upload, save, chunked read, delete`, async () => {
        const before = (await get('record', { key }))[af.name] ?? null;
        if (before) { log(`       (${af.name}: the record already has an attachment, left alone)`); return; }
        // ~1.2 MB: three chunks. Image: PNG signature + padding (backends check the signature); file: an allowed kind
        let data, name;
        if (af.type === 'image') { data = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(1_200_000, 7)]); name = 'test.png'; }
        else if (!af.types?.length || af.types.includes('csv')) { data = Buffer.from('a;b\n' + '1;2\n'.repeat(300_000)); name = 'test.csv'; }
        else if (af.types.includes('zip')) { data = Buffer.concat([Buffer.from([0x50, 0x4b, 5, 6]), Buffer.alloc(18)]); name = 'test.zip'; }
        else return;
        const upload = 'f'.repeat(8) + Date.now().toString(16).padStart(24, '0');
        const parts = Math.ceil(data.length / UPLOAD_CHUNK);
        for (let n = 0; n < parts; n++) {
          const r = await post('upload', { upload, part: n, parts, data: data.subarray(n * UPLOAD_CHUNK, (n + 1) * UPLOAD_CHUNK).toString('base64') });
          check(!r.error && r.received === n + 1, `part ${n}: ${r.error ?? r.received}`);
        }
        const t = await save({ key, changes: { [af.name]: { upload, name } }, base: { [af.name]: before } });
        check(!t.error, `save: ${t.error}`);
        const d = t.accepted[af.name];
        check(d?.sha && d.bytes === data.length && d.name === name, `descriptor ${JSON.stringify(d)}`);
        same((await get('record', { key }))[af.name], d, 'record has the descriptor under the field name');
        const chunks = [];
        let offset = 0, r;
        do { r = await get('attachment', { key, field: af.name, variant: 'full', offset }); chunks.push(Buffer.from(r.data, 'base64')); offset += chunks.at(-1).length; } while (!r.done);
        check(Buffer.concat(chunks).equals(data), 'read content differs');
        check(chunks.every((x) => x.length <= UPLOAD_CHUNK), 'chunk over 512 KiB');
        // wrong content
        const u2 = 'e'.repeat(8) + Date.now().toString(16).padStart(24, '0');
        await post('upload', { upload: u2, part: 0, parts: 1, data: Buffer.from('not valid\u0000').toString('base64') });
        const v = await save({ key, changes: { [af.name]: { upload: u2, name: af.type === 'image' ? 'x.png' : 'x.zip' } }, base: { [af.name]: d } });
        check(v.error || Object.keys(v.conflicts ?? {}).length, 'wrong content was accepted');
        const del = await save({ key, changes: { [af.name]: null }, base: { [af.name]: d } });
        check(!del.error && del.accepted[af.name] === null, 'delete');
        equal(await get('attachment', { key, field: af.name }), null, 'deleted attachment');
      });
    }

    await test('restore: original value back', async () => {
      const r = await save({ key, changes: { [k.name]: orig[k.name] ?? null }, base: { [k.name]: marker } });
      check(!r.error && Object.keys(r.accepted).length === 1, r.error ?? 'not accepted');
    });

    if (create) {
      // a new record: copy the first record's values, make one plain key column unique; key null
      const copy = Object.fromEntries(Object.entries(orig).filter(([n]) => !n.startsWith('_') && n !== ctx
        && !['image', 'file'].includes(fields.find((f) => f.name === n)?.type)));
      const plainKey = fields.find((f) => s.source.key.includes(f.name) && f.name !== ctx && ['text', 'number'].includes(f.type));
      const ref = fields.find((f) => f.type === 'reference' && ctx && f.reference.map?.[ctx]);
      await test('create: key null → created, key returned, readable, total grows', async () => {
        check(plainKey, 'no plain key field to make unique');
        const total = (await get('query', { limit: 1 })).total;
        const v = { ...copy, [plainKey.name]: plainKey.type === 'number' ? Number(orig[plainKey.name]) + 900000 + (Date.now() % 1000) : `${orig[plainKey.name]}${String(Date.now()).slice(-6)}` };
        const r = await save({ key: null, changes: v, base: {} });
        check(!r.error && r.created === true, `error ${r.error}`);
        equal(String(r.key[plainKey.name]), String(v[plainKey.name]), 'new key');
        const rec = await get('record', { key: r.key });
        check(rec && String(rec[plainKey.name]) === String(v[plainKey.name]), 'new record not readable');
        equal((await get('query', { limit: 1 })).total, total + 1, 'total');
        log(`       (created ${Object.values(r.key).join('/')}: there is no delete route, it stays)`);
      });
      if (ref) await test(`create: reference ${ref.name} to another context's row → { error }`, async () => {
        const other = { ...orig[ref.name], [ref.reference.map[ctx]]: `${orig[ctx]}-other` };
        const v = { ...copy, [ref.name]: other, [plainKey.name]: `${orig[plainKey.name]}x${String(Date.now()).slice(-5)}` };
        const r = await save({ key: null, changes: v, base: {} });
        check(r.status === 409 && typeof r.error === 'string', `status ${r.status}, created ${r.created}`);
      });
    }

    if (create && ctx) {
      const plainKey = fields.find((f) => s.source.key.includes(f.name) && f.name !== ctx && ['text', 'number'].includes(f.type));
      if (plainKey) await test('create: a context in the body is ignored, the record goes to the server\'s context', async () => {
        const copy = Object.fromEntries(Object.entries(orig).filter(([n]) => !n.startsWith('_') && n !== ctx
          && !['image', 'file'].includes(fields.find((f) => f.name === n)?.type)));
        const v = { ...copy, [plainKey.name]: plainKey.type === 'number' ? Number(orig[plainKey.name]) + 800000 + (Date.now() % 1000) : `${orig[plainKey.name]}c${String(Date.now()).slice(-5)}` };
        const r = await save({ key: null, changes: v, base: {}, context: 'zz-foreign' });
        check(!r.error, `error ${r.error}`);
        check(r.key[ctx] !== 'zz-foreign', `saved in the client's context ${r.key[ctx]}`);
        log(`       (created ${Object.values(r.key).join('/')}: there is no delete route, it stays)`);
      });
    }

    ctrl.abort();
    await sse;
    if (saved) log(`  (note: ${form} ${Object.values(key).join('/')} restored, its version grew)`);
  }

  log(`${ok} ok, ${failed} failed`);
  return { ok, failed };
}

// --- command line ---
if (import.meta.url === `file://${process.argv[1]}`) {
  const { values: o } = parseArgs({ options: {
    base: { type: 'string', default: 'http://127.0.0.1:5191/' },
    form: { type: 'string', default: 'part' },
    schemas: { type: 'string', default: process.env.FC_SCHEMAS ?? new URL('../src/schemas/', import.meta.url).pathname },
    write: { type: 'boolean', default: false },
    create: { type: 'boolean', default: false },
    self: { type: 'boolean', default: false },
  } });
  let failed = 0;
  if (o.self) {
    // the reference backend in this process, on a free port: every form, all tests
    const { startServer } = await import('../server/http.mjs');
    const backend = await import('../server/memory.mjs');
    const server = await startServer({ backend, port: 0, host: '127.0.0.1' });
    const base = `http://127.0.0.1:${server.address().port}/`;
    const forms = readdirSync(o.schemas).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    for (const form of forms) failed += (await runConformance({ base, form, schemasDir: o.schemas, write: true, create: true })).failed;
    server.close();
  } else {
    failed = (await runConformance({ base: o.base, form: o.form, schemasDir: o.schemas, write: o.write, create: o.create })).failed;
  }
  process.exit(failed ? 1 : 0);
}
