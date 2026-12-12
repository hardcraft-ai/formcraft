// SPDX-License-Identifier: Apache-2.0
// Reading and formatting values: quantities with SI prefixes (4k7, 100n, 0R1), numbers, dates.
// Stored values are language-neutral (numbers, ISO dates); only display and typing follow the language.
import { t, lang, decimal, formatNumber as fmt, parseNumberText } from './i18n.js';

const PREFIX = { p: -12, n: -9, u: -6, 'µ': -6, m: -3, k: 3, M: 6, G: 9 };
const NAME = { '-12': 'p', '-9': 'n', '-6': 'µ', '-3': 'm', '0': '', '3': 'k', '6': 'M', '9': 'G' };
const tidy = (x) => Number(x.toPrecision(12));
const example = (unit) => t(`quantity.example.${{ 'Ω': 'ohm', F: 'farad', H: 'henry', V: 'volt', W: 'watt' }[unit] ?? 'other'}`);

/** Quantity text → number. Returns {value} or {error}; empty → {value: null}. */
export function parseQuantity(text, unit = '') {
  let s = String(text ?? '').trim().replace(/\s+/g, '');
  if (!s) return { value: null };
  if (unit && s.endsWith(unit)) s = s.slice(0, -unit.length);
  if (unit === 'Ω') s = s.replace(/(ohms?|ohmia)$/i, '');
  if (lang === 'fi') s = s.replace(',', '.');
  // 4k7, 2u2, 6V3, 0R1: the letter stands where the decimal mark would be
  let m = s.match(/^(\d+)([pnuµmkMGRVF])(\d+)$/);
  if (m) {
    const e = m[2] === 'R' || m[2] === 'V' || m[2] === 'F' ? 0 : PREFIX[m[2]];
    return { value: tidy(parseFloat(`${m[1]}.${m[3]}`) * 10 ** e) };
  }
  m = s.match(/^(\d*\.?\d+(?:e[-+]?\d+)?)([pnuµmkMGR])?$/i);
  if (m && (m[2] == null || PREFIX[m[2]] != null || m[2] === 'R')) {
    const e = m[2] && m[2] !== 'R' ? PREFIX[m[2]] : 0;
    return { value: tidy(parseFloat(m[1]) * 10 ** e) };
  }
  return { error: t('error.quantity', { example: example(unit) }) };
}

/** Quantity for display: 4700 → "4.7 kΩ" (en) / "4,7 kΩ" (fi). */
export function formatQuantity(value, unit = '') {
  if (value == null || value === '') return '';
  if (value === 0) return `0 ${unit}`.trim();
  let e = Math.floor(Math.log10(Math.abs(value)) / 3) * 3;
  e = Math.max(-12, Math.min(9, e));
  const m = Number((value / 10 ** e).toPrecision(4));
  return `${String(m).replace('.', decimal())} ${NAME[e]}${unit}`.trim();
}

export function parseNumber(text) {
  if (!String(text ?? '').trim()) return { value: null };
  const v = parseNumberText(text);
  if (Number.isNaN(v)) return { error: t('error.number', { example: `2${decimal()}54` }) };
  return { value: v };
}
export const formatNumber = fmt;

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const words = (key) => [].concat(t(key)).map((w) => String(w).toLowerCase());

/** Date text → ISO date. Accepts the language's words for today/yesterday/tomorrow, "+7", "-1",
 *  "3.12.", "3.12.2026" and "2026-12-03". */
export function parseDate(text, now = new Date()) {
  const s = String(text ?? '').trim().toLowerCase();
  if (!s) return { value: null };
  const day = (n) => ({ value: iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n)) });
  if (words('date.today').includes(s)) return day(0);
  if (words('date.yesterday').includes(s)) return day(-1);
  if (words('date.tomorrow').includes(s)) return day(1);
  let m = s.match(/^([-+])(\d+)$/);
  if (m) return day((m[1] === '-' ? -1 : 1) * +m[2]);
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  let d, mo, y;
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else {
    m = s.match(/^(\d{1,2})\.(\d{1,2})\.?(\d{2,4})?$/);
    if (!m) return { error: t('error.dateFormat') };
    [d, mo, y] = [+m[1], +m[2], m[3] ? +m[3] : now.getFullYear()];
    if (y < 100) y += 2000;
  }
  const date = new Date(y, mo - 1, d);
  if (date.getMonth() !== mo - 1 || date.getDate() !== d) return { error: t('error.dateMissing') };
  return { value: iso(date) };
}

/** ISO date for display: fi d.m.yyyy, en yyyy-mm-dd. */
export function formatDate(isoText) {
  if (!isoText) return '';
  const s = String(isoText).slice(0, 10);
  if (lang !== 'fi') return s;
  const [y, mo, d] = s.split('-').map(Number);
  return d ? `${d}.${mo}.${y}` : s;
}

/** A row of a rows field is empty when no column has a value. */
export const rowEmpty = (row, columns) => !row || columns.every((c) => row[c.name] == null || row[c.name] === '');

/** Empty rows dropped (saving and comparing). */
export const clean = (field, value) =>
  field.type === 'rows' && Array.isArray(value) ? value.filter((r) => !rowEmpty(r, field.columns)) : value;

/** Error message for a field's value, or null. Parse errors of typed text are reported by the input itself. */
export function validate(field, value) {
  if (field.type === 'rows') {
    const rows = clean(field, value) ?? [];
    if (!rows.length) return field.required ? t('error.atLeastOneRow') : null;
    for (const [i, r] of (value ?? []).entries()) {
      if (rowEmpty(r, field.columns)) continue;
      for (const c of field.columns) {
        const e = validate(c, r[c.name]);
        if (e) return t('error.inRow', { row: i + 1, column: textOf(c.label), error: e });
      }
    }
    return null;
  }
  if (value == null || value === '') return field.required ? t('error.required') : null;
  if (field.pattern) {
    let re = null;
    try { re = new RegExp(field.pattern); } catch { /* a broken pattern in the schema must not break the form */ }
    if (re && !re.test(value)) return textOf(field.patternMessage) || t('error.pattern');
  }
  if (field.maxLength && String(value).length > field.maxLength) return t('error.maxLength', { n: field.maxLength });
  if (typeof value === 'number') {
    const f = field.type === 'quantity' ? (x) => formatQuantity(x, field.unit) : formatNumber;
    if (field.min != null && value < field.min) return t('error.min', { min: f(field.min) });
    if (field.max != null && value > field.max) return t('error.max', { max: f(field.max) });
    if (field.integer && !Number.isInteger(value)) return t('error.integer');
  }
  if (field.type === 'link' && !/^https?:\/\/\S+\.\S+/.test(value)) return t('error.link');
  if (field.json) { try { JSON.parse(value); } catch (e) { return t('error.json', { detail: e.message.replace(/^JSON\.parse: /, '') }); } }
  if (field.regex) { try { new RegExp(value); } catch { return t('error.regex'); } }
  return null;
}

// labels may be {en, fi}; imported lazily to keep this module free of cycles
function textOf(x) {
  if (x == null || typeof x !== 'object') return x ?? '';
  return x[lang] ?? x.en ?? Object.values(x)[0] ?? '';
}

/** Is the field shown with the current values (schema showIf: {field: [allowed values]}). */
export function visible(field, values) {
  if (!field.showIf) return true;
  return Object.entries(field.showIf).every(([k, allowed]) => allowed.includes(values[k]));
}

/** A value as short text (conflict display). */
export function displayValue(field, v) {
  if (v == null || v === '' || (Array.isArray(v) && !v.length)) return t('value.empty');
  switch (field.type) {
    case 'quantity': return formatQuantity(v, field.unit);
    case 'number': return formatNumber(v) + (field.unit ? ` ${field.unit}` : '');
    case 'date': return formatDate(v);
    case 'toggle': return v ? t('value.yes') : t('value.no');
    case 'reference': return Object.values(v).join('/');
    case 'file': return v.name ?? t('value.file');
    case 'image': return [v.name ?? t('value.image'), v.width && v.height ? `${v.width} × ${v.height}` : null].filter(Boolean).join(', ');
    case 'rows': {
      const r = v.filter((x) => !rowEmpty(x, field.columns));
      return `${t('value.rows', { n: r.length })}: ` + r.map((x) => field.columns.slice(0, 2).map((c) => x[c.name]).join(' ')).join(', ');
    }
    default: return String(v);
  }
}
