<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  // Schema editor: structure (sections and fields) | definition of the selected item (FormCraft draws it from the metaschema) | preview.
  // Keys in the structure list:
  //   ↑/↓ select · Enter to the definition · Alt+↑/↓ move · Alt+Enter (or Insert) new field · Alt+Shift+Enter new section
  //   Delete remove · Ctrl/Cmd+Z undo · F6 switches column (structure → definition → preview)
  import { tick } from 'svelte';
  import Form from './Form.svelte';
  import metaschema from '../metaschema.json';
  import { t, label, lang } from './i18n.js';

  let { schema = $bindable(), values, defaults, notify, locked = null } = $props();
  // locked: columns of a schema derived from a database, whose name is the column name and does not change

  const copy = (o) => JSON.parse(JSON.stringify(o));
  let selection = $state({ o: 0, k: 0 }); // k = -1: section, o = -1: form
  let history = $state([]);
  let list;
  let definitionArea;
  let previewArea;
  let automatic = new Set(); // fields whose name is derived from the label until the user changes it

  const rows = $derived([
    { kind: 'form', o: -1, k: -1 },
    ...schema.sections.flatMap((s, o) => [{ kind: 'section', o, k: -1 }, ...s.fields.map((_, k) => ({ kind: 'field', o, k }))]),
  ]);
  const selectedIndex = $derived(rows.findIndex((r) => r.o === selection.o && r.k === selection.k));
  const selectedField = $derived(selection.o >= 0 && selection.k >= 0 ? schema.sections[selection.o]?.fields[selection.k] : null);
  const allFields = $derived(schema.sections.flatMap((o) => o.fields));

  // Translatable texts may be a plain string or {en, fi}: the editor edits the current language's variant.
  const getText = (v) => (v && typeof v === 'object' ? (v[lang] ?? label(v)) : v);
  const setText = (obj, key, v) => {
    if (obj[key] && typeof obj[key] === 'object') {
      if (v) { if (obj[key][lang] !== v) obj[key] = { ...obj[key], [lang]: v }; }
      else delete obj[key];
    } else if (v) { if (obj[key] !== v) obj[key] = v; }
    else if (obj[key] !== undefined) delete obj[key];
  };
  const TEXTS = ['label', 'help', 'patternMessage', 'unit'];

  // --- meta form: field ↔ definition values ---
  const SIMPLE = ['label', 'name', 'type', 'required', 'newLine', 'width', 'lines', 'help', 'list', 'free', 'unit',
    'min', 'max', 'integer', 'pattern', 'patternMessage', 'maxLength'];

  function toMeta(k) {
    const m = Object.fromEntries(SIMPLE.filter((a) => k[a] != null).map((a) => [a, TEXTS.includes(a) ? getText(k[a]) : copy(k[a])]));
    m.options = (k.options ?? []).map((value) => ({ value }));
    const [sf, sv] = Object.entries(k.showIf ?? {})[0] ?? [];
    if (sf) { m.showField = sf; m.showValues = sv.map((value) => ({ value })); }
    if (k.type === 'rows') m.extra = JSON.stringify(k.columns ?? [], null, 2);
    if (k.type === 'reference') m.extra = JSON.stringify(k.reference ?? {}, null, 2);
    return m;
  }

  const DEFAULT_COLUMNS = [{ name: 'value', label: 'Value', type: 'text', width: 16 }];
  const DEFAULT_REFERENCE = { table: 'part', key: ['org', 'id'], display: '{id}  {mpn}', detail: '{org} · {description}',
    columns: [{ name: 'id', label: 'ID' }, { name: 'mpn', label: 'MPN' }, { name: 'description', label: 'Description', width: 34 }] };
  const slug = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, '_$1') || 'field';
  const freeName = (base, k) => {
    let n = base, i = 2;
    while (allFields.some((x) => x !== k && x.name === n)) n = `${base}_${i++}`;
    return n;
  };

  function apply(m, k) {
    // changes go into the field's schema at once; invalid values (name, JSON) are not applied, the meta form shows the error
    for (const a of SIMPLE) {
      if (a === 'name') continue;
      const v = m[a];
      if (TEXTS.includes(a)) { setText(k, a, v); continue; }
      if (v == null || v === '' || v === false) { if (k[a] !== undefined) delete k[a]; }
      else if (JSON.stringify(k[a]) !== JSON.stringify(v)) k[a] = copy(v);
    }
    if (automatic.has(k) && m.label) {
      const n = freeName(slug(m.label), k);
      if (k.name !== n) { k.name = n; metaValues.name = n; metaStart.name = n; }
    } else if (locked?.has(k.name)) {
      if (m.name !== k.name) metaValues.name = k.name;
    } else if (m.name && /^[a-z_][a-z0-9_]*$/.test(m.name) && !allFields.some((x) => x !== k && x.name === m.name) && k.name !== m.name) {
      k.name = m.name;
    }
    const opts = (m.options ?? []).map((r) => r.value?.trim()).filter(Boolean);
    if (opts.length) { if (JSON.stringify(k.options) !== JSON.stringify(opts)) k.options = opts; } else if (k.options) delete k.options;
    const sv = (m.showValues ?? []).map((r) => r.value?.trim()).filter(Boolean);
    const showIf = m.showField && sv.length ? { [m.showField]: sv } : null;
    if (JSON.stringify(k.showIf ?? null) !== JSON.stringify(showIf)) { if (showIf) k.showIf = showIf; else delete k.showIf; }
    if (k.type === 'rows' || k.type === 'reference') {
      let extra = null;
      try { extra = m.extra ? JSON.parse(m.extra) : null; } catch { /* the meta form shows the error */ }
      if (k.type === 'rows') {
        const c = Array.isArray(extra) ? extra : extra?.columns;
        if (Array.isArray(c) && c.length && c.every((x) => x?.name && x?.type)) { if (JSON.stringify(k.columns) !== JSON.stringify(c)) k.columns = c; }
        else if (!k.columns) { k.columns = copy(DEFAULT_COLUMNS); metaValues.extra = JSON.stringify(k.columns, null, 2); }
      } else {
        if (extra?.table && Array.isArray(extra.columns)) { if (JSON.stringify(k.reference) !== JSON.stringify(extra)) k.reference = extra; }
        else if (!k.reference) { k.reference = copy(DEFAULT_REFERENCE); metaValues.extra = JSON.stringify(k.reference, null, 2); }
      }
    }
  }

  // metaschema for the selection; options from the lists and from the other fields
  const metaSchema = $derived.by(() => {
    if (selection.o < 0) return metaschema.form;
    if (selection.k < 0) return metaschema.section;
    const m = copy({ ...metaschema, section: undefined, form: undefined });
    for (const k of m.sections.flatMap((o) => o.fields)) {
      if (k.optionsFrom === 'lists') k.options = Object.keys(schema.lists ?? {});
      if (k.optionsFrom === 'fields') k.options = allFields.filter((x) => x !== selectedField).map((x) => x.name);
    }
    return m;
  });

  let metaValues = $state({});
  let metaStart = $state({});
  let target = null; // the object the meta form edits

  function select(o, k) {
    selection = { o, k };
    target = o < 0 ? schema : k < 0 ? schema.sections[o] : schema.sections[o].fields[k];
    const m = o < 0 ? { title: getText(schema.title), description: getText(schema.description) } : k < 0 ? { title: getText(target.title) } : toMeta(target);
    metaValues = m;
    metaStart = copy(m);
  }
  select(0, 0);

  $effect(() => {
    const m = JSON.parse(JSON.stringify(metaValues)); // reads everything → a change in any field triggers
    const k = target;
    if (!k) return;
    if (selection.o < 0 || selection.k < 0) {
      for (const a of ['title', 'description']) if (a in m || a in k) { if (m[a] || a === 'description') setText(k, a, m[a]); }
    } else apply(m, k);
  });

  const extraCheck = (k, v) => {
    if (selection.k < 0 || k.name !== 'name' || !v) return null;
    if (locked?.has(target?.name) && v !== target.name) return t('editor.nameLocked');
    return allFields.some((x) => x !== target && x.name === v) ? t('editor.nameTaken') : null;
  };

  // --- structure operations (undoable) ---
  function remember() {
    history.push(JSON.stringify(schema));
    if (history.length > 100) history.shift();
  }
  function undo() {
    const s = history.pop();
    if (!s) return;
    const v = JSON.parse(s);
    for (const a of Object.keys(schema)) delete schema[a];
    Object.assign(schema, v);
    const o = Math.min(selection.o, schema.sections.length - 1);
    select(o, Math.min(selection.k, (schema.sections[o]?.fields.length ?? 0) - 1));
    notify?.(t('editor.undone'), 'info');
  }

  function newField() {
    remember();
    const o = Math.max(0, selection.o);
    const k = selection.k + 1;
    const field = { name: freeName('new_field'), label: t('editor.newFieldLabel'), type: 'text', width: 20 };
    schema.sections[o].fields.splice(k, 0, field);
    automatic.add(schema.sections[o].fields[k]);
    select(o, k);
    focusDefinition();
  }
  function newSection() {
    remember();
    const o = Math.max(0, selection.o) + 1;
    schema.sections.splice(o, 0, { title: t('editor.newSectionTitle'), fields: [] });
    select(o, -1);
    focusDefinition();
  }
  function remove() {
    if (selection.o < 0) return;
    remember();
    if (selection.k < 0) {
      if (schema.sections.length === 1) { history.pop(); notify?.(t('editor.lastSection'), 'warning'); return; }
      const [s] = schema.sections.splice(selection.o, 1);
      notify?.(t('editor.sectionRemoved', { title: label(s.title), n: s.fields.length }), 'info');
      select(Math.min(selection.o, schema.sections.length - 1), -1);
    } else {
      const [k] = schema.sections[selection.o].fields.splice(selection.k, 1);
      notify?.(t('editor.fieldRemoved', { label: label(k.label) }), 'info');
      const n = schema.sections[selection.o].fields.length;
      select(selection.o, n ? Math.min(selection.k, n - 1) : -1);
    }
  }
  function move(d) {
    const { o, k } = selection;
    if (o < 0) return;
    remember();
    if (k < 0) {
      const to = o + d;
      if (to < 0 || to >= schema.sections.length) { history.pop(); return; }
      const [s] = schema.sections.splice(o, 1);
      schema.sections.splice(to, 0, s);
      select(to, -1);
      return;
    }
    const fields = schema.sections[o].fields;
    const to = k + d;
    if (to >= 0 && to < fields.length) {
      const [x] = fields.splice(k, 1);
      fields.splice(to, 0, x);
      select(o, to);
    } else if (o + d >= 0 && o + d < schema.sections.length) {
      // across a section border: to the end / start of the neighbouring section
      const [x] = fields.splice(k, 1);
      const other = schema.sections[o + d].fields;
      if (d < 0) { other.push(x); select(o + d, other.length - 1); }
      else { other.unshift(x); select(o + d, 0); }
    } else history.pop();
  }

  async function focusDefinition() {
    await tick();
    const el = definitionArea?.querySelector('[data-fc-field]');
    el?.focus();
    el?.select?.();
  }

  function listKeydown(e) {
    const i = selectedIndex;
    const go = (j) => { const r = rows[Math.max(0, Math.min(rows.length - 1, j))]; select(r.o, r.k); };
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); move(e.key === 'ArrowUp' ? -1 : 1); }
    else if (e.altKey && e.key === 'Enter') { e.preventDefault(); if (e.shiftKey) newSection(); else newField(); }
    else if (e.key === 'Insert') { e.preventDefault(); newField(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(i - 1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(rows.length - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); focusDefinition(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(); }
  }

  function globalKeydown(e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) { e.preventDefault(); undo(); }
    else if (e.key === 'F6') {
      e.preventDefault();
      const areas = [list, definitionArea, previewArea];
      const now = areas.findIndex((a) => a?.contains(document.activeElement));
      const next = areas[(now + (e.shiftKey ? 2 : 1)) % 3];
      if (next === list) list.focus();
      else if (next === previewArea && selectedField)
        (next.querySelector(`[data-fc-name="${selectedField.name}"] [data-fc-field]`) ?? next.querySelector('[data-fc-field]'))?.focus();
      else next?.querySelector('[data-fc-field]')?.focus();
    }
  }

  // focus in the preview selects the field in the structure
  function previewFocus(e) {
    const n = e.target.closest?.('[data-fc-name]')?.dataset.fcName;
    if (!n) return;
    schema.sections.forEach((s, o) => s.fields.forEach((k, j) => { if (k.name === n && (selection.o !== o || selection.k !== j)) select(o, j); }));
  }

  // the selected field is highlighted in the preview
  $effect(() => {
    const n = selectedField?.name;
    if (!previewArea) return;
    tick().then(() => {
      for (const el of previewArea.querySelectorAll('.fc-editable')) el.classList.remove('fc-editable');
      const el = n && previewArea.querySelector(`[data-fc-name="${n}"]`);
      if (el) { el.classList.add('fc-editable'); if (!previewArea.contains(document.activeElement)) el.scrollIntoView({ block: 'nearest' }); }
    });
  });

  let previewValues = $state(copy(values ?? {}));
  const typeMark = { text: 'Aa', textarea: '¶', number: '#', quantity: 'Ω', select: '▾', buttons: '◉', toggle: '☑', date: '📅', link: '↗', reference: '⇢', rows: '☰', image: '▣', file: '🗎' };

  async function copyJson() {
    await navigator.clipboard.writeText(JSON.stringify(schema, null, 2));
    notify?.(t('editor.copied'));
  }
  function download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(schema, null, 2) + '\n'], { type: 'application/json' }));
    a.download = `${schema.name ?? 'schema'}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  function restoreDefault() {
    remember();
    for (const a of Object.keys(schema)) delete schema[a];
    Object.assign(schema, copy(defaults));
    select(0, 0);
    notify?.(t('editor.defaultRestored'), 'info');
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="fc-editor" onkeydown={globalKeydown}>
  <section class="fc-editor-column fc-structure">
    <header class="fc-editor-title">
      <h2>{t('editor.structure')}</h2>
      <span class="fc-editor-buttons">
        <button type="button" onclick={newField} title={t('editor.newFieldTitle')}>{t('editor.addField')}</button>
        <button type="button" onclick={newSection} title={t('editor.newSectionTip')}>{t('editor.addSection')}</button>
        <button type="button" onclick={undo} disabled={!history.length} title={t('editor.undoTitle')}>↶</button>
      </span>
    </header>
    <ul
      bind:this={list}
      class="fc-structure-list"
      role="listbox"
      tabindex="0"
      aria-label={t('editor.structureAria')}
      aria-activedescendant="fc-r-{selectedIndex}"
      onkeydown={listKeydown}
    >
      {#each rows as r, i (r.kind + r.o + ':' + r.k)}
        {@const k = r.kind === 'field' ? schema.sections[r.o].fields[r.k] : null}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          id="fc-r-{i}"
          role="option"
          aria-selected={i === selectedIndex}
          class="fc-r-{r.kind}"
          class:fc-r-selected={i === selectedIndex}
          onclick={() => { select(r.o, r.k); list.focus(); }}
        >
          {#if r.kind === 'form'}
            <span class="fc-r-mark">▣</span><b>{label(schema.title)}</b>
          {:else if r.kind === 'section'}
            <span class="fc-r-mark">§</span>{label(schema.sections[r.o].title)}
            <span class="fc-r-info">{schema.sections[r.o].fields.length}</span>
          {:else}
            <span class="fc-r-mark" title={k.type}>{typeMark[k.type] ?? '?'}</span>
            <span class="fc-r-name">{label(k.label)}</span>
            <span class="fc-r-info">{k.name}{k.width ? ` · ${k.width}` : ''}{k.required ? ' *' : ''}{k.showIf ? ' ◐' : ''}</span>
          {/if}
        </li>
      {/each}
    </ul>
    <dl class="fc-editor-help">
      <dt><kbd>↑</kbd><kbd>↓</kbd></dt><dd>{t('editor.keySelect')}</dd>
      <dt><kbd>Enter</kbd></dt><dd>{t('editor.keyDefinition')}</dd>
      <dt><kbd>Alt</kbd><kbd>↑</kbd><kbd>↓</kbd></dt><dd>{t('editor.keyMove')}</dd>
      <dt><kbd>Alt</kbd><kbd>Enter</kbd></dt><dd>{t('editor.keyNewField')} (+<kbd>⇧</kbd> {t('editor.keySection')})</dd>
      <dt><kbd>Del</kbd></dt><dd>{t('editor.keyRemove')}</dd>
      <dt><kbd>Ctrl</kbd><kbd>Z</kbd></dt><dd>{t('editor.keyUndo')}</dd>
      <dt><kbd>F6</kbd></dt><dd>{t('editor.keyNextColumn')}</dd>
    </dl>
  </section>

  <section class="fc-editor-column fc-definition" bind:this={definitionArea}>
    <header class="fc-editor-title">
      <h2>{label(metaSchema.title)}</h2>
    </header>
    {#key selection.o + ':' + selection.k}
      <Form schema={metaSchema} bind:values={metaValues} originals={metaStart} embedded prefix="fm-" {extraCheck} />
    {/key}
  </section>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <section class="fc-editor-column fc-preview-column" bind:this={previewArea} onfocusin={previewFocus}>
    <header class="fc-editor-title">
      <h2>{t('editor.preview')}</h2>
      <span class="fc-editor-buttons">
        <button type="button" onclick={copyJson}>{t('editor.copyJson')}</button>
        <button type="button" onclick={download}>{t('editor.downloadJson')}</button>
        <button type="button" onclick={restoreDefault}>{t('editor.defaultSchema')}</button>
      </span>
    </header>
    <Form {schema} bind:values={previewValues} originals={values ?? {}} prefix="fe-"
      onsave={() => notify?.(t('editor.previewSaveSkipped'), 'info')} oncancel={() => (previewValues = copy(values ?? {}))} />
  </section>
</div>
