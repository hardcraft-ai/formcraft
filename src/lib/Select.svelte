<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  // Select list for the keyboard: type the start → the best match is highlighted → Enter picks it and moves to the next field.
  // ↓/↑ move in the list (↓ when closed opens the whole list), Esc closes (a second Esc restores the original), Tab picks the highlighted one.
  import { t } from './i18n.js';
  let { value = $bindable(), options, free = false, width = 20, id, next, onrevert, invalid = false } = $props();

  let text = $state(value ?? '');
  let open = $state(false);
  let highlight = $state(0);
  let typed = $state(false);
  let input;

  $effect(() => {
    // an outside change (revert, new record) shows in the text when the field is not being edited
    if (!typed) text = value ?? '';
  });

  const score = (v, q) => {
    const a = v.toLowerCase();
    if (a.startsWith(q)) return 0;
    if (a.split(/[\s\-/&]+/).some((s) => s.startsWith(q))) return 1;
    // initials: "ns" → Northfield Semi (before a match in the middle of a word)
    const initials = a.split(/[\s\-]+/).map((s) => s[0]).join('');
    if (q.length > 1 && initials.startsWith(q)) return 2;
    if (a.includes(q)) return 3;
    return -1;
  };

  let matches = $derived.by(() => {
    const q = typed ? text.trim().toLowerCase() : '';
    if (!q) return options.map((v) => ({ v, p: 0 }));
    return options
      .map((v) => ({ v, p: score(v, q) }))
      .filter((o) => o.p >= 0)
      .sort((a, b) => a.p - b.p);
  });

  function marked(v) {
    const q = typed ? text.trim() : '';
    if (!q) return [{ t: v }];
    const i = v.toLowerCase().indexOf(q.toLowerCase());
    if (i < 0) return [{ t: v }];
    return [{ t: v.slice(0, i) }, { t: v.slice(i, i + q.length), m: true }, { t: v.slice(i + q.length) }];
  }

  function pick(v) {
    value = v;
    text = v;
    typed = false;
    open = false;
  }

  function confirm() {
    // text to value: empty → empty, exact match → that, otherwise the highlighted one or free text
    const s = text.trim();
    if (!s) { value = ''; text = ''; }
    else if (open && matches.length) pick(matches[Math.min(highlight, matches.length - 1)].v);
    else {
      const exact = options.find((v) => v.toLowerCase() === s.toLowerCase());
      if (exact) pick(exact);
      else if (matches.length && typed) pick(matches[0].v);
      else if (free) { value = s; text = s; }
      else text = value ?? '';
    }
    typed = false;
    open = false;
  }

  function keydown(e) {
    if (e.altKey) return; // Alt combinations belong to the surroundings (e.g. moving a table row)
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        open = true;
        const i = matches.findIndex((o) => o.v === value);
        highlight = Math.max(0, i);
      } else highlight = Math.min(highlight + 1, matches.length - 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (open) highlight = Math.max(highlight - 1, 0);
    } else if (e.key === 'PageDown' && open) { e.preventDefault(); highlight = Math.min(highlight + 8, matches.length - 1); }
    else if (e.key === 'PageUp' && open) { e.preventDefault(); highlight = Math.max(highlight - 8, 0); }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      confirm();
      next?.(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Tab') {
      if (open || typed) confirm();
    } else if (e.key === 'Escape') {
      if (open || typed) {
        e.stopPropagation();
        open = false;
        typed = false;
        text = value ?? '';
        input.select();
      } // otherwise the form restores the original value
    }
  }

  function toggle() {
    if (open) { open = false; typed = false; text = value ?? ''; return; }
    typed = false;
    open = true;
    highlight = Math.max(0, options.indexOf(value));
  }

  function oninput() {
    typed = true;
    open = true;
    highlight = 0;
  }

  $effect(() => {
    // keep the highlighted row in view
    if (!open) return;
    document.getElementById(`${id}-v-${highlight}`)?.scrollIntoView({ block: 'nearest' });
  });
</script>

<div class="fc-select" style="--l:{width}">
  <input
    bind:this={input}
    {id}
    class="fc-input"
    class:fc-input-error={invalid}
    data-fc-field
    role="combobox"
    aria-expanded={open}
    aria-controls="{id}-list"
    aria-activedescendant={open ? `${id}-v-${highlight}` : undefined}
    aria-autocomplete="list"
    aria-invalid={invalid}
    autocomplete="off"
    spellcheck="false"
    bind:value={text}
    {oninput}
    onkeydown={keydown}
    onfocus={() => input.select()}
    onmousedown={() => { if (document.activeElement === input) toggle(); else setTimeout(() => { if (!open) toggle(); }); }}
    onblur={() => { if (open || typed) confirm(); }}
  />
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <span
    class="fc-select-arrow"
    aria-hidden="true"
    onmousedown={(e) => {
      e.preventDefault();
      if (document.activeElement !== input) input.focus();
      toggle();
    }}>▾</span>
  {#if open}
    <ul class="fc-list" id="{id}-list" role="listbox">
      {#each matches as o, i (o.v)}
        <li
          id="{id}-v-{i}"
          role="option"
          aria-selected={i === highlight}
          class:fc-highlight={i === highlight}
          class:fc-current={o.v === value}
          onmousedown={(e) => { e.preventDefault(); pick(o.v); next?.(1); }}
          onmousemove={() => (highlight = i)}
        >
          {#each marked(o.v) as part}{#if part.m}<mark>{part.t}</mark>{:else}{part.t}{/if}{/each}
        </li>
      {:else}
        <li class="fc-empty">{free ? t('select.newValue', { value: text.trim() }) : t('select.noMatches')}</li>
      {/each}
    </ul>
  {/if}
</div>
