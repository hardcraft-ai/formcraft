// SPDX-License-Identifier: Apache-2.0
// The in-memory reference backend for Node: loads schemas and data files, then serves server/memory-core.js.
//   FC_SCHEMAS  schema folder (default src/schemas)          FC_DATA  data folder (default <schemas>/data)
//   FC_CONTEXT  source.context value for new records (default demo)
// Changes live only in memory: a restart brings back the state of the data files.
//
//   node server/http.mjs --backend server/memory.mjs        or        FC_BACKEND=server/memory.mjs npm run dev
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createMemoryBackend } from './memory-core.js';

const ROOT = new URL('../', import.meta.url).pathname;
const SCHEMAS = path.resolve(ROOT, process.env.FC_SCHEMAS ?? 'src/schemas');
const DATA = path.resolve(process.env.FC_DATA ?? path.join(SCHEMAS, 'data'));

const schemas = readdirSync(SCHEMAS).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(path.join(SCHEMAS, f), 'utf8')));
const data = {};
for (const s of schemas) {
  const f = path.join(DATA, `${s.name}.json`);
  if (existsSync(f)) data[s.name] = JSON.parse(readFileSync(f, 'utf8'));
}

const backend = createMemoryBackend({
  schemas, data, context: process.env.FC_CONTEXT ?? 'demo',
  sha256: async (b) => createHash('sha256').update(b).digest('hex'),
});
export const { ROUTES, query, save, translateError, close } = backend;
