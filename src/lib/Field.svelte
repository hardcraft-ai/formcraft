<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  import Select from './Select.svelte';
  import Buttons from './Buttons.svelte';
  import Reference from './Reference.svelte';
  import Rows from './Rows.svelte';
  import Image from './Image.svelte';
  import File from './File.svelte';
  import { parseQuantity, formatQuantity, parseNumber, formatNumber, parseDate, formatDate, displayValue } from './values.js';
  import { t, label } from './i18n.js';

  let { field, prefix = 'fc-', value = $bindable(), original, conflict = null, update = null, pending = null, present = [], onresolve, changed = false, error = null, lists, next, leave: leaveField, onparse, onleave, onrevert } = $props();

  const id = `${prefix}${field.name}`;
  const k = field;

  // types edited as text: visible text ↔ stored value
  const converter = {
    quantity: [(s) => parseQuantity(s, k.unit), (v) => formatQuantity(v, k.unit)],
    number: [parseNumber, formatNumber],
    date: [parseDate, formatDate],
  }[k.type];

  let text = $state('');
  let editing = $state(false);
  $effect(() => {
    if (!editing) text = converter ? converter[1](value) : (value ?? '');
  });

  // while typing, show how the text is understood
  const preview = $derived.by(() => {
    if (!converter || !editing || !text.trim()) return null;
    const r = converter[0](text);
    if (r.error) return null;
    const m = converter[1](r.value);
    return m !== text.trim() ? m : null;
  });

  function input() {
    editing = true;
    if (!converter) { value = k.type === 'text' || k.type === 'link' ? text.replace(/^\s+/, '') : text; return; }
    const r = converter[0](text);
    if (!r.error) value = r.value;
  }

  function leave() {
    if (converter) {
      const r = converter[0](text);
      onparse?.(r.error ?? null);
      if (!r.error) { value = r.value; editing = false; text = converter[1](value); }
    } else {
      if (typeof value === 'string') value = value.trim() || '';
      editing = false;
    }
    onleave?.();
  }

  const options = $derived(k.options ?? lists?.[k.list] ?? []);
  const length = $derived(k.type === 'textarea' && k.maxLength ? (value ?? '').length : null);
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="fc-field fc-type-{k.type}"
  class:fc-newline={k.newLine}
  class:fc-is-error={!!error}
  class:fc-is-changed={changed}
  data-fc-name={k.name}
  style="--l:{k.width ?? 12}"
  role="group"
  class:fc-is-conflict={!!conflict}
  class:fc-presence={present.length > 0}
  style:--presence-color={present[0]?.color}
  onkeydown={(e) => {
    if (e.key === 'Escape') { editing = false; onparse?.(null); onrevert?.(); }
    else if (conflict && e.altKey && (e.code === 'KeyO' || e.code === 'KeyP')) {
      e.preventDefault();
      e.stopPropagation();
      editing = false;
      onresolve?.(e.code === 'KeyO' ? 'theirs' : 'mine');
    }
  }}
>
  {#if present.length}
    <span class="fc-presence-mark">{present.map((u) => u.name).join(', ')}</span>
  {/if}
  {#if update}
    {#key update.time}<span class="fc-flash" style:--v={update.who.color} aria-hidden="true"></span>{/key}
    <span class="fc-update-mark" style:--v={update.who.color}>{t('field.updatedBy', { name: update.who.name })}</span>
  {/if}
  <label class="fc-label" for={id}>
    <span class="fc-label-text">{label(k.label)}</span>{#if k.required}<span class="fc-required" title={t('field.required')}>*</span>{/if}
    {#if changed}<span class="fc-change-mark" title={t('field.changed')}>●</span>{/if}
  </label>
  {#if k.help}<div class="fc-help" id="{id}-help">{label(k.help)}</div>{/if}
  {#if conflict}
    <div class="fc-conflict" role="alert" style:--v={conflict.who.color}>
      <span>{t('field.conflictSaved', { name: conflict.who.name })} <q>{displayValue(k, conflict.value)}</q></span>
      <button type="button" tabindex="-1" onclick={() => { editing = false; onresolve?.('theirs'); }}>{t('field.takeTheirs')} <kbd>Alt</kbd><kbd>O</kbd></button>
      <button type="button" tabindex="-1" onclick={() => onresolve?.('mine')}>{t('field.keepMine')} <kbd>Alt</kbd><kbd>P</kbd></button>
    </div>
  {:else if error}<div class="fc-error" id="{id}-error" role="alert">{error}</div>{/if}
  {#if pending}
    <div class="fc-pending">{t('field.pendingChange', { name: pending.who.name })} <q>{displayValue(k, pending.value)}</q>{t('field.pendingWhenLeave')}</div>
  {/if}

  <div class="fc-input-row">
    {#if k.type === 'reference'}
      <Reference bind:value spec={{ ...k.reference, width: k.width }} {id} {next} invalid={!!error} />
    {:else if k.type === 'image'}
      <Image bind:value field={k} {id} invalid={!!error} />
    {:else if k.type === 'file'}
      <File bind:value field={k} {id} invalid={!!error} />
    {:else if k.type === 'rows'}
      <Rows field={k} bind:value {original} showErrors={!!error} {id} {next} leave={leaveField} />
    {:else if k.type === 'select'}
      <Select bind:value {options} free={k.free} width={k.width} {id} {next} invalid={!!error} />
    {:else if k.type === 'buttons'}
      <Buttons bind:value {options} required={k.required} {id} invalid={!!error} />
    {:else if k.type === 'toggle'}
      <label class="fc-toggle">
        <input
          {id}
          type="checkbox"
          data-fc-field
          checked={!!value}
          onchange={(e) => (value = e.currentTarget.checked)}
          onkeydown={(e) => {
            // y/n in English, k/e (kyllä/ei) in Finnish; both work in either language
            const c = e.key.toLowerCase();
            if (c === 'y' || c === 'k') { e.preventDefault(); value = true; }
            else if (c === 'n' || c === 'e') { e.preventDefault(); value = false; }
          }}
        />
        <span class="fc-toggle-track" aria-hidden="true"><span class="fc-toggle-knob"></span></span>
        <span class="fc-toggle-text">{value ? t('value.yes') : t('value.no')}</span>
      </label>
    {:else if k.type === 'textarea'}
      <textarea
        {id}
        class="fc-input"
        class:fc-input-error={!!error}
        data-fc-field
        rows={k.lines ?? 3}
        aria-describedby={k.help ? `${id}-help` : undefined}
        aria-invalid={!!error}
        bind:value={text}
        oninput={input}
        onblur={leave}
      ></textarea>
    {:else}
      <input
        {id}
        class="fc-input"
        class:fc-input-error={!!error}
        class:fc-input-number={k.type === 'quantity' || k.type === 'number'}
        data-fc-field
        type="text"
        inputmode={k.type === 'number' ? 'decimal' : k.type === 'link' ? 'url' : undefined}
        autocomplete="off"
        spellcheck={k.type === 'text' && !k.pattern}
        aria-describedby={k.help ? `${id}-help` : undefined}
        aria-invalid={!!error}
        bind:value={text}
        oninput={input}
        onblur={leave}
      />
      {#if k.unit && k.type === 'number'}<span class="fc-unit">{label(k.unit)}</span>{/if}
      {#if k.type === 'link' && value && !error}
        <a class="fc-open" href={value} target="_blank" rel="noopener" tabindex="-1" title={t('field.openNewTab')}>↗</a>
      {/if}
    {/if}
    {#if preview}<span class="fc-preview">= {preview}</span>{/if}
    {#if length != null}<span class="fc-counter" class:fc-over={length > k.maxLength}>{length}/{k.maxLength}</span>{/if}
  </div>
</div>
