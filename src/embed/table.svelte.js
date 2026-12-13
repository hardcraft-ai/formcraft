// SPDX-License-Identifier: Apache-2.0
// FormCraft's data table as a library for any page (npm run build:lib → dist-lib/formcraft-table.js + .css):
// the page has the rows already and says how to show each column; the table gives search, per-column filters, sort on
// several columns, column picker and widths, keyboard (↑↓ PgUp PgDn Home End, Enter opens, space selects, ⌘C copies
// TSV, / searches, Alt+F filters) and virtual scrolling, so thousands of rows stay fast.
//
//   import { mountTable } from './formcraft-table.js';   // + <link rel="stylesheet" href="formcraft-table.css">
//   const table = mountTable(element, {
//     columns: [{ key, label, get, text?, html?, type?, width?, cls? }],  get(row) → value to sort and filter by;
//                       text(row) → plain text (search, copy, tooltip; default String(get)); html(row) → cell HTML
//                       (the page's own markup: escape what it shows); type: text | number | date (default from values)
//     rows, rowKey?: (row) → key (default the index), onOpen?: (row) → …, title?, rowHeight?, lang?: 'en' | 'fi',
//     search?: text to search for at start (instead of the remembered search),
//     fill?: columns share the full width in proportion to their widths (default true),
//     storageKey?: remembers the query, columns and widths in localStorage under this name,
//   });
//   table.update({ rows, columns })   new data or columns, the query stays
//   table.result()                    the rows as they are shown (filtered and sorted): for the page's own export
//   table.destroy()
// Colours come from the page: set --fc-text, --fc-muted, --fc-panel, --fc-line, --fc-accent, --fc-accent-text on the
// element or above it (formcraft-table.css has neutral defaults).
import { mount, unmount } from 'svelte';
import Table from '../lib/Table.svelte';
import { createRowsSource } from '../lib/rowsSource.js';
import { useLang } from '../lib/i18n.js';
import '../table.css';
import './embed.css';

const typeOf = (col, rows) => {
  if (col.type) return col.type;
  let seen = 0;
  for (const r of rows.slice(0, 200)) {
    const v = col.get(r);
    if (v == null || v === '') continue;
    if (typeof v !== 'number') return 'text';
    seen++;
  }
  return seen ? 'number' : 'text';
};

// Default width in characters: the 90th percentile of the column's text (longest line), at least the label.
const widthOf = (col, texts) => {
  if (col.width) return col.width;
  const n = texts.map((t) => Math.max(0, ...t.split('\n').map((l) => l.length))).sort((a, b) => a - b);
  const p90 = n.length ? n[Math.floor((n.length - 1) * 0.9)] : 0;
  return Math.min(32, Math.max(6, (col.label ?? col.key).length + 3, p90 + 2));
};

export function mountTable(target, options) {
  if (options.lang) useLang(options.lang);
  let opts = { ...options };
  const store = opts.storageKey ? `fc-table-${opts.storageKey}` : null;
  const saved = (() => { try { return store ? JSON.parse(localStorage.getItem(store) ?? 'null') : null; } catch { return null; } })() ?? {};
  const source = createRowsSource();
  const props = $state({
    schema: null,
    source,
    query: { search: '', filter: {}, sort: [], ...(saved.query ?? {}), ...(opts.search != null ? { search: opts.search } : {}) },
    onopen: (key, i) => { const r = source.row(i); if (r) opts.onOpen?.(r._src); },
    onlist: (list) => { props.schema = { ...props.schema, list: { ...list, rowHeight: opts.rowHeight, fill: opts.fill ?? true } }; persist(); },
  });
  function persist() {
    if (!store) return;
    const { columns, widths, density } = props.schema.list ?? {};
    try { localStorage.setItem(store, JSON.stringify({ query: $state.snapshot(props.query), list: { columns, widths, density } })); } catch { /* full or blocked */ }
  }
  function build() {
    const rows = opts.rows ?? [];
    const cols = opts.columns ?? [];
    const data = rows.map((r, i) => {
      const x = { _key: opts.rowKey ? opts.rowKey(r) : i, _src: r, _text: {} };
      for (const c of cols) {
        x[c.key] = c.get(r);
        x._text[c.key] = c.text ? String(c.text(r) ?? '') : x[c.key] == null || x[c.key] === Infinity ? '' : String(x[c.key]);
      }
      x._search = cols.map((c) => x._text[c.key].toLowerCase()).join('\u0001');
      return x;
    });
    const fields = cols.map((c) => ({
      name: c.key, label: c.label ?? c.key, type: typeOf(c, rows), cls: c.cls,
      width: widthOf(c, data.slice(0, 500).map((x) => x._text[c.key])),
      ...(c.html ? { render: c.html } : {}),
    }));
    const list = { ...(saved.list ?? {}), ...(props.schema?.list ?? {}), rowHeight: opts.rowHeight, fill: opts.fill ?? true };
    if (list.columns) list.columns = list.columns.filter((n) => cols.some((c) => c.key === n));
    if (!list.columns?.length) delete list.columns;
    props.schema = { name: opts.storageKey ?? 'table', title: opts.title ?? '', sections: [{ fields }], list: { columns: cols.filter((c) => !c.hidden).map((c) => c.key), ...list } };
    source.setRows(data);
  }
  build();
  const el = document.createElement('div');
  el.className = 'fc-embed';
  target.replaceChildren(el);
  const app = mount(Table, { target: el, props });
  $effect.root(() => { $effect(() => { JSON.stringify(props.query); persist(); }); });
  return {
    update(next) { opts = { ...opts, ...next }; build(); },
    result: () => source.result.map((x) => x._src),
    destroy() { unmount(app); el.remove(); },
  };
}
