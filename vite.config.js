// SPDX-License-Identifier: Apache-2.0
// The app's own build and dev server; tools/vite-config.js has the options (schemas, transport, backend, language).
// devApi serves the backend contract under /api during `npm run dev` (FC_BACKEND, default server/memory.mjs).
// To open the dev server from other machines, run `vite --host` and add their names to server.allowedHosts.
import { defineConfig } from 'vite';
import { formcraftConfig } from './tools/vite-config.js';

export default defineConfig(formcraftConfig());
