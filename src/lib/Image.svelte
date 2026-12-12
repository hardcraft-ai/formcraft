<!-- SPDX-License-Identifier: Apache-2.0 -->
<script>
  // Image field: thumbnail, pick from a file, drag and drop, paste from the clipboard, remove and zoom.
  // Stored value: { sha, mime, width, height, bytes, name }. A new image is uploaded in chunks as soon as it is chosen
  // (upload()), and the value becomes { upload, mime, name, width, height, bytes, thumb, thumbMime }: the save refers to the upload.
  // Keys in the field: Enter chooses a file, Ctrl+V pastes, Del removes, Z zooms.
  import { getContext } from 'svelte';
  import { upload, attachmentUrl } from './api.js';
  import { t, label, formatNumber } from './i18n.js';

  let { value = $bindable(), field, id, invalid = false } = $props();

  const currentKey = getContext('fc-key') ?? (() => null);
  const AS_IS = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  const MAX = 25 << 20;

  let picker = $state();
  let dialog = $state();
  let url = $state(null); // thumbnail
  let fullUrl = $state(null);
  let progress = $state(null); // 0…1 while uploading
  let error = $state(null);
  let over = $state(false); // dragging over the field
  const local = new Map(); // upload → object URL of the chosen file (zoom before saving)

  $effect(() => {
    const a = value;
    error = null;
    if (!a) { url = null; return; }
    if (a.thumb) { url = `data:${a.thumbMime ?? 'image/jpeg'};base64,${a.thumb}`; return; }
    if (!a.sha) { url = null; return; }
    const key = currentKey();
    if (!key) return;
    let valid = true;
    attachmentUrl(key, field.name, a.sha).then((u) => { if (valid) url = u; }, (e) => { if (valid) error = t('image.fetchFailed', { error: e.message }); });
    return () => { valid = false; };
  });

  const size = (n) => (n == null ? '' : n < 1024 ? t('size.bytes', { n }) : n < 1 << 20 ? t('size.kb', { n: (n / 1024).toFixed(0) }) : t('size.mb', { n: formatNumber((n / (1 << 20)).toFixed(1)) }));
  const info = $derived(value ? [value.name, value.width && value.height ? `${value.width} × ${value.height}` : null, size(value.bytes)].filter(Boolean).join(' · ') : '');

  function toCanvas(bitmap, max) {
    const s = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bitmap.width * s));
    c.height = Math.max(1, Math.round(bitmap.height * s));
    c.getContext('2d').drawImage(bitmap, 0, 0, c.width, c.height);
    return c;
  }
  const toBlob = (c, type, quality) => new Promise((ok) => c.toBlob(ok, type, quality));
  async function base64(blob) {
    const b = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return btoa(s);
  }

  async function take(file) {
    if (!file || progress != null) return;
    error = null;
    try {
      let bitmap;
      try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
      catch { throw new Error(t('image.unreadable')); }
      // other formats (HEIC in Safari, BMP, TIFF …) become JPEG; the common ones go as they are
      let data = file;
      if (!AS_IS.includes(file.type)) data = await toBlob(toCanvas(bitmap, 1e5), 'image/jpeg', 0.92);
      if (data.size > MAX) throw new Error(t('image.tooLarge', { mb: MAX >> 20 }));
      let thumb = await toBlob(toCanvas(bitmap, 320), 'image/webp', 0.8);
      if (!thumb || thumb.type !== 'image/webp') thumb = await toBlob(toCanvas(bitmap, 320), 'image/jpeg', 0.8);
      progress = 0;
      const id = await upload(data, (x) => (progress = x));
      local.set(id, URL.createObjectURL(data));
      value = { upload: id, mime: data.type, name: file.name || t('image.pastedName'), width: bitmap.width, height: bitmap.height,
        bytes: data.size, thumb: await base64(thumb), thumbMime: thumb.type };
      bitmap.close();
    } catch (e) {
      error = e.message;
    } finally {
      progress = null;
    }
  }

  async function zoom() {
    if (!value) return;
    fullUrl = null;
    dialog.showModal();
    try {
      fullUrl = value.upload ? local.get(value.upload) : await attachmentUrl(currentKey(), field.name, value.sha, 'full');
    } catch (e) { error = t('image.fetchFailed', { error: e.message }); dialog.close(); }
  }

  function keydown(e) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && value) { e.preventDefault(); value = null; }
    else if ((e.key === 'z' || e.key === 'Z') && !e.ctrlKey && !e.metaKey) { e.preventDefault(); zoom(); }
  }
  function paste(e) {
    const f = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (f) { e.preventDefault(); take(f); }
  }
  function drop(e) {
    e.preventDefault();
    over = false;
    const f = [...(e.dataTransfer?.files ?? [])].find((f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
    if (f) take(f);
    else error = t('image.dropImage');
  }
</script>

<div
  {id}
  class="fc-image"
  class:fc-image-over={over}
  class:fc-input-error={invalid || !!error}
  tabindex="0"
  role="button"
  data-fc-field
  aria-label={t('image.aria', { label: label(field.label), info: value ? info : t('image.none') })}
  onkeydown={keydown}
  onpaste={paste}
  ondragover={(e) => { e.preventDefault(); over = true; }}
  ondragleave={() => (over = false)}
  ondrop={drop}
>
  <div class="fc-image-frame">
    {#if url}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
      <img src={url} alt={label(field.label)} onclick={zoom} />
    {:else if value}
      <span class="fc-image-empty">…</span>
    {:else}
      <span class="fc-image-empty">{t('image.none')}</span>
    {/if}
    {#if progress != null}<span class="fc-image-progress" style:--p={progress}></span>{/if}
  </div>
  <div class="fc-image-side">
    {#if value}<div class="fc-image-info">{info}{#if value.upload}<span class="fc-image-new"> · {t('attachment.unsaved')}</span>{/if}</div>{/if}
    <div class="fc-image-buttons">
      <button type="button" tabindex="-1" onclick={() => picker.click()} disabled={progress != null}>
        {progress != null ? t('attachment.uploading', { pct: Math.round(progress * 100) }) : value ? t('image.change') : t('image.choose')}
      </button>
      {#if value}
        <button type="button" tabindex="-1" onclick={zoom}>{t('image.zoom')}</button>
        <button type="button" tabindex="-1" onclick={() => (value = null)}>{t('attachment.remove')}</button>
      {/if}
    </div>
    <div class="fc-image-help"><kbd>Enter</kbd> {t('attachment.keyChoose')} · <kbd>Ctrl</kbd><kbd>V</kbd> {t('attachment.keyPaste')} · <kbd>Del</kbd> {t('attachment.keyRemove')} · <kbd>Z</kbd> {t('image.keyZoom')} · {t('image.orDrag')}</div>
    {#if error}<div class="fc-error" role="alert">{error}</div>{/if}
  </div>
  <input bind:this={picker} type="file" accept="image/*" hidden onchange={(e) => { take(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />
</div>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dialog} class="fc-image-dialog" onclick={(e) => e.target === dialog && dialog.close()}>
  {#if fullUrl}<img src={fullUrl} alt={label(field.label)} />{:else}<span class="fc-image-empty">{t('common.loading')}</span>{/if}
  <div class="fc-image-dialog-foot">{info} · <kbd>Esc</kbd> {t('common.closes')}</div>
</dialog>
