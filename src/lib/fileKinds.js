// SPDX-License-Identifier: Apache-2.0
// File kinds: id → extensions, MIME type and a content check. Shared by the browser (file picker filter, check before
// upload) and the backends (a save accepts only the schema's kinds, and the content decides, not the name).
// Schema: { "type": "file", "types": ["zip", "csv"], "max": 50 }  (max in MB; without types any file is accepted).
// No user-facing text here: the UI translates kinds with t('kind.<id>') and errors with t('file.<code>').
const startsWith = (b, ...t) => b.length >= t.length && t.every((x, i) => b[i] === x);
const utf8 = (b) => {
  if (b.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true; } catch { return false; }
};

export const KINDS = {
  jpeg: { name: 'JPEG image', extensions: ['.jpg', '.jpeg'], mime: 'image/jpeg', is: (b) => startsWith(b, 0xff, 0xd8, 0xff) },
  png: { name: 'PNG image', extensions: ['.png'], mime: 'image/png', is: (b) => startsWith(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) },
  webp: { name: 'WebP image', extensions: ['.webp'], mime: 'image/webp', is: (b) => startsWith(b, 0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 },
  gif: { name: 'GIF image', extensions: ['.gif'], mime: 'image/gif', is: (b) => startsWith(b, 0x47, 0x49, 0x46, 0x38) },
  pdf: { name: 'PDF', extensions: ['.pdf'], mime: 'application/pdf', is: (b) => startsWith(b, 0x25, 0x50, 0x44, 0x46, 0x2d) },
  zip: { name: 'ZIP archive', extensions: ['.zip'], mime: 'application/zip', is: (b) => startsWith(b, 0x50, 0x4b, 3, 4) || startsWith(b, 0x50, 0x4b, 5, 6) },
  csv: { name: 'CSV', extensions: ['.csv'], mime: 'text/csv', text: true, is: utf8 },
  json: { name: 'JSON', extensions: ['.json'], mime: 'application/json', text: true,
    is: (b) => { if (!utf8(b)) return false; try { JSON.parse(new TextDecoder().decode(b)); return true; } catch { return false; } } },
  txt: { name: 'Text', extensions: ['.txt', '.log', '.md'], mime: 'text/plain', text: true, is: utf8 },
};
export const IMAGE_KINDS = ['jpeg', 'png', 'webp', 'gif'];

/** Lower-case extension of a file name, with the dot ('' if none). */
export const extension = (name) => String(name ?? '').toLowerCase().match(/\.[^./]+$/)?.[0] ?? '';

/** accept attribute for a file input. */
export const accept = (types) => (types?.length ? types.flatMap((t) => [...(KINDS[t]?.extensions ?? []), KINDS[t]?.mime]).filter(Boolean).join(',') : undefined);

/** English display names of the allowed kinds (the UI may translate each with t('kind.<id>')). */
export const kindNames = (types) => (types ?? []).map((t) => KINDS[t]?.name ?? t);

/** Quick check from the name (browser, before upload): kind id or null. */
export function kindFromName(name, types) {
  const p = extension(name);
  return (types?.length ? types : Object.keys(KINDS)).find((t) => KINDS[t]?.extensions.includes(p)) ?? null;
}

/** Kind from content: binary kinds by signature, text kinds by extension + content check. Kind id or null. */
export function detectContent(b, name, types) {
  const candidates = (types?.length ? types : Object.keys(KINDS)).filter((t) => KINDS[t]);
  for (const t of candidates) if (!KINDS[t].text && KINDS[t].is(b)) return t;
  const p = extension(name);
  for (const t of candidates) if (KINDS[t].text && KINDS[t].extensions.includes(p) && KINDS[t].is(b)) return t;
  return null;
}

/** Kind from a MIME type (and name for text kinds), for describing stored files. */
export const kindFromMime = (mime, name) => Object.keys(KINDS).find((t) => KINDS[t].mime === mime
  && (!KINDS[t].text || KINDS[t].extensions.some((x) => String(name ?? '').toLowerCase().endsWith(x)))) ?? null;

/**
 * Full check of a file against a field's types: name and content must agree.
 *   → { kind }                                    ok (kind null: any file allowed and not a known kind)
 *   → { error: 'notAllowed', types }              content is none of the allowed kinds
 *   → { error: 'contentMismatch', expected, actual }   name says one kind, content is another (actual may be null)
 *   → { error: 'extensionMismatch', kind, extension }  content is a kind whose extension the name lacks
 */
export function detect(b, name, types) {
  const byContent = detectContent(b, name, types);
  const ext = extension(name);
  if (types?.length && !byContent) {
    const byName = kindFromName(name, types);
    return byName ? { error: 'contentMismatch', expected: byName, actual: detectContent(b, name) } : { error: 'notAllowed', types };
  }
  if (byContent && !KINDS[byContent].extensions.includes(ext)) return { error: 'extensionMismatch', kind: byContent, extension: ext };
  return { kind: byContent };
}

/** English error text for a detect() result (backends; the UI uses its own translations). */
export function detectMessage(r) {
  const n = (k) => KINDS[k]?.name ?? k;
  if (r.error === 'notAllowed') return `content is not ${kindNames(r.types).join(' or ')}`;
  if (r.error === 'contentMismatch') return r.actual ? `content is ${n(r.actual)}, the name says ${n(r.expected)}` : `content is not ${n(r.expected)}`;
  if (r.error === 'extensionMismatch') return `content is ${n(r.kind)}, but the name ends in ${r.extension || 'nothing'}`;
  return '';
}
