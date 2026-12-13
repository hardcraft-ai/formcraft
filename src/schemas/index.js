// SPDX-License-Identifier: Apache-2.0
// Form schemas bundled with the app (the folder FC_SCHEMAS, default src/schemas: *.json), in the order of their "order" key,
// then by name.
// The form is chosen with ?form=<name>; default the first one. &key=<JSON key> opens a record on it (App.svelte).
// Data never comes to the browser in one go: table, form and reference fetch only what they need from the backend.
import { label } from '../lib/i18n.js';

const files = import.meta.glob('@fc-schemas/*.json', { eager: true, import: 'default' });

export const SCHEMAS = Object.values(files)
  .sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.name.localeCompare(b.name))
  .map((s) => ({ name: s.name, title: label(s.title), base: s }));

export const selectedName = () => {
  const n = new URLSearchParams(location.search).get('form');
  return SCHEMAS.some((s) => s.name === n) ? n : SCHEMAS[0]?.name;
};
export const selected = () => SCHEMAS.find((s) => s.name === selectedName());
