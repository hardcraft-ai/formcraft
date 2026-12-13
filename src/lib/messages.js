// SPDX-License-Identifier: Apache-2.0
// Translated texts shared by the UI and the backends: file kinds, file check results, field labels.
// The backends answer in the server's language (FC_LANG, see i18n.js); the browser in the user's.
import { t, label } from './i18n.js';

export const kindName = (k) => t(`kind.${k}`);

/** "ZIP archive or CSV" */
export function kindList(types) {
  const n = (types ?? []).map(kindName);
  return n.length > 1 ? `${n.slice(0, -1).join(', ')} ${t('list.or')} ${n.at(-1)}` : (n[0] ?? '');
}

/** Text for a fileKinds.detect() result with an error. */
export function detectMessage(r) {
  if (r.error === 'notAllowed') return t('file.notAllowed', { types: kindList(r.types) });
  if (r.error === 'contentMismatch') return r.actual ? t('file.contentMismatch', { actual: kindName(r.actual), expected: kindName(r.expected) }) : t('file.contentNot', { expected: kindName(r.expected) });
  if (r.error === 'extensionMismatch') return t('file.extensionMismatch', { kind: kindName(r.kind), extension: r.extension || t('file.noExtension') });
  return r.error ?? '';
}

/** A schema field's label in the current language, else its name. */
export const fieldLabel = (k) => label(k?.label) || k?.name || '';
