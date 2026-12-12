<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  // Reference to a row of another table: the value is the key (e.g. { org, id }), searched from the backend while typing,
  // results shown as columns. Keys as in the select list: type → ↓/↑ → Enter picks and moves on; ↓ when empty lists everything;
  // Esc cancels the search; clearing the text + Enter removes the reference.
  import { search, fetchRow } from './api.js';
  import { t, label } from './i18n.js';

  let { value = $bindable(), spec, id, next, invalid = false } = $props();
  const m = spec;

  let text = $state('');
  let open = $state(false);
  let highlight = $state(0);
  let typed = $state(false);
  let loading = $state(false);
  let result = $state({ rows: [], matched: 0 });
  let chosen = $state(null); // display data of the chosen row
  let input;
  let timer;
  let searchNo = 0;

  const display = (r) => (r ? m.display.replace(/\{(\w+)\}/g, (_, k) => r[k] ?? '') : '');
  const sameKey = (a, b) => !!a && !!b && m.key.every((k) => a[k] === b[k]);
  const keyOfRow = (r) => Object.fromEntries(m.key.map((k) => [k, r[k]]));
  const rowId = (r) => m.key.map((k) => r[k]).join('/');

  // details of the chosen row from the backend (also on revert and for a new record)
  $effect(() => {
    const a = value;
    if (!a) { chosen = null; if (!typed) text = ''; return; }
    if (chosen && sameKey(a, chosen)) { if (!typed) text = display(chosen); return; }
    fetchRow(m.table, a).then((r) => {
      if (!sameKey(value, a)) return;
      chosen = r ?? { ...a };
      if (!typed) text = r ? display(r) : t('reference.missing', { key: Object.values(a).join('/') });
    });
  });

  function find(q, now = false) {
    clearTimeout(timer);
    const no = ++searchNo;
    loading = true;
    timer = setTimeout(async () => {
      const r = await search(m.table, q, { limit: 50 });
      if (no !== searchNo) return; // stale answer
      result = r;
      loading = false;
      highlight = Math.max(0, r.rows.findIndex((x) => sameKey(value, x)));
      if (q) highlight = 0;
    }, now ? 0 : 150);
  }

  function pick(r) {
    value = keyOfRow(r);
    chosen = r;
    text = display(r);
    typed = false;
    open = false;
  }

  function confirm() {
    if (typed && !text.trim()) { value = null; chosen = null; }
    else if (open && result.rows.length && typed && !loading) pick(result.rows[Math.min(highlight, result.rows.length - 1)]);
    else if (open && result.rows.length && !typed) pick(result.rows[highlight]);
    else text = display(chosen);
    typed = false;
    open = false;
  }

  function openList() {
    open = true;
    find(typed ? text.trim() : '', true);
  }

  function keydown(e) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) openList();
      else highlight = Math.min(highlight + 1, result.rows.length - 1);
    } else if (e.key === 'ArrowUp' && open) { e.preventDefault(); highlight = Math.max(highlight - 1, 0); }
    else if (e.key === 'PageDown' && open) { e.preventDefault(); highlight = Math.min(highlight + 8, result.rows.length - 1); }
    else if (e.key === 'PageUp' && open) { e.preventDefault(); highlight = Math.max(highlight - 8, 0); }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      if (loading && typed) {
        // wait for the running search, then pick the best match
        const no = searchNo;
        const wait = () => (loading && no === searchNo ? setTimeout(wait, 30) : (confirm(), next?.(e.shiftKey ? -1 : 1)));
        wait();
        return;
      }
      confirm();
      next?.(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Tab') {
      if (open || typed) confirm();
    } else if (e.key === 'Escape' && (open || typed)) {
      e.stopPropagation();
      open = false;
      typed = false;
      text = display(chosen);
      input.select();
    }
  }

  function oninput() {
    typed = true;
    open = true;
    find(text.trim());
  }

  function parts(v, words) {
    const s = String(v ?? '');
    const q = words.find((w) => w && s.toLowerCase().includes(w));
    if (!q) return [{ t: s }];
    const i = s.toLowerCase().indexOf(q);
    return [{ t: s.slice(0, i) }, { t: s.slice(i, i + q.length), m: true }, { t: s.slice(i + q.length) }];
  }
  const words = $derived(typed ? text.toLowerCase().split(/\s+/).filter((w) => w.length > 1) : []);

  $effect(() => {
    if (!open) return;
    document.getElementById(`${id}-r-${highlight}`)?.scrollIntoView({ block: 'nearest' });
  });
</script>

<div class="fc-select fc-ref" style="--l:{m.width ?? 30}">
  <input
    bind:this={input}
    {id}
    class="fc-input"
    class:fc-input-error={invalid}
    data-fc-field
    role="combobox"
    aria-expanded={open}
    aria-controls="{id}-list"
    aria-activedescendant={open ? `${id}-r-${highlight}` : undefined}
    aria-invalid={invalid}
    autocomplete="off"
    spellcheck="false"
    placeholder={t('reference.placeholder')}
    bind:value={text}
    {oninput}
    onkeydown={keydown}
    onfocus={() => input.select()}
    onblur={() => { if (open || typed) confirm(); }}
  />
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <span class="fc-select-arrow" aria-hidden="true" onmousedown={(e) => {
    e.preventDefault();
    if (document.activeElement !== input) input.focus();
    if (open) { open = false; typed = false; text = display(chosen); } else openList();
  }}>{loading && open ? '…' : '▾'}</span>
  {#if chosen && !open && m.detail}
    <span class="fc-preview fc-ref-info">{m.detail.replace(/\{(\w+)\}/g, (_, k) => chosen[k] ?? '')}</span>
  {/if}
  {#if open}
    <div class="fc-list fc-table-list" id="{id}-list" role="listbox">
      <table>
        <thead>
          <tr>{#each m.columns as s}<th class:fc-right={s.right}>{label(s.label)}</th>{/each}</tr>
        </thead>
        <tbody>
          {#each result.rows as r, i (rowId(r))}
            <tr
              id="{id}-r-{i}"
              role="option"
              aria-selected={i === highlight}
              class:fc-highlight={i === highlight}
              class:fc-current={sameKey(value, r)}
              onmousedown={(e) => { e.preventDefault(); pick(r); next?.(1); }}
              onmousemove={() => (highlight = i)}
            >
              {#each m.columns as s}
                <td class:fc-right={s.right} style={s.width ? `max-width:${s.width}ch` : ''}>
                  {#each parts(r[s.name], words) as o}{#if o.m}<mark>{o.t}</mark>{:else}{o.t}{/if}{/each}
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
      <div class="fc-list-status">
        {#if loading}{t('common.loading')}{:else if !result.matched}{t('select.noMatches')}{:else if result.matched > result.rows.length}{t('reference.narrow', { shown: result.rows.length, matched: result.matched })}{:else}{t('reference.matches', { n: result.matched })}{/if}
      </div>
    </div>
  {/if}
</div>
