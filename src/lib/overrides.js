// SPDX-License-Identifier: Apache-2.0
// User adjustments on top of a schema generated from the database. The base schema (src/schemas/<table>.json) comes
// from a generator and can be regenerated at any time; edits are kept as a difference that is applied to the new base:
//
//   { title?, description?, lists?, list? (table columns, widths, density),
//     fields:   { name: { property: value | null } },   null = remove the base property
//     hidden:   [name],                                 base fields removed from the form
//     added:    { name: field },                        fields the base does not have
//     sections: [{ title, fields: [name] }] }           order and grouping, when changed
//
// A new database column (not yet in the overrides) appears at the end of its base section; a dropped column vanishes.

const copy = (o) => JSON.parse(JSON.stringify(o));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const fieldsInOrder = (s) => s.sections.flatMap((o) => o.fields);
const SKIP = new Set(['sections']);
const TOP = ['title', 'description', 'lists', 'list'];

export function merge(base, ov) {
  const out = copy(base);
  if (!ov) return out;
  for (const a of TOP) if (ov[a] !== undefined) out[a] = copy(ov[a]);

  const all = new Map();
  const baseSection = new Map();
  for (const s of out.sections) for (const f of s.fields) { all.set(f.name, f); baseSection.set(f.name, JSON.stringify(s.title)); }
  for (const [n, change] of Object.entries(ov.fields ?? {})) {
    const f = all.get(n);
    if (!f) continue; // column dropped from the database
    for (const [a, v] of Object.entries(change)) { if (v === null) delete f[a]; else f[a] = copy(v); }
  }
  for (const [n, f] of Object.entries(ov.added ?? {})) if (!all.has(n)) all.set(n, copy(f));
  const hidden = new Set(ov.hidden ?? []);

  if (ov.sections) {
    const placed = new Set();
    out.sections = ov.sections.map((s) => ({
      title: s.title,
      fields: s.fields.filter((n) => all.has(n) && !hidden.has(n) && !placed.has(n)).map((n) => (placed.add(n), all.get(n))),
    }));
    // new field in the base: into its base section if one with that title still exists, else the last one
    for (const f of fieldsInOrder(base)) {
      if (placed.has(f.name) || hidden.has(f.name)) continue;
      const s = out.sections.find((x) => JSON.stringify(x.title) === baseSection.get(f.name)) ?? out.sections.at(-1);
      s?.fields.push(all.get(f.name));
    }
  } else {
    for (const s of out.sections) s.fields = s.fields.filter((f) => !hidden.has(f.name));
    const added = Object.keys(ov.added ?? {}).filter((n) => !baseSection.has(n));
    if (added.length) out.sections.at(-1).fields.push(...added.map((n) => all.get(n)));
  }
  out.sections = out.sections.filter((s) => s.fields.length || ov.sections);
  return out;
}

export function diff(base, edited) {
  const ov = {};
  for (const a of TOP) if (!same(base[a], edited[a])) ov[a] = copy(edited[a] ?? null);

  const before = new Map(fieldsInOrder(base).map((f) => [f.name, f]));
  const now = new Map(fieldsInOrder(edited).map((f) => [f.name, f]));
  const fields = {}, added = {}, hidden = [];
  for (const [n, f] of before) {
    const m = now.get(n);
    if (!m) { hidden.push(n); continue; }
    const d = {};
    for (const a of new Set([...Object.keys(f), ...Object.keys(m)])) {
      if (SKIP.has(a) || same(f[a], m[a])) continue;
      d[a] = m[a] === undefined ? null : copy(m[a]);
    }
    if (Object.keys(d).length) fields[n] = d;
  }
  for (const [n, m] of now) if (!before.has(n)) added[n] = copy(m);
  if (Object.keys(fields).length) ov.fields = fields;
  if (Object.keys(added).length) ov.added = added;
  if (hidden.length) ov.hidden = hidden;

  const layout = (s) => s.sections.map((x) => ({ title: x.title, fields: x.fields.map((f) => f.name) }));
  // the base layout with the hides and additions applied: if that equals the edited one, sections need not be stored
  const expected = layout(merge(base, { ...ov, sections: undefined }));
  if (!same(expected, layout(edited))) ov.sections = layout(edited);
  return ov;
}

export const isEmpty = (ov) => !ov || Object.keys(ov).length === 0;
