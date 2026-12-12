<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  // Table cell: parsed like the fields (number, quantity, select), but Esc reverts only this cell.
  import Select from './Select.svelte';
  import { parseQuantity, formatQuantity, parseNumber, formatNumber } from './values.js';

  let { column, value = $bindable(), changed = false, error = null, id, next } = $props();
  const k = column;
  const converter = { quantity: [(s) => parseQuantity(s, k.unit), (v) => formatQuantity(v, k.unit)], number: [parseNumber, formatNumber] }[k.type];

  let text = $state('');
  let editing = $state(false);
  let parseError = $state(null);
  let atEntry; // value when the cell was entered (Esc)

  $effect(() => {
    if (!editing) text = converter ? converter[1](value) : (value ?? '');
  });

  function input() {
    editing = true;
    if (!converter) { value = text; return; }
    const r = converter[0](text);
    if (!r.error) value = r.value;
  }
  function leave() {
    if (converter) {
      const r = converter[0](text);
      parseError = r.error ?? null;
      if (!r.error) { value = r.value; editing = false; }
    } else { if (typeof value === 'string') value = value.trim(); editing = false; }
  }
  function keydown(e) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      value = atEntry;
      editing = false;
      parseError = null;
      e.currentTarget.select?.();
    }
  }
  const shownError = $derived(parseError ?? error);
</script>

{#if k.type === 'select'}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="fc-cell-frame" class:fc-is-changed={changed} onfocusin={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) atEntry = value; }} onkeydown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); value = atEntry; } }} title={shownError ?? ''}>
    <Select bind:value options={k.options} free={k.free} width={k.width} {id} {next} invalid={!!shownError} />
  </div>
{:else}
  <input
    {id}
    class="fc-input fc-cell"
    class:fc-input-number={!!converter}
    class:fc-input-error={!!shownError}
    class:fc-cell-changed={changed}
    style="--l:{k.width ?? 10}"
    data-fc-field
    autocomplete="off"
    spellcheck="false"
    title={shownError ?? ''}
    aria-invalid={!!shownError}
    bind:value={text}
    oninput={input}
    onfocus={(e) => { atEntry = value; e.currentTarget.select(); }}
    onblur={leave}
    onkeydown={keydown}
  />
{/if}
