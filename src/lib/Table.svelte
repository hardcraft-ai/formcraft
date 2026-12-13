<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  // Data table from the form's schema. Keys (in the table):
  //   ↑/↓ PgUp/PgDn Home/End  cursor · Enter opens on the form · space selects · Ctrl/⌘+C copies the selected rows (TSV)
  //   Esc clears the selection · / to the search (in the search Enter or ↓ back to the table) · Alt+F to the column filters
  // Header: a click sorts (ascending → descending → none), Shift adds a secondary sort. Drag a column edge for its width.
  import { onMount, tick } from 'svelte';
  import { formatNumber, formatDate } from './values.js';
  import { t, label } from './i18n.js';

  let { schema, source, query = $bindable({ search: '', filter: {}, sort: [] }), selected = null, onopen, onlist } = $props();

  // --- columns: the schema's list.columns or a default (key + the first fields) ---
  const fields = $derived(schema.sections.flatMap((o) => o.fields).filter((k) => !['rows', 'image', 'file'].includes(k.type)));
  const FIELD = $derived(Object.fromEntries(fields.map((k) => [k.name, k])));
  const defaultColumns = $derived(fields.filter((k) => k.type !== 'textarea' || k.name === 'description').slice(0, 9).map((k) => k.name));
  const columns = $derived((schema.list?.columns ?? defaultColumns).filter((n) => FIELD[n]));
  const widths = $derived(schema.list?.widths ?? {});
  const density = $derived(schema.list?.density ?? 'normal');
  // rowHeight: a host page whose cells hold more than a line (the table library) sets the height itself
  const ROW = $derived(schema.list?.rowHeight ?? { compact: 24, normal: 30, roomy: 38 }[density] ?? 30);
  const width = (n) => widths[n] ?? Math.min(48, Math.max(6, FIELD[n]?.type === 'number' ? 11 : 0, FIELD[n]?.width ?? 12, (label(FIELD[n]?.label)?.length ?? 4) + 3));
  const right = (k) => k?.type === 'number' || k?.type === 'quantity';

  function setList(change) {
    onlist?.({ columns, widths, density, ...schema.list, ...change });
  }

  // --- source ---
  let version = $state(0);
  $effect(() => source.subscribe(() => version++));
  let error = $state(null);
  $effect(() => {
    const q = $state.snapshot(query);
    source.set(q).then(() => { error = null; cursor = Math.min(cursor, Math.max(0, source.matched - 1)); }, (e) => (error = e.message));
  });

  // --- virtual scrolling ---
  let area;
  let height = $state(600);
  let scroll = $state(0);
  const BUFFER = 20;
  const first = $derived(Math.max(0, Math.floor(scroll / ROW) - BUFFER));
  const last = $derived((version, Math.min(source.matched, Math.ceil((scroll + height) / ROW) + BUFFER)));
  const visibleRows = $derived.by(() => {
    version;
    const out = [];
    for (let i = first; i < last; i++) out.push({ i, r: source.row(i) });
    return out;
  });
  // the source is not reactive: numbers go through the version counter
  const matched = $derived((version, source.matched));
  const total = $derived((version, source.total));
  const stats = $derived((version, { ...source.stats, mode: source.mode }));
  $effect(() => { version; source.load(first, last); });

  // --- cursor and selection ---
  let cursor = $state(0);
  let picked = $state(new Set()); // keys as JSON text
  const keyT = (r) => JSON.stringify(r?._key);

  async function goTo(i) {
    cursor = Math.max(0, Math.min(source.matched - 1, i));
    const y = cursor * ROW;
    if (y < area.scrollTop) area.scrollTop = y;
    else if (y + ROW > area.scrollTop + area.clientHeight) area.scrollTop = y + ROW - area.clientHeight;
  }

  function open(i) {
    const r = source.row(i);
    if (r) onopen?.(r._key, i);
  }

  async function copy() {
    const rows = [];
    for (let i = 0; i < source.matched; i++) {
      const r = source.row(i);
      if (r && picked.has(keyT(r))) rows.push(r);
    }
    if (!rows.length) { const r = source.row(cursor); if (r) rows.push(r); }
    const tsv = [columns.map((n) => label(FIELD[n].label)).join('\t'), ...rows.map((r) => columns.map((n) => shown(FIELD[n], r[n])).join('\t'))].join('\n');
    await navigator.clipboard.writeText(tsv);
    notice = t('table.copied', { n: rows.length });
    setTimeout(() => (notice = null), 2500);
  }
  let notice = $state(null);

  function keydown(e) {
    const page = Math.max(1, Math.floor(area.clientHeight / ROW) - 1);
    if (e.key === 'ArrowDown') { e.preventDefault(); goTo(cursor + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); goTo(cursor - 1); }
    else if (e.key === 'PageDown') { e.preventDefault(); goTo(cursor + page); }
    else if (e.key === 'PageUp') { e.preventDefault(); goTo(cursor - page); }
    else if (e.key === 'Home') { e.preventDefault(); goTo(0); }
    else if (e.key === 'End') { e.preventDefault(); goTo(source.matched - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); open(cursor); }
    else if (e.key === ' ') {
      e.preventDefault();
      const r = source.row(cursor);
      if (r) { const a = keyT(r); const s = new Set(picked); s.has(a) ? s.delete(a) : s.add(a); picked = s; }
      goTo(cursor + 1);
    } else if (e.key === 'Escape') { picked = new Set(); }
    else if ((e.ctrlKey || e.metaKey) && e.key === 'c') { e.preventDefault(); copy(); }
    else if (e.key === '/') { e.preventDefault(); searchInput.focus(); searchInput.select(); }
  }

  // --- search and filters ---
  let searchInput;
  let searchText = $state(query.search ?? '');
  let searchTimer;
  function searchChanged() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { query.search = searchText; }, 120);
  }
  function searchKeydown(e) {
    if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); clearTimeout(searchTimer); query.search = searchText; area.focus(); }
    else if (e.key === 'Escape' && searchText) { e.preventDefault(); e.stopPropagation(); searchText = ''; query.search = ''; }
  }

  // filter text → condition (query.js): text contains · = empty · * not empty · number/date: 10..50, >=5, <5, 5, 2026-11
  const EMPTY_OPTION = '\u0000empty';
  let filterTexts = $state(Object.fromEntries(Object.entries(query.filter ?? {}).map(([k, c]) => [k, conditionText(c)])));
  function conditionText(c) {
    if (c.empty === true) return '=';
    if (c.empty === false) return '*';
    if (c.contains != null) return c.contains;
    if (c.values) return c.values[0] === '' ? EMPTY_OPTION : c.values[0];
    if (c.is != null) return c.is ? 'y' : 'n';
    if (c.min != null && c.max != null) return c.min === c.max ? String(c.min) : `${c.min}..${c.max}`;
    if (c.min != null) return `>=${c.min}`;
    if (c.max != null) return `<=${c.max}`;
    return '';
  }
  function parseCondition(k, s) {
    s = s.trim();
    if (!s) return null;
    if (s === '=') return { empty: true };
    if (s === '*') return { empty: false };
    if (k.type === 'toggle') return { is: s === 'y' };
    if (k.type === 'select' || k.type === 'buttons') return { values: [s === EMPTY_OPTION ? '' : s] };
    if (k.type === 'number' || k.type === 'quantity' || k.type === 'date') {
      const val = (x) => (k.type === 'date' ? x : Number(x.replace(',', '.').replace(/\s/g, '')));
      let m;
      if (k.type === 'date' && /^\d{4}-\d{2}$/.test(s)) return { min: `${s}-01`, max: `${s}-31` };
      if (k.type === 'date' && /^\d{4}$/.test(s)) return { min: `${s}-01-01`, max: `${s}-12-31` };
      if ((m = s.match(/^(.*)\.\.(.*)$/))) return { ...(m[1].trim() ? { min: val(m[1].trim()) } : {}), ...(m[2].trim() ? { max: val(m[2].trim()) } : {}) };
      if ((m = s.match(/^>=?\s*(.+)$/))) return { min: val(m[1]) };
      if ((m = s.match(/^<=?\s*(.+)$/))) return { max: val(m[1]) };
      return { min: val(s), max: val(s) };
    }
    return { contains: s };
  }
  let filterTimer;
  function filterChanged(n) {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => {
      const c = parseCondition(FIELD[n], filterTexts[n] ?? '');
      const f = { ...query.filter };
      if (c) f[n] = c; else delete f[n];
      query.filter = f;
    }, 150);
  }
  function filterKeydown(e) {
    if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); area.focus(); }
  }
  const filterCount = $derived(Object.keys(query.filter ?? {}).length);
  function clearFilters() { filterTexts = {}; query.filter = {}; searchText = ''; query.search = ''; }

  // --- sorting ---
  function sortBy(n, add) {
    // ascending → descending → off; without Shift the other sorts go away
    const old = query.sort ?? [];
    const now = old.find((x) => x.field === n);
    const next = !now ? { field: n, dir: 1 } : now.dir === 1 ? { field: n, dir: -1 } : null;
    if (add) query.sort = now ? old.flatMap((x) => (x.field === n ? (next ? [next] : []) : [x])) : [...old, next];
    else query.sort = next ? [next] : [];
  }
  const sortMark = (n) => {
    const s = query.sort ?? [];
    const i = s.findIndex((x) => x.field === n);
    if (i < 0) return '';
    return (s[i].dir === 1 ? '▲' : '▼') + (s.length > 1 ? i + 1 : '');
  };

  // --- column width ---
  function dragWidth(e, n) {
    e.preventDefault();
    const x0 = e.clientX, w0 = width(n);
    const ch = parseFloat(getComputedStyle(area).fontSize) * 0.55;
    const moveFn = (m) => { const w = Math.max(4, Math.round(w0 + (m.clientX - x0) / ch)); setList({ widths: { ...widths, [n]: w } }); };
    const up = () => { removeEventListener('pointermove', moveFn); removeEventListener('pointerup', up); };
    addEventListener('pointermove', moveFn);
    addEventListener('pointerup', up);
  }

  // --- column picker ---
  let pickerOpen = $state(false);
  function toggleColumn(n) {
    const s = columns.includes(n) ? columns.filter((x) => x !== n) : [...columns, n].sort((a, b) => fields.findIndex((k) => k.name === a) - fields.findIndex((k) => k.name === b));
    setList({ columns: s });
  }
  function moveColumn(n, d) {
    const s = [...columns];
    const i = s.indexOf(n);
    if (i < 0 || i + d < 0 || i + d >= s.length) return;
    [s[i], s[i + d]] = [s[i + d], s[i]];
    setList({ columns: s });
  }

  // --- display value ---
  function shown(k, v) {
    if (v == null || v === '') return '';
    if (k.type === 'toggle') return v ? '✓' : '';
    if (k.type === 'date') return formatDate(String(v).slice(0, 10));
    if (k.type === 'number') return formatNumber(v) + (k.unit ? ` ${label(k.unit)}` : '');
    if (k.type === 'link') { try { const u = new URL(String(v).replace(/^\/\//, 'https://')); return u.host.replace(/^www\./, '') + u.pathname.replace(/\/$/, ''); } catch { return v; } }
    return String(v);
  }

  onMount(() => {
    height = area.clientHeight;
    const ro = new ResizeObserver(() => { if (area) height = area.clientHeight; });
    ro.observe(area);
    area.focus();
    return () => ro.disconnect();
  });

  // the opened record (also after a reload, when it is restored in the background): cursor and scroll to it
  let focused = null;
  $effect(() => {
    const a = selected ? JSON.stringify(selected) : null;
    version;
    if (!a || a === focused || !source.matched) return;
    focused = a;
    source.position(JSON.parse(a)).then(async (i) => {
      await tick();
      if (i >= 0 && area) { cursor = i; area.scrollTop = Math.max(0, i * ROW - area.clientHeight / 3); }
    });
  });

  const idColumns = $derived(schema.source?.key?.filter((n) => n !== schema.source?.context) ?? []);
  const DENSITIES = ['compact', 'normal', 'roomy'];
</script>

<svelte:window onkeydown={(e) => { if (e.altKey && e.code === 'KeyF') { e.preventDefault(); document.querySelector('.fc-dt-filter')?.focus(); } }} />

<div class="fc-dt" style="--row:{ROW}px">
  <div class="fc-dt-tools">
    {#if label(schema.title)}<h1 class="fc-dt-title">{label(schema.title)}</h1>{/if}
    <input class="fc-input fc-dt-search" style="--l:32" placeholder={t('table.searchPlaceholder')} bind:this={searchInput}
      bind:value={searchText} oninput={searchChanged} onkeydown={searchKeydown} spellcheck="false" autocomplete="off" />
    {#if filterCount || query.search}<button type="button" class="fc-dt-btn" onclick={clearFilters}>{t('table.clear', { n: filterCount + (query.search ? 1 : 0) })}</button>{/if}
    <span class="fc-dt-spacer"></span>
    <span class="fc-dt-group" role="group" aria-label={t('table.density')}>
      {#each DENSITIES as d}
        <button type="button" class="fc-dt-btn" class:selected={density === d} onclick={() => setList({ density: d })}>{t(`table.density.${d}`)}</button>
      {/each}
    </span>
    <div class="fc-dt-picker">
      <button type="button" class="fc-dt-btn" onclick={() => (pickerOpen = !pickerOpen)} aria-expanded={pickerOpen}>{t('table.columns', { shown: columns.length, all: fields.length })} ▾</button>
      {#if pickerOpen}
        <div class="fc-dt-picker-list" role="dialog" aria-label={t('table.columnsAria')}>
          <p class="fc-dt-hint">{t('table.pickerHint')}</p>
          {#each fields as k (k.name)}
            <label class="fc-dt-choice">
              <input type="checkbox" checked={columns.includes(k.name)} onchange={() => toggleColumn(k.name)}
                onkeydown={(e) => {
                  if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); moveColumn(k.name, -1); }
                  else if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); moveColumn(k.name, 1); }
                  else if (e.key === 'Escape') { pickerOpen = false; area.focus(); }
                }} />
              {label(k.label)} <span class="fc-dt-muted">{k.name}{columns.includes(k.name) ? ` · ${columns.indexOf(k.name) + 1}.` : ''}</span>
            </label>
          {/each}
          <button type="button" class="fc-dt-btn" onclick={() => setList({ columns: undefined, widths: undefined })}>{t('table.defaultColumns')}</button>
        </div>
      {/if}
    </div>
  </div>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="fc-dt-area" bind:this={area} tabindex="0" role="grid" aria-rowcount={matched} aria-label={label(schema.title)}
    onscroll={() => (scroll = area.scrollTop)} onkeydown={keydown}>
    <div class="fc-dt-body" class:fc-dt-fill={schema.list?.fill} style="--columns: 3.2em {schema.list?.fill ? columns.map((n) => `minmax(${Math.min(width(n), 10)}ch, ${width(n)}fr)`).join(' ') + ' 0' : `${columns.map((n) => `${width(n)}ch`).join(' ')} 1fr`}">
      <div class="fc-dt-heads" role="row">
        <span class="fc-dt-cell fc-dt-num" role="columnheader"></span>
        {#each columns as n}
          {@const k = FIELD[n]}
          <span class="fc-dt-cell fc-dt-head" class:fc-right={right(k)} class:fc-dt-id={idColumns.includes(n)} role="columnheader"
            aria-sort={sortMark(n).startsWith('▲') ? 'ascending' : sortMark(n).startsWith('▼') ? 'descending' : 'none'}>
            <button type="button" tabindex="-1" onclick={(e) => sortBy(n, e.shiftKey)} title={t('table.sortTitle')}>{label(k.label)}<span class="fc-dt-sort">{sortMark(n)}</span></button>
            <span class="fc-dt-grip" role="separator" aria-orientation="vertical" onpointerdown={(e) => dragWidth(e, n)}></span>
          </span>
        {/each}
        <span></span>
        <span class="fc-dt-cell fc-dt-num"></span>
        {#each columns as n}
          {@const k = FIELD[n]}
          <span class="fc-dt-cell fc-dt-filtercell">
            {#if k.type === 'select' || k.type === 'buttons' || k.type === 'toggle'}
              <select class="fc-dt-filter" bind:value={filterTexts[n]} onchange={() => filterChanged(n)} onkeydown={filterKeydown}>
                <option value="">{t('table.filterAll')}</option>
                {#if k.type === 'toggle'}<option value="y">{t('value.yes')}</option><option value="n">{t('value.no')}</option>
                {:else}{#each k.options ?? [] as v}<option value={v}>{label(v)}</option>{/each}<option value={EMPTY_OPTION}>{t('table.filterEmpty')}</option>{/if}
              </select>
            {:else}
              <input class="fc-dt-filter" bind:value={filterTexts[n]} oninput={() => filterChanged(n)} onkeydown={filterKeydown}
                placeholder={k.type === 'number' ? '10..50' : k.type === 'date' ? '2026-11' : t('table.filterPlaceholder')} spellcheck="false" autocomplete="off"
                title={k.type === 'number' || k.type === 'date' ? t('table.filterRangeTitle') : t('table.filterTextTitle')} />
            {/if}
          </span>
        {/each}
        <span></span>
      </div>

      <div class="fc-dt-space" style="height:{matched * ROW}px">
        {#each visibleRows as { i, r } (i)}
          <div class="fc-dt-row" role="row" aria-rowindex={i + 1} style="top:{i * ROW}px"
            class:fc-dt-cursor={i === cursor} class:fc-dt-selected={r && picked.has(keyT(r))} class:fc-dt-opened={r && selected && keyT(r) === JSON.stringify(selected)}
            onclick={() => { cursor = i; area.focus(); }} onkeydown={() => {}} ondblclick={() => open(i)}>
            <span class="fc-dt-cell fc-dt-num">{i + 1}</span>
            {#if r}
              {#each columns as n}
                {@const k = FIELD[n]}
                <!-- render: the table library's own cell HTML (the host page's code, never data from the backend) -->
                <span class="fc-dt-cell {k.cls ?? ''}" class:fc-right={right(k)} class:fc-dt-id={idColumns.includes(n)} class:fc-dt-html={k.render} role="gridcell"
                  title={k.render ? (r._text?.[n] ?? '') : shown(k, r[n])}>{#if k.render}{@html k.render(r._src)}{:else}{shown(k, r[n])}{/if}</span>
              {/each}
            {:else}
              <span class="fc-dt-cell fc-dt-loading" style="grid-column: 2 / -1">…</span>
            {/if}
          </div>
        {/each}
      </div>
    </div>
    {#if !matched && !error}<p class="fc-dt-empty">{version ? t('select.noMatches') : t('common.loading')}</p>{/if}
    {#if error}<p class="fc-dt-empty fc-error">{error}</p>{/if}
  </div>

  <div class="fc-dt-statusbar">
    <span>{#if matched}{cursor + 1} / {matched}{#if matched !== total}&nbsp;{t('table.ofTotal', { n: total })}{/if}{:else}{t('table.rows', { n: 0 })}{/if}{#if picked.size} · {t('table.picked', { n: picked.size })}{/if}</span>
    <span class="fc-dt-muted">{stats.mode === 'server' ? t('table.statsServer', { rows: stats.rowsFetched, pages: stats.pages }) : t('table.statsLocal', { rows: total })} · {stats.ms} ms</span>
    <span class="fc-dt-spacer"></span>
    {#if notice}<span>{notice}</span>{/if}
    <span class="fc-dt-muted"><kbd>Enter</kbd> {t('table.keyOpen')} · <kbd>␣</kbd> {t('table.keySelect')} · <kbd>⌘C</kbd> {t('table.keyCopy')} · <kbd>/</kbd> {t('table.keySearch')} · <kbd>Alt</kbd><kbd>F</kbd> {t('table.keyFilter')}</span>
  </div>
</div>
