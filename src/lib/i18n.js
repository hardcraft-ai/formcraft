// SPDX-License-Identifier: Apache-2.0
// Languages: English and Finnish now, more later. A language is two dictionaries (core.<lang>.js for the libraries,
// ui.<lang>.js for the components) with identical keys; tools/check-i18n.mjs keeps the key sets in step.
import coreEn from '../i18n/core.en.js';
import coreFi from '../i18n/core.fi.js';
import uiEn from '../i18n/ui.en.js';
import uiFi from '../i18n/ui.fi.js';

export const LANGS = ['en', 'fi'];
const DICTS = { en: { ...coreEn, ...uiEn }, fi: { ...coreFi, ...uiFi } };

function initialLang() {
  try {
    const saved = globalThis.localStorage?.getItem('fc-lang');
    if (LANGS.includes(saved)) return saved;
  } catch { /* storage blocked */ }
  // the deployment's default (VITE_FC_LANG at build time; FC_LANG for a backend in Node), else the browser's language
  const fixed = import.meta.env?.VITE_FC_LANG ?? globalThis.process?.env?.FC_LANG;
  if (LANGS.includes(fixed)) return fixed;
  return String(globalThis.navigator?.language ?? '').toLowerCase().startsWith('fi') ? 'fi' : 'en';
}

export let lang = initialLang();

/** Switch language; the page reloads so every component reads the new dictionary once. */
export function setLang(l) {
  if (!LANGS.includes(l)) return;
  try { localStorage.setItem('fc-lang', l); } catch { /* ignore */ }
  if (globalThis.location) location.reload();
  else lang = l;
}

/** For Node tests: change language without storage or reload. */
export function useLang(l) { if (LANGS.includes(l)) lang = l; }

/** Dictionary text with {name} interpolation. Plurals: the entry is {one, other} and vars.n picks. */
export function t(key, vars = {}) {
  let s = DICTS[lang][key] ?? DICTS.en[key];
  if (s == null) return key;
  if (typeof s === 'object' && !Array.isArray(s)) s = vars.n === 1 ? s.one : s.other;
  if (Array.isArray(s)) return s;
  return String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
}

/** Schema text: a plain string or {en, fi, …}. */
export function label(x) {
  if (x == null || typeof x !== 'object') return x ?? '';
  return x[lang] ?? x.en ?? Object.values(x)[0] ?? '';
}

export const decimal = () => (lang === 'fi' ? ',' : '.');

/** Number for display with the language's decimal separator (no grouping: values are copied back into fields). */
export const formatNumber = (x) => (x == null || x === '' ? '' : String(x).replace('.', decimal()));

/** Number typed by a user. Finnish accepts both ',' and '.' as the decimal mark; English only '.'. Empty → NaN. */
export function parseNumberText(s) {
  let v = String(s ?? '').trim().replace(/\s/g, '');
  if (lang === 'fi') v = v.replace(',', '.');
  if (!/^-?\d*\.?\d+(?:e[-+]?\d+)?$/i.test(v)) return NaN;
  return parseFloat(v);
}
