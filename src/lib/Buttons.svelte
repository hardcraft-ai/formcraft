<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  // A small set of options as one button row: ←/→ moves, digit 1–9 picks directly, a first letter jumps
  // (pressing it again cycles options with the same first letter), Del/Backspace clears, Enter goes to the next field.
  import { label } from './i18n.js';
  let { value = $bindable(), options, required = false, id, invalid = false } = $props();

  let group;
  const i = $derived(options.indexOf(value));

  function keydown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const n = options.length;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); value = options[i < 0 ? 0 : (i + 1) % n]; }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); value = options[i < 0 ? n - 1 : (i - 1 + n) % n]; }
    else if (e.key === 'Home') { e.preventDefault(); value = options[0]; }
    else if (e.key === 'End') { e.preventDefault(); value = options[n - 1]; }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && !required) { e.preventDefault(); value = ''; }
    else if (/^[1-9]$/.test(e.key) && !options.some((v) => v.toLowerCase().startsWith(e.key)) && +e.key <= n) {
      e.preventDefault(); value = options[+e.key - 1];
    } else if (e.key.length === 1 && e.key !== ' ') {
      const c = e.key.toLowerCase();
      const candidates = options.map((v, j) => j).filter((j) => options[j].toLowerCase().startsWith(c));
      if (candidates.length) {
        e.preventDefault();
        value = options[candidates.find((j) => j > i) ?? candidates[0]];
      }
    }
  }
</script>

<div
  bind:this={group}
  {id}
  class="fc-buttons"
  class:fc-input-error={invalid}
  role="radiogroup"
  aria-invalid={invalid}
  tabindex="0"
  data-fc-field
  onkeydown={keydown}
>
  {#each options as v, j}
    <button
      type="button"
      tabindex="-1"
      role="radio"
      aria-checked={v === value}
      class="fc-btn"
      class:fc-selected={v === value}
      onmousedown={(e) => e.preventDefault()}
      onclick={() => { value = v === value && !required ? '' : v; group.focus(); }}
    >{#if j < 9}<span class="fc-shortcut">{j + 1}</span>{/if}{label(v)}</button>
  {/each}
</div>
