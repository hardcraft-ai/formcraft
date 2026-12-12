#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Default form schema from a PostgreSQL table. Reads the structure (pg_catalog) and the data, writes a FormCraft schema.
//
//   node tools/schema-from-db.mjs --schema app --table part [--table offer …] [--context org] [--out my-schemas]
//
// Connection: PGHOST/PGUSER/PGDATABASE/PGPASSWORD from the environment (or --url "postgres://…"). SSL: PGSSLMODE=require.
// Write to a folder of your own (--out) and point the app and the backend at it (FC_SCHEMAS); src/schemas holds the demo.
//
// Inference:
//   type         text → text (by name textarea/link), int → number integer, numeric → number, boolean → toggle, date/timestamp → date
//   required     NOT NULL without a default, or CHECK (col <> '')
//   limits       CHECK (col >= N) / (col <= N) → min/max, CHECK (col ~ 're') → pattern, CHECK (col = ANY (ARRAY[…])) → options
//   width        95th percentile length of the data (8–48 characters), varchar(n) as the upper bound
//   foreign key  small lookup table (≤ 60 rows) → select/buttons of its values; otherwise reference (also composite keys)
//   rows         child table whose key is this table's key + more columns (composition, e.g. offer → offer_break)
//   context      a shared key column (e.g. org) stays off the form: it comes from the session
//   system       version / changed / who (kept by triggers) stay off, listed in source.system
//   image        child table with the same key as this one and a bytea column data (tools/attachments.sql) → image field;
//                without a thumbnail column (thumb) a file field; add the allowed kinds by hand ("types": ["zip", "csv"])
//   rows-max     a child table becomes a rows field only with ≤ --rows-max (8) columns
// Records (whole table, --limit 20000), an example and the lookup data of references go to <out>/data/
// (real data: keep it out of git). Labels are made from column names; edit them, or make them { "en": …, "fi": … }.
import pg from 'pg';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const all = (n) => args.flatMap((a, i) => (a === `--${n}` ? [args[i + 1]] : []));
const SCHEMA = opt('schema', 'public');
const TABLES = all('table');
const CONTEXT = opt('context', null);
const OUT = opt('out', 'my-schemas');
const ROWS_MAX = +opt('rows-max', 8); // a wider child table gets a form of its own
const SYSTEM = new Set(opt('system', 'version,changed,who').split(','));
if (!TABLES.length) { console.error('give --table <name> (several allowed)'); process.exit(1); }

const db = new pg.Client(opt('url') ? { connectionString: opt('url') } : { ssl: process.env.PGSSLMODE === 'require' ? { rejectUnauthorized: false } : undefined });
await db.connect();
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const ident = (s) => '"' + s.replace(/"/g, '""') + '"';
const tableName = (t) => `${ident(SCHEMA)}.${ident(t)}`;

// --- structure ---
async function columnsOf(t) {
  return q(`select a.attnum, a.attname as name, format_type(a.atttypid, a.atttypmod) as type, t.typname, a.attnotnull as notnull,
              pg_get_expr(d.adbin, d.adrelid) as def, col_description(a.attrelid, a.attnum) as comment,
              t.typtype, (select array_agg(e.enumlabel::text order by e.enumsortorder) from pg_enum e where e.enumtypid = t.oid) as enum
            from pg_attribute a join pg_type t on t.oid = a.atttypid left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
            where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`, [`${SCHEMA}.${t}`]);
}
async function constraintsOf(t) {
  return q(`select c.contype as kind, c.conname as name, pg_get_constraintdef(c.oid) as def,
              (select array_agg(a.attname::text order by k.i) from unnest(c.conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n) as columns,
              c.confrelid::regclass::text as target,
              (select array_agg(a.attname::text order by k.i) from unnest(c.confkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n) as targets
            from pg_constraint c where c.conrelid = $1::regclass`, [`${SCHEMA}.${t}`]);
}
async function childrenOf(t) {
  return q(`select c.conrelid::regclass::text as table,
              (select array_agg(a.attname::text order by k.i) from unnest(c.conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n) as columns,
              (select array_agg(a.attname::text order by k.i) from unnest(c.confkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n) as targets
            from pg_constraint c where c.contype = 'f' and c.confrelid = $1::regclass`, [`${SCHEMA}.${t}`]);
}
const bare = (r) => r.replace(/^.*\./, '').replace(/"/g, '');

// --- labels: a few common abbreviations, otherwise the column name made readable ---
const WORDS = { id: 'ID', mpn: 'MPN', url: 'Link', moq: 'MOQ', qty: 'Quantity', rohs: 'RoHS', reach: 'REACH', msl: 'MSL', eccn: 'ECCN', hts: 'HTS' };
const labelOf = (n) => WORDS[n] ?? (n.charAt(0).toUpperCase() + n.slice(1)).replace(/_/g, ' ');

// --- one column → a field ---
async function field(t, c, cons, fk, lookups) {
  const k = { name: c.name, label: labelOf(c.name) };
  const type = c.type;
  if (/^(integer|bigint|smallint)$/.test(type)) Object.assign(k, { type: 'number', integer: true, width: 8 });
  else if (/^(numeric|real|double precision)/.test(type)) Object.assign(k, { type: 'number', width: 10 });
  else if (type === 'boolean') k.type = 'toggle';
  else if (/^(date|timestamp)/.test(type)) Object.assign(k, { type: 'date', width: 10 });
  else if (/^(url|datasheet|link|href)$/.test(c.name)) Object.assign(k, { type: 'link', width: 48 });
  else if (/^(description|note|notes|comment|text|reason)$/.test(c.name)) Object.assign(k, { type: 'textarea', width: 64, lines: 2 });
  else k.type = 'text';
  if (c.typtype === 'e' && c.enum) { k.type = c.enum.length <= 6 ? 'buttons' : 'select'; k.options = c.enum; }

  if (c.notnull && c.def == null && k.type !== 'toggle') k.required = true;
  if (c.comment) k.help = c.comment;

  for (const x of cons.filter((x) => x.kind === 'c' && x.columns?.length === 1 && x.columns[0] === c.name)) {
    const m = x.def;
    let r;
    if (/<> ''::text/.test(m)) k.required = true;
    if ((r = m.match(/>= \(?(-?[\d.]+)\)?/))) k.min = Number(r[1]);
    if ((r = m.match(/> \(?(-?[\d.]+)\)?/)) && !/>=/.test(m)) k.min = Number(r[1]) + (k.integer ? 1 : 0);
    if ((r = m.match(/<= \(?(-?[\d.]+)\)?/))) k.max = Number(r[1]);
    if ((r = m.match(/~ '((?:[^']|'')+)'::text/))) k.pattern = r[1].replace(/''/g, "'");
    if ((r = m.match(/ANY \(ARRAY\[(.+)\]\)/))) {
      k.options = [...r[1].matchAll(/'((?:[^']|'')*)'::[a-z ]+/g)].map((y) => y[1].replace(/''/g, "'"));
      k.type = k.options.length <= 6 && k.options.every((v) => v.length <= 14) ? 'buttons' : 'select';
    }
  }

  // single-column foreign key to a small lookup table → select of its values
  if (fk && fk.columns.length === 1) {
    const lt = lookups.get(fk.target) ?? await lookupTable(fk.target, fk.targets[0]);
    lookups.set(fk.target, lt);
    if (lt) {
      k.type = lt.length <= 6 && lt.every((v) => v.length <= 14) ? 'buttons' : 'select';
      k.options = lt;
      if (k.type === 'select') k.width = Math.min(24, Math.max(8, ...lt.map((v) => v.length + 1)));
    }
  }

  // width from the data: 95 % of the values fit
  if ((k.type === 'text' || k.type === 'link') && !k.options) {
    const [r] = await q(`select percentile_disc(0.95) within group (order by length(${ident(c.name)}::text)) as p from ${tableName(t)} where ${ident(c.name)} is not null`);
    const max = c.type.match(/varying\((\d+)\)/)?.[1];
    if (r?.p) k.width = Math.max(8, Math.min(48, r.p + 2));
    else k.width = k.type === 'link' ? 48 : 20;
    if (max) { k.maxLength = +max; k.width = Math.min(k.width, +max); }
  }
  return k;
}

async function lookupTable(target, column) {
  const [{ n }] = await q(`select count(*)::int as n from ${target}`);
  if (n > 60) return null;
  return (await q(`select ${ident(column)}::text as v from ${target} order by 1`)).map((r) => r.v);
}

const displayColumns = (cols, key) => {
  const known = ['mpn', 'name', 'title', 'code', 'maker', 'description'];
  return [...key, ...known.filter((n) => cols.includes(n) && !key.includes(n))].slice(0, 5);
};

// --- table → schema ---
async function table(t, lookups, depth = 0) {
  const cs = await columnsOf(t);
  const cons = await constraintsOf(t);
  const pk = cons.find((c) => c.kind === 'p')?.columns ?? [];
  const fks = cons.filter((c) => c.kind === 'f');
  const used = new Set([...(CONTEXT ? [CONTEXT] : []), ...SYSTEM]);
  const keyFields = [], others = [];
  const refs = {};

  // composite foreign keys → one reference field (the context column is part of the key)
  for (const fk of fks.filter((f) => f.columns.length > 1)) {
    const own = fk.columns.filter((c) => c !== CONTEXT);
    if (own.length !== 1) continue;
    const target = bare(fk.target);
    const tcols = (await columnsOf(target)).map((c) => c.name);
    const tkey = fk.targets;
    const shown = displayColumns(tcols, tkey.filter((c) => c !== CONTEXT));
    refs[own[0]] = {
      name: own[0], label: labelOf(own[0]), type: 'reference', width: 30, required: true,
      reference: {
        table: target, key: tkey, map: Object.fromEntries(fk.columns.map((c, i) => [c, tkey[i]])),
        display: shown.slice(0, 2).map((n) => `{${n}}`).join('  '),
        detail: shown.slice(2).map((n) => `{${n}}`).join(' · ') || undefined,
        columns: shown.map((n) => ({ name: n, label: labelOf(n), ...(n === 'description' ? { width: 40 } : {}) })),
      },
    };
    own.forEach((c) => used.add(c));
  }

  for (const c of cs) {
    if (used.has(c.name) && !refs[c.name]) continue;
    const k = refs[c.name] ?? await field(t, c, cons, fks.find((f) => f.columns.length === 1 && f.columns[0] === c.name), lookups);
    (pk.includes(c.name) ? keyFields : others).push(k);
  }
  if (depth > 0) return { fields: [...keyFields, ...others] };

  const sections = [];
  if (keyFields.length) sections.push({ title: 'Key', fields: keyFields });
  sections.push({ title: 'Details', fields: others });

  // composition children: child key = this key (same order) + more columns
  for (const ch of await childrenOf(t)) {
    const ct = bare(ch.table);
    const ccons = await constraintsOf(ct);
    const cpk = ccons.find((c) => c.kind === 'p')?.columns ?? [];
    const sameKey = ch.targets.length === pk.length && pk.every((p, i) => ch.targets[i] === p) && ch.columns.every((c, i) => cpk[i] === c);
    if (!sameKey) continue;
    // attachment table: same key as the parent (one per row) and a bytea column data → image or file field
    if (cpk.length === ch.columns.length) {
      const ccols = await columnsOf(ct);
      if (ccols.some((x) => x.name === 'data' && x.typname === 'bytea')) {
        const image = ccols.some((x) => x.name === 'thumb');
        sections[sections.length - 1].fields.push(image ? { name: 'image', label: 'Image', type: 'image', newLine: true, source: { table: ct, key: ch.columns } }
          : { name: ct, label: labelOf(ct), type: 'file', newLine: true, source: { table: ct, key: ch.columns } });
      }
      continue;
    }
    const child = await table(ct, lookups, 1);
    const cols = child.fields.filter((k) => !ch.columns.includes(k.name) && k.type !== 'rows' && k.type !== 'reference')
      .map(({ help, newLine, ...k }) => (k.type === 'textarea' ? { ...k, type: 'text', width: 30, lines: undefined }
        : k.width > 24 && k.type !== 'link' ? { ...k, width: 24 } : k.type === 'link' ? { ...k, width: 36 } : k));
    if (cols.length > ROWS_MAX) { console.log(`  ${ct}: ${cols.length} columns > ${ROWS_MAX}, not a rows field (give it a form of its own)`); continue; }
    sections.push({ title: labelOf(ct), fields: [{ name: ct, label: labelOf(ct), type: 'rows', columns: cols,
      source: { table: ct, key: ch.columns, rowKey: cpk.slice(ch.columns.length) } }] });
  }

  // a new line before large fields keeps the layout calm
  for (const s of sections) for (const k of s.fields) if (k.type === 'textarea' || k.type === 'rows' || (k.width ?? 0) >= 40) k.newLine = true;

  return {
    name: t, title: labelOf(t), description: `Default schema of table ${SCHEMA}.${t} (tools/schema-from-db.mjs ${new Date().toISOString().slice(0, 10)})`,
    source: { schema: SCHEMA, table: t, key: pk, context: CONTEXT, system: cs.map((c) => c.name).filter((n) => SYSTEM.has(n)) },
    sections,
  };
}

// --- records and lookup data (keep out of git) ---
// The whole table in form shape: reference → key object, rows → child rows, _key = the primary key (context included).
const LIMIT = +opt('limit', 20000);
const keyText = (r, cols) => cols.map((c) => r[c]).join('/');
async function records(sk) {
  const t = sk.source.table, pk = sk.source.key;
  const order = pk.length ? pk.map(ident).join(', ') : '1';
  const rows = await q(`select * from ${tableName(t)} order by ${order} limit ${LIMIT}`);
  const fields = sk.sections.flatMap((s) => s.fields);
  const children = {};
  for (const k of fields.filter((k) => k.type === 'rows' && k.source)) {
    const cr = await q(`select * from ${tableName(k.source.table)} order by ${[...k.source.key, ...k.source.rowKey].map(ident).join(', ')}`);
    const groups = (children[k.name] = new Map());
    for (const r of cr) {
      const a = keyText(r, k.source.key);
      if (!groups.has(a)) groups.set(a, []);
      groups.get(a).push(Object.fromEntries(k.columns.map((c) => [c.name, convert(c, r[c.name])])));
    }
  }
  return rows.map((row) => {
    const e = { _key: Object.fromEntries(pk.map((c) => [c, row[c]])) };
    for (const k of fields) {
      if (k.type === 'reference') e[k.name] = Object.fromEntries(Object.entries(k.reference.map).map(([own, theirs]) => [theirs, row[own]]));
      else if (k.type === 'rows') e[k.name] = children[k.name]?.get(keyText(row, pk)) ?? [];
      else if (k.type !== 'image' && k.type !== 'file') e[k.name] = convert(k, row[k.name]);
    }
    if (sk.source.context) e[sk.source.context] = row[sk.source.context];
    return e;
  });
}
function convert(k, v) {
  if (v == null) return undefined;
  if (k.type === 'date') return new Date(v).toISOString().slice(0, 10);
  if (k.type === 'number') return Number(v);
  return v;
}
async function lookupData(sk) {
  const out = {};
  for (const k of sk.sections.flatMap((s) => s.fields).filter((k) => k.type === 'reference')) {
    const r = k.reference;
    const cols = [...new Set([...r.key, ...r.columns.map((c) => c.name)])];
    out[r.table] = await q(`select ${cols.map(ident).join(', ')} from ${tableName(r.table)} order by ${r.key.map(ident).join(', ')} limit 5000`);
  }
  return out;
}

mkdirSync(join(OUT, 'data'), { recursive: true });
const lookups = new Map();
for (const t of TABLES) {
  const sk = await table(t, lookups);
  writeFileSync(join(OUT, `${t}.json`), JSON.stringify(sk, (k, v) => (v === undefined ? undefined : v), 2) + '\n');
  const recs = await records(sk);
  const data = { example: recs[Math.floor(Math.random() * recs.length)] ?? {}, records: recs, tables: await lookupData(sk) };
  writeFileSync(join(OUT, 'data', `${t}.json`), JSON.stringify(data) + '\n');
  const n = sk.sections.reduce((a, s) => a + s.fields.length, 0);
  console.log(`${t}: ${sk.sections.length} sections, ${n} fields, ${recs.length} records → ${join(OUT, t + '.json')} (+ data/${t}.json)`);
}
await db.end();
