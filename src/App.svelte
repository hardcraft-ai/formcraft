<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  import { onMount, untrack, setContext } from 'svelte';
  import Form from './lib/Form.svelte';
  import SchemaEditor from './lib/SchemaEditor.svelte';
  import Table from './lib/Table.svelte';
  import { createSource } from './lib/source.js';
  import { FORM, useForm, call, save, onChange, keyText } from './lib/api.js';
  import { SCHEMAS, selected } from './schemas/index.js';
  import { merge as mergeOverrides, diff, isEmpty } from './lib/overrides.js';
  import { SKINS } from './skins.js';
  import { clean } from './lib/values.js';
  import * as collab from './lib/collab.js';
  import * as transport from './lib/transport/index.js';
  import { t, label, lang, setLang, LANGS } from './lib/i18n.js';

  const copy = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
  // the chosen form (?form=part): a schema generated from a database table
  const CHOICE = selected();
  if (CHOICE && FORM !== CHOICE.name) useForm(CHOICE.name);
  const baseSchema = CHOICE.base;
  const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
  // The schema is editable (Schema mode) and kept in the browser as overrides (a difference from the base), so a new
  // run of the generator (new column, changed check) still comes through.
  const OV_KEY = `fc-ov-${CHOICE.name}`;
  const LOCKED = new Set(baseSchema.sections.flatMap((o) => o.fields).map((k) => k.name));
  let schema = $state(mergeOverrides(baseSchema, read(OV_KEY)));
  let overrides = $state(null);
  $effect(() => {
    const ov = diff(baseSchema, $state.snapshot(schema));
    const next = isEmpty(ov) ? null : ov;
    if (JSON.stringify(next) === JSON.stringify(untrack(() => $state.snapshot(overrides)))) return;
    overrides = next;
    if (next) localStorage.setItem(OV_KEY, JSON.stringify(next)); else localStorage.removeItem(OV_KEY);
  });
  const switchForm = (n) => { location.search = `?form=${encodeURIComponent(n)}`; };
  // mode: table | form | schema
  const MODES = ['table', 'form', 'schema'];
  const storedMode = localStorage.getItem('fc-mode');
  // ?key=<JSON key> opens that record on the form (a link from another page); otherwise the record open last time
  const urlKey = (() => {
    try { const k = JSON.parse(new URLSearchParams(location.search).get('key') ?? 'null'); return k && typeof k === 'object' && !Array.isArray(k) ? k : null; } catch { return null; }
  })();
  const openedAtStart = urlKey ?? read(`fc-opened-${CHOICE.name}`);
  let mode = $state(urlKey ? 'form' : MODES.includes(storedMode) ? (storedMode === 'form' && !openedAtStart ? 'table' : storedMode) : MODES[0]);
  $effect(() => localStorage.setItem('fc-mode', mode));

  // table: source and query survive a visit to the form (previous/next walk the same result)
  const source = createSource(schema.list?.source ?? 'auto');
  let query = $state(read(`fc-query-${CHOICE.name}`) ?? { search: '', filter: {}, sort: [] });
  $effect(() => localStorage.setItem(`fc-query-${CHOICE.name}`, JSON.stringify(query)));
  let opened = $state(openedAtStart); // key of the open record
  setContext('fc-key', () => $state.snapshot(opened)); // image and file fields fetch with this key
  let position = $state(null); // its place in the table's result
  let sourceVersion = $state(0);
  source.subscribe(() => sourceVersion++);
  const resultSize = $derived((sourceVersion, source.matched));
  const idText = (a) => (a ? keyText(a) : null);
  const FIELDS = $derived(Object.fromEntries(schema.sections.flatMap((o) => o.fields).map((k) => [k.name, k])));
  const sameF = (f, a, b) => collab.same(clean(FIELDS[f], a), clean(FIELDS[f], b));

  let skin = $state(localStorage.getItem('fc-skin') ?? 'console');
  if (!SKINS.some((s) => s.id === skin)) skin = 'console';
  $effect(() => localStorage.setItem('fc-skin', skin));

  collab.selectRecord(idText(opened) ?? 'new');
  let originals = $state({});
  let values = $state({});
  let saved = $state(null);
  let notice = $state(null);
  let noticeTimer;

  // collaborative editing
  let me = $state(collab.me());
  // behind an authenticating gateway the name comes from the sign-in (the backend uses it as the author anyway)
  const signedIn = $state({ yes: false });
  transport.user().then((h) => {
    if (!h) return;
    me = collab.setMe($state.snapshot(me), h);
    signedIn.yes = true;
    collab.announce({ type: 'present', who: $state.snapshot(me), field: active });
  }, () => {});
  let others = $state({}); // id → { name, color, field, seen }
  let conflicts = $state({}); // field → { value, who }
  let updated = $state({}); // field → { who, time }
  let pending = $state({}); // field → { value, who }: arrived while the field had focus
  let active = $state(null);

  function notify(text, kind = 'ok') {
    notice = { text, kind };
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice = null), 4000);
  }
  const clock = () => new Date().toLocaleTimeString(lang === 'fi' ? 'fi-FI' : 'en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // save to the backend with field-level locking; others get the change as an event
  let saving = false;
  async function saveToBackend(changes, base, who = $state.snapshot(me)) {
    if (saving) return;
    saving = true;
    try {
      const r = await save({ key: $state.snapshot(opened), changes, base, who });
      if (r.error) { notify(r.error, 'error'); return; }
      for (const [f, v] of Object.entries(r.accepted)) { originals[f] = copy(v); values[f] = copy(v); }
      for (const [f, v] of Object.entries(r.conflicts)) { originals[f] = copy(v); conflicts[f] = { value: copy(v), who: { name: t('app.database') } }; }
      if (r.created) { await openRecord(r.key, null, true, true); }
      saved = { ...$state.snapshot(values), _version: r.version };
      source.refresh();
      const n = Object.keys(r.accepted).length, c = Object.keys(r.conflicts).length;
      if (c) notify(t('app.savedWithConflicts', { n, c }), 'warning');
      else notify(`${r.created ? t('app.createdRecord', { key: idText(r.key) }) : t('app.saved')} ${t('app.at', { time: clock() })}${n ? ` · ${t('app.fields', { n })}` : ''} · ${t('app.version', { v: r.version })}`);
    } catch (e) { notify(t('app.saveFailed', { error: e.message }), 'error'); }
    finally { saving = false; }
  }

  function onsave() {
    const changes = {}, base = {};
    for (const f of Object.keys(FIELDS)) {
      if (!sameF(f, values[f], originals[f])) {
        changes[f] = copy(clean(FIELDS[f], values[f]) ?? null);
        base[f] = copy(clean(FIELDS[f], originals[f]) ?? null);
      }
    }
    if (Object.keys(changes).length || !opened) saveToBackend(changes, base);
    else notify(t('form.noChanges'), 'info');
  }

  function receive(v) {
    if (v.type === 'change') {
      for (const [f, next] of Object.entries(v.fields)) mergeField(f, next, v.who);
    } else if (v.type === 'present') {
      others[v.who.id] = { ...v.who, field: v.field, seen: Date.now() };
    } else if (v.type === 'left') {
      delete others[v.who.id];
    }
  }

  // others' saves, field by field:
  //   own value the same → only the base updates · no own change → the value changes (flash)
  //   no own change but the field has focus → waits until it is left · own change → conflict, the user decides
  function mergeField(f, next, who) {
    const ownChange = !sameF(f, values[f], originals[f]);
    if (sameF(f, values[f], next)) {
      originals[f] = copy(next); delete conflicts[f]; delete pending[f];
    } else if (!ownChange && active !== f) {
      values[f] = copy(next); originals[f] = copy(next);
      flash(f, who);
    } else if (!ownChange) {
      pending[f] = { value: copy(next), who };
    } else {
      originals[f] = copy(next);
      conflicts[f] = { value: copy(next), who };
    }
  }

  function flash(f, who) {
    const time = Date.now();
    updated[f] = { who, time };
    setTimeout(() => { if (updated[f]?.time === time) delete updated[f]; }, 5000);
  }

  function resolve(f, which) {
    if (which === 'theirs') values[f] = copy(conflicts[f].value);
    delete conflicts[f];
  }

  function focusChanged(next) {
    const old = active;
    if (next === old) return;
    active = next;
    collab.announce({ type: 'present', who: $state.snapshot(me), field: next });
    // the field was left: a waiting change applies if there was no own change; otherwise it becomes a conflict
    if (old && pending[old]) {
      const o = pending[old];
      delete pending[old];
      if (sameF(old, values[old], originals[old])) { values[old] = o.value; originals[old] = copy(o.value); flash(old, o.who); }
      else { originals[old] = copy(o.value); conflicts[old] = o; }
    }
  }

  onMount(() => {
    const off = collab.listen(receive);
    const focus = () => setTimeout(() => focusChanged(document.activeElement?.closest?.('[data-fc-name]')?.dataset.fcName ?? null));
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', focus);
    const beat = setInterval(() => {
      collab.announce({ type: 'present', who: $state.snapshot(me), field: active });
      for (const [id, m] of Object.entries(others)) if (Date.now() - m.seen > 10000) delete others[id];
    }, 3000);
    collab.announce({ type: 'present', who: $state.snapshot(me), field: null });
    const leave = () => collab.announce({ type: 'left', who: $state.snapshot(me) });
    window.addEventListener('pagehide', leave);
    return () => { off(); clearInterval(beat); document.removeEventListener('focusin', focus); document.removeEventListener('focusout', focus); window.removeEventListener('pagehide', leave); };
  });

  const presence = $derived.by(() => {
    const m = {};
    for (const u of Object.values(others)) if (u.field) (m[u.field] ??= []).push(u);
    return m;
  });

  const hasChanges = () => Object.keys(FIELDS).some((f) => !sameF(f, values[f], originals[f]));

  let closeEvents = null;
  async function openRecord(key, i = null, show = true, justSaved = false) {
    if (!justSaved && mode === 'form' && hasChanges() && JSON.stringify(key) !== JSON.stringify(opened)) {
      notify(t('app.saveOrCancelFirst'), 'warning');
      return false;
    }
    let rec;
    try { rec = await call('record', { key }); } catch (e) { notify(e.message, 'error'); return false; }
    if (!rec) { notify(t('app.recordMissing', { key: idText(key) }), 'warning'); return false; }
    collab.selectRecord(idText(key));
    closeEvents?.();
    closeEvents = onChange(key, me.id, (v) => { receive(v); source.refresh(); });
    values = copy(rec); originals = copy(rec);
    conflicts = {}; pending = {}; updated = {}; others = {}; saved = null;
    opened = key; position = i;
    localStorage.setItem(`fc-opened-${CHOICE.name}`, JSON.stringify(key));
    collab.announce({ type: 'present', who: $state.snapshot(me), field: null });
    if (show) mode = 'form';
    if (i == null) source.set($state.snapshot(query)).then(() => source.position(key)).then((k) => { if (JSON.stringify(opened) === JSON.stringify(key)) position = k >= 0 ? k : null; });
    return true;
  }
  async function browse(d) {
    if (position == null) return;
    const r = await source.fetch(position + d);
    if (r) { await openRecord(r._key, position + d); setTimeout(() => document.querySelector('.fc-main [data-fc-field]')?.focus()); }
  }
  onMount(() => {
    if (!openedAtStart) return;
    openRecord(openedAtStart, null, !!urlKey); // restoring does not switch the view; a link does
    if (urlKey) { // the link has done its work: a reload keeps the record the user moved to
      const u = new URL(location.href);
      u.searchParams.delete('key');
      history.replaceState(null, '', u);
    }
  });

  function nextName() {
    const i = collab.NAME_CHOICES.findIndex(([n]) => n === me.name);
    const [name, color] = collab.NAME_CHOICES[(i + 1) % collab.NAME_CHOICES.length];
    me = collab.setMe({ ...me, name, color });
    collab.announce({ type: 'present', who: $state.snapshot(me), field: active });
  }

  function newRecord() {
    if (hasChanges()) { notify(t('app.saveOrCancelFirstShort'), 'warning'); return; }
    collab.selectRecord('new');
    closeEvents?.(); closeEvents = null;
    opened = null; position = null; mode = 'form';
    localStorage.removeItem(`fc-opened-${CHOICE.name}`);
    values = {}; originals = {};
    conflicts = {}; pending = {}; saved = null;
    setTimeout(() => document.querySelector('[data-fc-field]')?.focus());
  }

  // a second user in one tab: the robot saves a random change to a text field through the backend, like another person
  const ROBOT = { id: 'robot', name: 'Robot', color: '#64748b' };
  async function simulate() {
    if (!opened) { notify(t('app.robotNeedsRecord'), 'info'); return; }
    const texts = Object.values(FIELDS).filter((k) => (k.type === 'text' || k.type === 'textarea') && !LOCKED_KEY.has(k.name) && !k.pattern);
    if (!texts.length) return;
    const k = texts[Math.floor(Math.random() * texts.length)];
    const old = originals[k.name] ?? null;
    const next = `${String(old ?? '').replace(/ \(Robot .*\)$/, '')} (Robot ${clock()})`.trim();
    const r = await save({ key: $state.snapshot(opened), changes: { [k.name]: next }, base: { [k.name]: copy(old) }, who: ROBOT });
    if (r.error) notify(r.error, 'error');
    else if (Object.keys(r.conflicts ?? {}).length) notify(t('app.robotConflict'), 'warning');
    // the robot's change comes back as an event (another author) and is merged like anyone else's
  }
  const LOCKED_KEY = new Set(baseSchema.source?.key ?? []);

  async function resetSandbox() {
    if (confirm(t('sandbox.resetConfirm'))) await transport.resetSandbox();
  }

  function keydown(e) {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyS') { e.preventDefault(); mode = mode === 'schema' ? 'form' : 'schema'; return; }
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyT') { e.preventDefault(); mode = mode === 'table' ? 'form' : 'table'; return; }
    if (mode === 'form' && e.altKey && (e.key === 'PageDown' || e.key === 'PageUp')) { e.preventDefault(); browse(e.key === 'PageDown' ? 1 : -1); return; }
    // Alt+1…9 switches the skin (Option on a Mac)
    if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[1-9]$/.test(e.code)) {
      const s = SKINS[+e.code.slice(5) - 1];
      if (s) { e.preventDefault(); skin = s.id; }
    }
  }
</script>

<svelte:window onkeydown={keydown} />

<div class="fc-page" data-skin={skin}>
  <nav class="fc-bar" aria-label={t('app.toolbar')}>
    <span class="fc-bar-name">FormCraft</span>
    <select class="fc-bar-form" value={CHOICE.name} onchange={(e) => switchForm(e.currentTarget.value)} title={t('app.formPicker')}>
      {#each SCHEMAS as s}<option value={s.name}>{s.title}</option>{/each}
    </select>
    <span class="fc-bar-mode">
      <button class:selected={mode === 'table'} onclick={() => (mode = 'table')} title={t('app.tableTitle')}>{t('app.table')}</button>
      <button class:selected={mode === 'form'} onclick={() => (mode = 'form')} title={t('app.formTitle')}>{t('app.form')}</button>
      <button class:selected={mode === 'schema'} onclick={() => (mode = 'schema')} title={t('app.schemaTitle')}>{t('app.schema')}</button>
    </span>
    {#each SKINS as s, i}
      <button class:selected={s.id === skin} onclick={() => (skin = s.id)} title="{label(s.description)} · Alt+{i + 1}">
        {label(s.name)}
      </button>
    {/each}
    <span class="fc-bar-spacer"></span>
    <span class="presence-list">
      {#if signedIn.yes}<span class="presence-me" style="--v:{me.color}" title={t('app.signedIn')}>● {me.name}</span>{:else}<button class="presence-me" style="--v:{me.color}" onclick={nextName} title={t('app.meTitle')}>● {me.name}</button>{/if}
      {#each Object.values(others) as u (u.id)}<span class="presence-other" style="--v:{u.color}" title={u.field ? t('app.editing', { field: u.field }) : t('app.onForm')}>● {u.name}</span>{/each}
    </span>
    <button onclick={simulate} title={t('app.simulateTitle')}>{t('app.simulate')}</button>
    <button onclick={newRecord}>{t('app.new')}</button>
    <span class="fc-bar-lang" role="group" aria-label={t('app.language')}>
      {#each LANGS as l, i}{#if i} | {/if}<button class:selected={l === lang} onclick={() => setLang(l)} lang={l}>{l.toUpperCase()}</button>{/each}
    </span>
  </nav>

  {#if transport.NAME === 'sandbox'}
    <div class="fc-sandbox" role="note">
      <b>{t('sandbox.title')}</b> · {t('sandbox.note')}
      <button type="button" onclick={resetSandbox}>{t('sandbox.reset')}</button>
    </div>
  {/if}

  {#if mode === 'table'}
    <div class="fc" data-skin={skin}>
      <Table {schema} {source} bind:query selected={opened} onopen={(a, i) => openRecord(a, i)}
        onlist={(l) => { schema.list = Object.fromEntries(Object.entries(l).filter(([, v]) => v !== undefined)); }} />
      <aside class="fc-sidebar fc-table-side">
        <section>
          <h3>{label(schema.title)}</h3>
          {#if schema.description}<p class="fc-side-help">{label(schema.description)}</p>{/if}
          <p class="fc-side-help"><b>{baseSchema.source.schema ? `${baseSchema.source.schema}.` : ''}{baseSchema.source.table}</b>, {t('help.key')} ({baseSchema.source.key.join(', ')})</p>
        </section>
        <section>
          <h3>{t('help.keys')}</h3>
          <dl class="fc-keys">
            <dt><kbd>↑</kbd><kbd>↓</kbd> <kbd>PgUp</kbd><kbd>PgDn</kbd></dt><dd>{t('help.table.move')}</dd>
            <dt><kbd>Enter</kbd></dt><dd>{t('help.table.open')}</dd>
            <dt><kbd>␣</kbd></dt><dd>{t('help.table.select')}</dd>
            <dt><kbd>⌘</kbd><kbd>C</kbd></dt><dd>{t('help.table.copy')}</dd>
            <dt><kbd>Esc</kbd></dt><dd>{t('help.table.clearSelection')}</dd>
            <dt><kbd>/</kbd></dt><dd>{t('help.table.search')}</dd>
            <dt><kbd>Alt</kbd><kbd>F</kbd></dt><dd>{t('help.table.filters')}</dd>
            <dt><kbd>Alt</kbd><kbd>T</kbd> / <kbd>S</kbd></dt><dd>{t('help.table.modes')}</dd>
            <dt><kbd>Alt</kbd><kbd>1–9</kbd></dt><dd>{t('help.skin')}</dd>
          </dl>
        </section>
        <section>
          <h3>{t('help.table.filterTitle')}</h3>
          <dl class="fc-keys">
            <dt><code>abc</code></dt><dd>{t('help.table.fContains')}</dd>
            <dt><code>10..50</code></dt><dd>{t('help.table.fRange')}</dd>
            <dt><code>&gt;=5</code> <code>&lt;=5</code></dt><dd>{t('help.table.fBound')}</dd>
            <dt><code>2026-11</code></dt><dd>{t('help.table.fMonth')}</dd>
            <dt><code>=</code> / <code>*</code></dt><dd>{t('help.table.fEmpty')}</dd>
          </dl>
          <p class="fc-side-help">{t('help.table.searchText')}</p>
        </section>
        <section>
          <h3>{t('help.table.columnsTitle')}</h3>
          <p class="fc-side-help">{t('help.table.columnsText')}</p>
        </section>
      </aside>
    </div>
  {:else if mode === 'schema'}
    <div class="fc fc-edit-mode" data-skin={skin}>
      <SchemaEditor bind:schema {values} defaults={baseSchema} {notify} locked={LOCKED} />
    </div>
  {:else}
  <div class="fc" data-skin={skin}>
      <main class="fc-main">
        <div class="fc-browser">
          <button type="button" onclick={() => (mode = 'table')} title="Alt+T">← {t('app.table')}</button>
          {#if opened}
            <span class="fc-browser-id">{idText(opened)}</span>
            <button type="button" disabled={!position} onclick={() => browse(-1)} title="Alt+PageUp">‹ {t('app.previous')}</button>
            <span>{position != null ? `${position + 1} / ${resultSize}` : '–'}</span>
            <button type="button" disabled={position == null || position + 1 >= resultSize} onclick={() => browse(1)} title="Alt+PageDown">{t('app.next')} ›</button>
          {:else}<span>{t('app.newRecord')}</span>{/if}
        </div>
        <Form {schema} bind:values {originals} {conflicts} {updated} {pending} {presence}
          onresolve={resolve} {onsave} oncancel={() => { values = copy(originals); conflicts = {}; }} />
      </main>

      <aside class="fc-sidebar">
        <section>
          <h3>{t('help.keys')}</h3>
          <dl class="fc-keys">
            <dt><kbd>Enter</kbd></dt><dd>{t('help.nextField')}</dd>
            <dt><kbd>⇧</kbd><kbd>Enter</kbd></dt><dd>{t('help.previousField')}</dd>
            <dt><kbd>Esc</kbd></dt><dd>{t('help.revertField')}</dd>
            <dt><kbd>Ctrl</kbd><kbd>Enter</kbd></dt><dd>{t('help.save')} (<kbd>⌘</kbd><kbd>S</kbd>)</dd>
            <dt>{t('help.selectList')}</dt><dd>{t('help.selectListKeys')}</dd>
            <dt>{t('help.buttonRow')}</dt><dd>{t('help.buttonRowKeys')}</dd>
            <dt>{t('help.toggle')}</dt><dd>{t('help.toggleKeys')}</dd>
            <dt>{t('help.quantity')}</dt><dd>4k7, 100n, 0R1, 6V3</dd>
            <dt>{t('help.date')}</dt><dd>{t('help.dateKeys')}</dd>
            <dt><kbd>Alt</kbd><kbd>O</kbd> / <kbd>P</kbd></dt><dd>{t('help.conflict')}</dd>
            <dt><kbd>Alt</kbd><kbd>T</kbd> / <kbd>S</kbd></dt><dd>{t('help.modes')}</dd>
            <dt><kbd>Alt</kbd><kbd>1–9</kbd></dt><dd>{t('help.skin')}</dd>
          </dl>
        </section>
        <section>
          <h3>{t('help.collab')}</h3>
          <p class="fc-side-help">{t('help.collabText')}</p>
        </section>
        <section>
          <h3>{t('help.source')}</h3>
          <p class="fc-side-help"><b>{baseSchema.source.schema ? `${baseSchema.source.schema}.` : ''}{baseSchema.source.table}</b>, {t('help.key')} ({baseSchema.source.key.join(', ')}){#if baseSchema.source.context}, {t('help.contextFromSession', { context: baseSchema.source.context })}{/if}.
            {t('help.overridesText')}</p>
          <pre class="json">{overrides ? JSON.stringify(overrides, null, 2) : t('help.noOverrides')}</pre>
        </section>
        <section>
          <h3>{t('help.savedRecord')}</h3>
          <pre class="json">{saved ? JSON.stringify(saved, null, 2) : t('help.notSaved')}</pre>
        </section>
      </aside>
    </div>
  {/if}

  {#if notice}<div class="fc-notice fc-notice-{notice.kind}" role="status">{notice.text}</div>{/if}
</div>
