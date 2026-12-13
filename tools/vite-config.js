// SPDX-License-Identifier: Apache-2.0
// Vite configuration of the app, as a function, so that a project of your own can build FormCraft with its own schemas,
// transport and backend without copying the app (see README, "Using FormCraft in your own project"):
//
//   // your-project/vite.config.js
//   import { defineConfig } from 'vite';
//   import { formcraftConfig } from 'formcraft/tools/vite-config.js';
//   export default defineConfig(formcraftConfig({ schemas: './schemas', transport: './src/my-transport.js', lang: 'fi' }));
//
// Options (each also from the environment; relative paths from the current directory):
//   schemas    folder of form schemas (*.json) bundled into the app           FC_SCHEMAS            default src/schemas (demo)
//   transport  http | ws | sandbox, or the path of your own transport module  VITE_FC_TRANSPORT     default http
//              (same exports as src/lib/transport/http.js: call, subscribe, publish, user)
//   backend    backend module served under /api by the dev server             FC_BACKEND            default server/memory.mjs
//   lang       default language when the user has not chosen one              VITE_FC_LANG          default the browser's
//   outDir     build output                                                                         default dist (in the app folder)
// The result is a plain Vite config: change anything else on it (server.allowedHosts, base, …).
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import devApi from './dev-api.js';

const APP = fileURLToPath(new URL('..', import.meta.url));
const BUILT_IN = ['http', 'ws', 'sandbox'];

export function formcraftConfig({
  schemas = process.env.FC_SCHEMAS,
  transport = process.env.VITE_FC_TRANSPORT,
  backend = process.env.FC_BACKEND,
  lang = process.env.VITE_FC_LANG,
  outDir,
} = {}) {
  const schemaDir = schemas ? path.resolve(schemas) : path.join(APP, 'src/schemas');
  const name = transport || 'http';
  const own = !BUILT_IN.includes(name);
  const transportFile = own ? path.resolve(name) : path.join(APP, 'src/lib/transport', `${name}.js`);
  if (!existsSync(schemaDir)) throw new Error(`formcraft: no schema folder ${schemaDir}`);
  if (!existsSync(transportFile)) throw new Error(`formcraft: no transport module ${transportFile}`);
  if (backend) process.env.FC_BACKEND = path.resolve(backend);
  // the backend reads its schemas from the same folder as the app
  if (schemas) process.env.FC_SCHEMAS = schemaDir;
  return {
    root: APP,
    base: './',
    plugins: [svelte(), devApi()],
    worker: { format: 'es' },
    resolve: { alias: { '@fc-schemas': schemaDir, '@fc-transport': transportFile } },
    define: {
      'import.meta.env.VITE_FC_TRANSPORT': JSON.stringify(own ? 'custom' : name),
      ...(lang ? { 'import.meta.env.VITE_FC_LANG': JSON.stringify(lang) } : {}),
    },
    server: { fs: { allow: [APP, schemaDir, path.dirname(transportFile)] } },
    build: { outDir: outDir ? path.resolve(outDir) : path.join(APP, 'dist'), emptyOutDir: true },
  };
}
