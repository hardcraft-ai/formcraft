<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  // Repeating rows as a table. Keys:
  //   Enter / Shift+Enter   next / previous cell (row by row); Enter in the last cell adds a row,
  //                         on an empty last row Enter removes it and moves on to the next field
  //   ↑ / ↓                 same column on the previous / next row
  //   Alt+Enter             new row below this one       Alt+⌫ / Alt+Del  remove the row
  //   Alt+↑ / Alt+↓         move the row                 Esc              revert the cell
  import { tick } from 'svelte';
  import Cell from './Cell.svelte';
  import { validate, rowEmpty } from './values.js';
  import { t, label } from './i18n.js';

  let { field, value = $bindable(), original = [], showErrors = false, id, next, leave } = $props();
  const columns = field.columns;

  // always at least one (empty) row to type into
  $effect(() => {
    if (!Array.isArray(value) || value.length === 0) value = [{}];
  });

  let table;

  // Splitting a row over several lines: a column's "newLine" forces a break, and a wide row is split automatically
  // by the space available (estimate: column chars × measured char width + borders and gaps).
  let width = $state(0);
  let measure = $state();
  const char = $derived(measure && width ? measure.getBoundingClientRect().width / 10 : 8);
  const headLength = (s) => (label(s.label)?.length ?? 0) + (s.required ? 1 : 0) + (s.unit ? label(s.unit).length + 1 : 0);
  const columnWidth = (s) => Math.max((s.width ?? 10) * char + (s.type === 'select' ? 40 : 22), headLength(s) * 7 + 4) + 6;
  function split(space) {
    const lines = [[]];
    let sum = 0;
    columns.forEach((s, c) => {
      const w = columnWidth(s);
      if (lines.at(-1).length && (s.newLine || sum + w > space)) { lines.push([]); sum = 0; }
      lines.at(-1).push(c);
      sum += w;
    });
    return lines;
  }
  // multi-line: every cell with its label is its own block; sub-rows share no columns, so a greedy split is enough
  const lines = $derived(split(width ? width - 70 : Infinity));
  const cell = (r, c) => table?.querySelector(`[data-row="${r}"] [data-col="${c}"] [data-fc-field]`);
  async function focusCell(r, c) {
    await tick();
    const el = cell(r, c);
    if (el) { el.focus(); el.select?.(); }
  }

  function add(after) {
    value.splice(after + 1, 0, {});
    focusCell(after + 1, 0);
  }
  function remove(r, c) {
    if (value.length === 1) { value[0] = {}; focusCell(0, 0); return; }
    value.splice(r, 1);
    focusCell(Math.min(r, value.length - 1), c);
  }
  function move(r, c, d) {
    const to = r + d;
    if (to < 0 || to >= value.length) return;
    const [row] = value.splice(r, 1);
    value.splice(to, 0, row);
    focusCell(to, c);
  }

  function keydown(e) {
    const tr = e.target.closest('[data-row]');
    const td = e.target.closest('[data-col]');
    if (!tr || !td) return;
    const r = +tr.dataset.row, c = +td.dataset.col, lastR = value.length - 1, lastC = columns.length - 1;
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add(r); }
      else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); e.stopPropagation(); remove(r, c); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(r, c, -1); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); move(r, c, 1); }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.defaultPrevented) return;
    if (e.key === 'Enter' && !e.shiftKey && r === lastR && c === lastC) {
      e.preventDefault();
      e.stopPropagation();
      e.target.blur(); // parse the cell before the emptiness check
      if (rowEmpty(value[r], columns) && value.length > 1) { value.splice(r, 1); tick().then(() => leave?.(1)); }
      else if (rowEmpty(value[r], columns)) leave?.(1);
      else add(r);
    } else if (e.key === 'ArrowUp' && r > 0) { e.preventDefault(); focusCell(r - 1, c); }
    else if (e.key === 'ArrowDown' && r < lastR) { e.preventDefault(); focusCell(r + 1, c); }
  }

  // on an empty last row, Enter in any cell removes the row and moves on to the next field
  // (in the capture phase, before a select list handles the Enter)
  function capture(e) {
    if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    const tr = e.target.closest('[data-row]');
    if (!tr) return;
    const r = +tr.dataset.row;
    if (r !== value.length - 1 || value.length < 2 || e.target.value?.trim() || !rowEmpty(value[r], columns)) return;
    e.preventDefault();
    e.stopPropagation();
    value.splice(r, 1);
    tick().then(() => leave?.(1));
  }

  const cellError = (row, s) => (showErrors && !rowEmpty(row, columns) ? validate(s, row?.[s.name]) : null);
  const changedCell = (r, s) => {
    const a = original?.[r]?.[s.name], b = value?.[r]?.[s.name];
    return (a ?? '') !== (b ?? '');
  };
  const numeric = (s) => s.type === 'number' || s.type === 'quantity';
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="fc-rows" onkeydown={keydown} onkeydowncapture={capture} {id} bind:clientWidth={width}>
  <span class="fc-input fc-cell fc-measure" aria-hidden="true" bind:this={measure}>0000000000</span>
  {#if lines.length === 1}
  <table bind:this={table}>
    <thead>
      <tr>
        <th class="fc-rownum" aria-label={t('rows.row')}></th>
        {#each columns as s}
          <th class:fc-right={numeric(s)}>
            {label(s.label)}{#if s.required}<span class="fc-required">*</span>{/if}{#if s.unit}<span class="fc-unit"> {label(s.unit)}</span>{/if}
          </th>
        {/each}
        <th aria-label={t('rows.actions')}></th>
      </tr>
    </thead>
    <tbody>
      {#each value ?? [] as row, r}
        <tr data-row={r} class:fc-row-empty={rowEmpty(row, columns)}>
          <td class="fc-rownum">{r + 1}</td>
          {#each columns as s, c}
            <td data-col={c}>
              <Cell column={s} bind:value={value[r][s.name]} id="{id}-{r}-{s.name}" changed={changedCell(r, s)} error={cellError(row, s)} {next} />
            </td>
          {/each}
          <td>
            <button type="button" class="fc-row-remove" tabindex="-1" title={t('rows.remove')} onclick={() => remove(r, 0)}>✕</button>
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
  {:else}
  <!-- multi-line: record as a block, sub-rows stacked, label above every cell -->
  <div class="fc-rows-blocks" bind:this={table}>
    {#each value ?? [] as row, r}
      <div class="fc-row-block" data-row={r} class:fc-row-empty={rowEmpty(row, columns)}>
        <span class="fc-rownum">{r + 1}</span>
        <div class="fc-subrows">
          {#each lines as line}
            <div class="fc-subrow">
              {#each line as c}
                {@const s = columns[c]}
                <label class="fc-block-cell" data-col={c} for="{id}-{r}-{s.name}">
                  <span class="fc-block-label" class:fc-right={numeric(s)}>{label(s.label)}{#if s.required}<span class="fc-required">*</span>{/if}{#if s.unit}<span class="fc-unit"> {label(s.unit)}</span>{/if}</span>
                  <Cell column={s} bind:value={value[r][s.name]} id="{id}-{r}-{s.name}" changed={changedCell(r, s)} error={cellError(row, s)} {next} />
                </label>
              {/each}
            </div>
          {/each}
        </div>
        <button type="button" class="fc-row-remove" tabindex="-1" title={t('rows.remove')} onclick={() => remove(r, 0)}>✕</button>
      </div>
    {/each}
  </div>
  {/if}
  <div class="fc-rows-help">
    <button type="button" class="fc-row-add" tabindex="-1" onclick={() => add(value.length - 1)}>{t('rows.add')}</button>
    <span>{t('rows.helpEnter')} · <kbd>Alt</kbd><kbd>⌫</kbd> {t('rows.helpRemove')} · <kbd>Alt</kbd><kbd>↑</kbd><kbd>↓</kbd> {t('rows.helpMove')}</span>
  </div>
</div>
