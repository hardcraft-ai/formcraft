// SPDX-License-Identifier: Apache-2.0
// Table query: search, per-field filters and sort order. The same code runs on the server (paging) and in the browser
// (local source, whole result at once), so both give the same result.
//   query  = { search: 'words', filter: { field: condition }, sort: [{ field, dir: 1 | -1 }] }
//   condition: { contains } · { min, max } (inclusive) · { values: [...] } ('' = empty) · { is: true|false } · { empty: true|false }

const isEmpty = (v) => v == null || v === '';

/** Empty values sort after everything else; numbers numerically, text with natural number order. */
export const compare = (a, b) => (isEmpty(a) ? (isEmpty(b) ? 0 : 1) : isEmpty(b) ? -1
  : typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true }));

export function matches(v, c) {
  const empty = isEmpty(v);
  if (c.empty != null) return c.empty === empty;
  if (c.contains != null) return !empty && String(v).toLowerCase().includes(String(c.contains).toLowerCase());
  if (c.values) return c.values.includes(empty ? '' : String(v));
  if (c.is != null) return !!v === c.is;
  if (c.min != null || c.max != null) {
    if (empty) return false;
    if (c.min != null && compare(v, c.min) < 0) return false;
    if (c.max != null && compare(v, c.max) > 0) return false;
  }
  return true;
}

/** Search text for a row, built once (all listed fields), so searching stays fast. */
export const searchText = (r, fields) => fields.map((k) => String(r[k] ?? '').toLowerCase()).join('\u0001');

export function run(rows, { search = '', filter = {}, sort = [] } = {}, searchKey = (r) => r._search) {
  const words = String(search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const conditions = Object.entries(filter ?? {});
  let t = rows.filter((r) => (!words.length || words.every((w) => searchKey(r).includes(w))) && conditions.every(([k, c]) => matches(r[k], c)));
  // empties last in both directions (like a database's "nulls last")
  if (sort?.length) t = [...t].sort((a, b) => {
    for (const { field, dir } of sort) {
      if (isEmpty(a[field]) !== isEmpty(b[field])) return isEmpty(a[field]) ? 1 : -1;
      const v = compare(a[field], b[field]);
      if (v) return v * (dir < 0 ? -1 : 1);
    }
    return 0;
  });
  return t;
}
