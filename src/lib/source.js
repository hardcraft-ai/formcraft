// SPDX-License-Identifier: Apache-2.0
// Row source of the table view. Two ways, same query (src/lib/query.js):
//   server  a page at a time from the backend: only the visible range (plus a margin) is fetched, pages cached per query
//   local   the whole table once, search/filter/sort in the browser without delay
//   auto    local if there are at most LOCAL_MAX rows, else server
import { call } from './api.js';
import { run, searchText } from './query.js';

export const PAGE = 100;
const LOCAL_MAX = 3000;

export function createSource(mode = 'auto') {
  const listeners = new Set();
  const changed = () => listeners.forEach((f) => f());
  let using = mode === 'auto' ? null : mode;
  let query = {};
  let generation = 0;
  let matched = 0, total = 0;
  const stats = { pages: 0, rowsFetched: 0, ms: 0 };
  // server
  let pages = new Map(); // page → rows | Promise
  // local
  let all = null, result = [];

  async function decideMode() {
    if (using) return;
    const r = await call('query', { limit: 1 });
    total = r.total;
    using = total <= LOCAL_MAX ? 'local' : 'server';
  }

  /** The data changed (a save): fetch the result again with the same query. */
  function refresh() { all = null; return set(query); }

  async function set(next) {
    query = next;
    const g = ++generation;
    await decideMode();
    if (g !== generation) return;
    const t0 = performance.now();
    if (using === 'local') {
      if (!all) {
        const r = await call('query', { limit: 20000 });
        all = r.rows;
        total = r.total;
        const fields = Object.keys(all[0] ?? {}).filter((k) => k !== '_key');
        for (const x of all) x._search = searchText(x, fields);
        stats.pages = 1; stats.rowsFetched = all.length;
      }
      if (g !== generation) return;
      result = run(all, query);
      matched = result.length;
    } else {
      pages = new Map();
      stats.pages = 0; stats.rowsFetched = 0;
      const r = await call('query', { ...query, offset: 0, limit: PAGE });
      if (g !== generation) return;
      pages.set(0, r.rows);
      stats.pages = 1; stats.rowsFetched = r.rows.length;
      matched = r.matched; total = r.total;
    }
    stats.ms = +(performance.now() - t0).toFixed(1);
    changed();
  }

  /** Make rows [from, to) available (server mode fetches the pages, local mode has them). */
  function load(from, to) {
    if (using !== 'server') return;
    const g = generation;
    for (let p = Math.floor(from / PAGE); p * PAGE < Math.min(to, matched); p++) {
      if (pages.has(p)) continue;
      const t0 = performance.now();
      const promise = call('query', { ...query, offset: p * PAGE, limit: PAGE }).then((r) => {
        if (g !== generation) return;
        pages.set(p, r.rows);
        stats.pages++; stats.rowsFetched += r.rows.length;
        stats.ms = +(performance.now() - t0).toFixed(1);
        changed();
      });
      pages.set(p, promise);
    }
  }

  function row(i) {
    if (using === 'local') return result[i];
    const page = pages.get(Math.floor(i / PAGE));
    return Array.isArray(page) ? page[i % PAGE] : undefined;
  }

  /** Index of a record in the current result (the form's previous/next). */
  async function position(key) {
    const k = JSON.stringify(key);
    if (using === 'local') return result.findIndex((r) => JSON.stringify(r._key) === k);
    return (await call('position', { ...query, key })).position;
  }

  /** Row i, fetched if needed. */
  async function fetch(i) {
    if (i < 0 || i >= matched) return null;
    if (using === 'local') return result[i];
    load(i, i + 1);
    const p = pages.get(Math.floor(i / PAGE));
    if (p instanceof Promise) await p;
    return row(i);
  }

  return {
    set, refresh, load, row, position, fetch,
    subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
    get query() { return query; },
    get matched() { return matched; },
    get total() { return total; },
    get mode() { return using ?? mode; },
    get stats() { return stats; },
  };
}
