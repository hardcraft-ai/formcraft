<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  // File field: a file of a predefined kind (the schema's types, e.g. ["zip", "csv"]; max in megabytes).
  // Stored value: { sha, mime, kind, bytes, name }. A new file is uploaded in chunks as soon as it is chosen (upload()) and
  // the value becomes { upload, kind, mime, name, bytes }: the save refers to the upload, the backend checks the kind from the content.
  // Keys in the field: Enter chooses, Ctrl+V pastes, Del removes, Z previews (csv as a table, zip as a listing), L downloads.
  import { getContext } from 'svelte';
  import { upload, attachmentUrl } from './api.js';
  import { KINDS, accept, kindFromName, detect } from './fileKinds.js';
  import { t, label, formatNumber } from './i18n.js';

  let { value = $bindable(), field, id, invalid = false } = $props();

  const currentKey = getContext('fc-key') ?? (() => null);
  const max = $derived(Math.min(100, field.max ?? 25) * (1 << 20));
  const kindName = (k) => t(`kind.${k}`);
  const kindList = (types) => {
    const n = (types ?? []).map(kindName);
    return n.length > 1 ? `${n.slice(0, -1).join(', ')} ${t('list.or')} ${n.at(-1)}` : (n[0] ?? '');
  };
  const allowed = $derived(field.types?.length ? t('fileField.allowedKinds', { kinds: kindList(field.types), mb: max >> 20 }) : t('fileField.allowedAny', { mb: max >> 20 }));

  let picker = $state();
  let dialog = $state();
  let progress = $state(null);
  let error = $state(null);
  let over = $state(false);
  let preview = $state(null); // { csv: [[…]], total } | { zip: [{name, bytes}] } | { text } | { loading: true }
  const local = new Map(); // upload → File (download and preview before saving)

  $effect(() => { value; error = null; });

  const size = (n) => (n == null ? '' : n < 1024 ? t('size.bytes', { n }) : n < 1 << 20 ? t('size.kb', { n: (n / 1024).toFixed(0) }) : t('size.mb', { n: formatNumber((n / (1 << 20)).toFixed(1)) }));
  const kind = $derived(value ? (value.kind ?? kindFromName(value.name)) : null);
  const mark = $derived(kind ? kind.toUpperCase() : value ? '?' : '');
  const viewable = $derived(['csv', 'zip', 'txt', 'json'].includes(kind));
  function detectError(r) {
    if (r.error === 'notAllowed') return t('file.notAllowed', { types: kindList(r.types) });
    if (r.error === 'contentMismatch') return r.actual ? t('file.contentMismatch', { actual: kindName(r.actual), expected: kindName(r.expected) }) : t('file.contentNot', { expected: kindName(r.expected) });
    if (r.error === 'extensionMismatch') return t('file.extensionMismatch', { kind: kindName(r.kind), extension: r.extension || t('file.noExtension') });
    return r.error;
  }

  async function take(file) {
    if (!file || progress != null) return;
    error = null;
    try {
      const k = kindFromName(file.name, field.types);
      if (field.types?.length && !k) throw new Error(t('file.notAllowed', { types: kindList(field.types) }));
      if (file.size > max) throw new Error(t('file.tooBig', { max: max >> 20 }));
      // the content is checked here already (the backend checks again): a wrong kind never leaves the browser
      const bytes = new Uint8Array(await file.arrayBuffer());
      const r = detect(bytes, file.name, field.types);
      if (r.error) throw new Error(detectError(r));
      const content = r.kind;
      progress = 0;
      const id = await upload(file, (x) => (progress = x));
      local.set(id, file);
      const kk = content ?? k;
      value = { upload: id, kind: kk, mime: KINDS[kk]?.mime ?? (file.type || 'application/octet-stream'), name: file.name, bytes: file.size };
    } catch (e) {
      error = e.message;
    } finally {
      progress = null;
    }
  }

  async function content() {
    if (value.upload) return local.get(value.upload);
    return fetch(await attachmentUrl(currentKey(), field.name, value.sha, 'full')).then((r) => r.blob());
  }

  async function download() {
    if (!value) return;
    try {
      const b = await content();
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(b), download: value.name || `${field.name}.${kind ?? 'bin'}` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) { error = t('fileField.downloadFailed', { error: e.message }); }
  }

  async function showPreview() {
    if (!value || !viewable) return;
    preview = { loading: true };
    dialog.showModal();
    try {
      const b = new Uint8Array(await (await content()).arrayBuffer());
      if (kind === 'zip') preview = { zip: zipListing(b) ?? [] };
      else if (kind === 'csv') preview = csv(new TextDecoder().decode(b));
      else preview = { text: new TextDecoder().decode(b.subarray(0, 64 << 10)), truncated: b.length > 64 << 10 };
    } catch (e) { error = t('fileField.previewFailed', { error: e.message }); dialog.close(); }
  }

  // zip listing from the central directory (nothing is unpacked)
  function zipListing(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let e = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) return null;
    const n = dv.getUint16(e + 10, true), td = new TextDecoder(), out = [];
    let o = dv.getUint32(e + 16, true);
    for (let i = 0; i < n && o + 46 <= b.length && dv.getUint32(o, true) === 0x02014b50; i++) {
      const nl = dv.getUint16(o + 28, true), xl = dv.getUint16(o + 30, true), cl = dv.getUint16(o + 32, true);
      out.push({ name: td.decode(b.subarray(o + 46, o + 46 + nl)), bytes: dv.getUint32(o + 24, true) });
      o += 46 + nl + xl + cl;
    }
    return out;
  }

  // csv: delimiter from the first line (; , tab), quotes; 200 rows for the preview
  function csv(s) {
    const first = s.slice(0, s.indexOf('\n') >>> 0);
    const delim = [';', ',', '\t'].map((x) => [x, first.split(x).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [], cell = '', quoted = false, n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quoted) {
        if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === delim) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && s[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.length > 1 || row[0] !== '') { n++; if (rows.length < 200) rows.push(row); }
        row = [];
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); n++; if (rows.length < 200) rows.push(row); }
    return { csv: rows, total: n, delim: delim === '\t' ? t('fileField.tab') : delim };
  }

  function keydown(e) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && value) { e.preventDefault(); value = null; }
    else if ((e.key === 'z' || e.key === 'Z') && !e.ctrlKey && !e.metaKey) { e.preventDefault(); showPreview(); }
    else if ((e.key === 'l' || e.key === 'L') && !e.ctrlKey && !e.metaKey) { e.preventDefault(); download(); }
  }
  function paste(e) {
    const f = e.clipboardData?.files?.[0];
    if (f) { e.preventDefault(); take(f); }
  }
  function drop(e) {
    e.preventDefault();
    over = false;
    const f = e.dataTransfer?.files?.[0];
    if (f) take(f);
  }
</script>

<div
  {id}
  class="fc-image fc-file"
  class:fc-image-over={over}
  class:fc-input-error={invalid || !!error}
  tabindex="0"
  role="button"
  data-fc-field
  aria-label={t('fileField.aria', { label: label(field.label), name: value ? value.name : t('fileField.none') })}
  onkeydown={keydown}
  onpaste={paste}
  ondragover={(e) => { e.preventDefault(); over = true; }}
  ondragleave={() => (over = false)}
  ondrop={drop}
>
  <div class="fc-file-mark" class:fc-empty={!value}>
    {#if value}<span>{mark}</span>{:else}<span class="fc-image-empty">{t('fileField.none')}</span>{/if}
    {#if progress != null}<span class="fc-image-progress" style:--p={progress}></span>{/if}
  </div>
  <div class="fc-image-side">
    {#if value}
      <div class="fc-image-info"><b>{value.name}</b> · {size(value.bytes)}{#if value.upload}<span class="fc-image-new"> · {t('attachment.unsaved')}</span>{/if}</div>
    {/if}
    <div class="fc-image-buttons">
      <button type="button" tabindex="-1" onclick={() => picker.click()} disabled={progress != null}>
        {progress != null ? t('attachment.uploading', { pct: Math.round(progress * 100) }) : value ? t('fileField.change') : t('fileField.choose')}
      </button>
      {#if value}
        {#if viewable}<button type="button" tabindex="-1" onclick={showPreview}>{t('fileField.preview')}</button>{/if}
        <button type="button" tabindex="-1" onclick={download}>{t('fileField.download')}</button>
        <button type="button" tabindex="-1" onclick={() => (value = null)}>{t('attachment.remove')}</button>
      {/if}
    </div>
    <div class="fc-image-help">{allowed} · <kbd>Enter</kbd> {t('attachment.keyChoose')} · <kbd>Del</kbd> {t('attachment.keyRemove')} · {#if viewable}<kbd>Z</kbd> {t('fileField.keyPreview')} · {/if}<kbd>L</kbd> {t('fileField.keyDownload')} · {t('fileField.orDrag')}</div>
    {#if error}<div class="fc-error" role="alert">{error}</div>{/if}
  </div>
  <input bind:this={picker} type="file" accept={accept(field.types)} hidden onchange={(e) => { take(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />
</div>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dialog} class="fc-image-dialog fc-file-dialog" onclick={(e) => e.target === dialog && dialog.close()}>
  <div class="fc-file-content">
    {#if preview?.loading}<span class="fc-image-empty">{t('common.loading')}</span>
    {:else if preview?.csv}
      <table><tbody>
        {#each preview.csv as r, i (i)}
          <tr>{#each r as c, j (j)}{#if i === 0}<th>{c}</th>{:else}<td>{c}</td>{/if}{/each}</tr>
        {/each}
      </tbody></table>
    {:else if preview?.zip}
      <table><thead><tr><th>{t('fileField.zipFile')}</th><th class="fc-number">{t('fileField.zipSize')}</th></tr></thead><tbody>
        {#each preview.zip as z, i (i)}<tr><td>{z.name}</td><td class="fc-number">{z.name.endsWith('/') ? '' : size(z.bytes)}</td></tr>{/each}
      </tbody></table>
    {:else if preview?.text != null}<pre>{preview.text}{preview.truncated ? '\n…' : ''}</pre>{/if}
  </div>
  <div class="fc-image-dialog-foot">
    {value?.name}
    {#if preview?.csv} · {t('fileField.csvInfo', { n: preview.total, delim: preview.delim })}{preview.total > 200 ? t('fileField.csvFirst200') : ''}{/if}
    {#if preview?.zip} · {t('fileField.zipCount', { n: preview.zip.length })}{/if}
    · <kbd>Esc</kbd> {t('common.closes')}
  </div>
</dialog>
