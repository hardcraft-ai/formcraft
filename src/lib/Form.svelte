<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  // A form drawn from a schema. Keyboard:
  //   Enter / Shift+Enter  next / previous field (in a textarea Enter is a line break, Tab moves)
  //   Esc                  restores the field's original value
  //   Ctrl/Cmd+Enter, Ctrl/Cmd+S  save (with errors, focus goes to the first invalid field)
  import { tick } from 'svelte';
  import Field from './Field.svelte';
  import { validate, visible, clean } from './values.js';
  import { t, label } from './i18n.js';

  let { schema, values = $bindable(), originals, conflicts = {}, updated = {}, pending = {}, presence = {}, onresolve, onsave, oncancel,
    embedded = false, prefix = 'fc-', extraCheck = null } = $props();
  // embedded: no title and no save bar (e.g. the schema editor's definition form, which applies at once)
  // prefix: field ids, when the page has more than one form
  // extraCheck(field, value): a form-specific extra rule (e.g. a unique name)

  let form;
  let saveButton;
  let touched = $state({});
  let parseErrors = $state({});
  let tried = $state(false);

  const all = $derived(schema.sections.flatMap((o) => o.fields));
  const shown = $derived(all.filter((k) => visible(k, values)));

  const FIELD = $derived(Object.fromEntries(all.map((k) => [k.name, k])));
  const empty = (v) => v == null || v === '' || (Array.isArray(v) && v.length === 0);
  const changed = (n) => {
    const a = clean(FIELD[n], values[n]), b = clean(FIELD[n], originals[n]);
    return empty(a) && empty(b) ? false : JSON.stringify(a) !== JSON.stringify(b);
  };

  const errors = $derived(
    Object.fromEntries(shown.map((k) => [k.name, (conflicts[k.name] ? t('form.conflictChoose') : null) ?? parseErrors[k.name] ?? validate(k, values[k.name]) ?? extraCheck?.(k, values[k.name]) ?? null]).filter(([, v]) => v))
  );
  const changes = $derived(shown.filter((k) => changed(k.name)).length);
  const shownError = (n) => (tried || touched[n] ? errors[n] : null);

  function focusable() {
    return [...form.querySelectorAll('[data-fc-field]')].filter((e) => e.offsetParent !== null && !e.disabled);
  }

  function focusEl(el) {
    el.focus();
    if (el.tagName === 'INPUT' && el.type === 'text') el.select();
  }

  export function move(el, dir) {
    const fields = focusable();
    const i = fields.indexOf(el);
    const next = fields[i + dir];
    if (next) focusEl(next);
    else if (dir > 0) saveButton?.focus();
  }

  // out of a field: from the field's last (or first) focusable to the next / previous one
  function leaveField(name, dir) {
    const fields = focusable();
    const inside = fields.filter((e) => e.closest('[data-fc-name]')?.dataset.fcName === name);
    const i = inside.length ? fields.indexOf(dir > 0 ? inside.at(-1) : inside[0]) : -1;
    const next = fields[i + dir];
    if (next) focusEl(next);
    else if (dir > 0) saveButton?.focus();
  }

  async function focusField(name) {
    await tick(); // error marks are drawn first: in a table the focus goes straight to the invalid cell
    const w = form.querySelector(`[data-fc-name="${name}"]`);
    const el = w?.querySelector('[data-fc-field][aria-invalid="true"]') ?? w?.querySelector('[data-fc-field]');
    if (el) focusEl(el);
  }

  function save() {
    // confirm the field being edited (blur parses the text)
    const active = document.activeElement;
    active?.blur?.();
    tried = true;
    const firstError = shown.find((k) => errors[k.name]);
    if (firstError) {
      focusField(firstError.name);
      return;
    }
    const record = Object.fromEntries(
      shown.map((k) => [k.name, clean(k, values[k.name])]).filter(([, v]) => !empty(v))
    );
    onsave?.(record, changes);
    tried = false;
    touched = {};
    if (active && form.contains(active)) active.focus();
  }

  function keydown(e) {
    const el = e.target;
    if (!embedded && (e.ctrlKey || e.metaKey) && (e.key === 'Enter' || e.key === 's')) {
      e.preventDefault();
      save();
      return;
    }
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (el.matches('input[data-fc-field], [role=radiogroup][data-fc-field]')) {
        e.preventDefault();
        move(el, e.shiftKey ? -1 : 1);
      }
    }
  }

  function focusout(e) {
    // a field is "touched" when focus leaves it: only then is its error shown (not while typing)
    const w = e.target.closest?.('[data-fc-name]');
    if (w && !w.contains(e.relatedTarget)) touched[w.dataset.fcName] = true;
  }

  const errorList = $derived(tried ? shown.filter((k) => errors[k.name]) : []);
  const errorCount = $derived(Object.keys(errors).length);
</script>

<form
  bind:this={form}
  class="fc-form"
  class:fc-embedded={embedded}
  novalidate
  onkeydown={keydown}
  onfocusout={focusout}
  onsubmit={(e) => { e.preventDefault(); save(); }}
>
  {#if !embedded}
    <header class="fc-title">
      <h1>{label(schema.title)}</h1>
      {#if schema.description}<p class="fc-description">{label(schema.description)}</p>{/if}
    </header>
  {/if}

  {#if errorList.length}
    <div class="fc-error-summary" role="alert">
      <h2>{t('form.fixBeforeSave', { n: errorList.length })}</h2>
      <ul>
        {#each errorList as k}
          <li><a href="#fc-{k.name}" onclick={(e) => { e.preventDefault(); focusField(k.name); }}>{label(k.label)}: {errors[k.name]}</a></li>
        {/each}
      </ul>
    </div>
  {/if}

  {#each schema.sections as section}
    {@const fields = section.fields.filter((k) => visible(k, values))}
    {#if fields.length}
      <fieldset class="fc-section">
        <legend class="fc-section-title">{label(section.title)}</legend>
        <div class="fc-row">
          {#each fields as k (k.name + ':' + k.type)}
            {#if k.newLine}<div class="fc-break"></div>{/if}
            <Field
              field={k}
              {prefix}
              bind:value={values[k.name]}
              lists={schema.lists}
              original={originals[k.name]}
              conflict={conflicts[k.name]}
              update={updated[k.name]}
              pending={pending[k.name]}
              present={presence[k.name] ?? []}
              onresolve={(which) => onresolve?.(k.name, which)}
              leave={(s) => leaveField(k.name, s)}
              changed={changed(k.name)}
              error={shownError(k.name)}
              next={(s) => move(document.activeElement, s)}
              onparse={(v) => (parseErrors[k.name] = v)}
              onrevert={() => { values[k.name] = originals[k.name]; parseErrors[k.name] = null; }}
            />
          {/each}
        </div>
      </fieldset>
    {/if}
  {/each}

  {#if !embedded}
  <footer class="fc-actions">
    <button bind:this={saveButton} type="submit" class="fc-button fc-primary">
      {t('form.save')} <kbd>Ctrl</kbd><kbd>Enter</kbd>
    </button>
    <button type="button" class="fc-button" disabled={!changes} onclick={() => { oncancel?.(); tried = false; touched = {}; parseErrors = {}; }}>
      {t('form.cancelChanges')}
    </button>
    <span class="fc-status">
      {#if changes}{t('form.changedFields', { n: changes })}{:else}{t('form.noChanges')}{/if}
      {#if errorCount && (tried || Object.keys(touched).length)}
        · <span class="fc-status-error">{t('form.errors', { n: errorCount })}</span>
      {/if}
    </span>
  </footer>
  {/if}
</form>
