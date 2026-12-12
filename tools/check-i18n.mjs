#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Checks that every language has the same dictionary keys: src/i18n/<part>.<lang>.js (core, ui) for en and fi.
// Exit 1 on a missing or extra key; a missing file is a warning.
import { existsSync } from 'node:fs';

const ROOT = new URL('../src/i18n/', import.meta.url);
const LANGS = ['en', 'fi'];
const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) =>
  v && typeof v === 'object' && !('one' in v && 'other' in v) ? flat(v, `${p}${k}.`) : [`${p}${k}`]);
let bad = 0;
for (const part of ['core', 'ui']) {
  const keys = {};
  for (const l of LANGS) {
    const f = new URL(`${part}.${l}.js`, ROOT);
    if (!existsSync(f)) { console.warn(`warning: ${part}.${l}.js missing`); continue; }
    keys[l] = new Set(flat((await import(f)).default));
  }
  const [a, b] = LANGS;
  if (!keys[a] || !keys[b]) continue;
  for (const [x, y] of [[a, b], [b, a]]) for (const k of keys[x]) if (!keys[y].has(k)) { console.log(`${part}: ${k} in ${x}, missing in ${y}`); bad++; }
  console.log(`${part}: ${keys[a].size} keys`);
}
process.exit(bad ? 1 : 0);
