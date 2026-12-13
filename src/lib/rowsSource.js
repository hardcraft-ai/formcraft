// SPDX-License-Identifier: Apache-2.0
// Row source of the table library: no backend, so no transport (src/lib/source.js is the app's).
import { run } from './query.js';

/** Source over rows the page already has (the table library): the same query (search, filters, sort) in the browser.
 *  rows: [{ _key, field: value …, _search?, _src? }]; replace them with setRows(). */
export function createRowsSource(rows = []) {
  const listeners = new Set();
  let all = rows, query = {}, result = [];
  const stats = { pages: 1, rowsFetched: 0, ms: 0 };
  const changed = () => listeners.forEach((f) => f());
  async function set(next) {
    query = next;
    const t0 = performance.now();
    result = run(all, query);
    stats.rowsFetched = all.length;
    stats.ms = +(performance.now() - t0).toFixed(1);
    changed();
  }
  return {
    set,
    refresh: () => set(query),
    setRows(next) { all = next; return set(query); },
    load() {},
    row: (i) => result[i],
    position: async (key) => { const k = JSON.stringify(key); return result.findIndex((r) => JSON.stringify(r._key) === k); },
    fetch: async (i) => result[i] ?? null,
    subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
    get query() { return query; },
    get matched() { return result.length; },
    get total() { return all.length; },
    get result() { return result; },
    get mode() { return 'local'; },
    get stats() { return stats; },
  };
}
