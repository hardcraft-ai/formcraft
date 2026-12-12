// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import devApi from './tools/dev-api.js';

// devApi serves the backend contract under /api during `npm run dev` (FC_BACKEND, default server/memory.mjs).
// To open the dev server from other machines, run `vite --host` and add their names to server.allowedHosts.
export default defineConfig({
  plugins: [svelte(), devApi()],
  base: './',
  worker: { format: 'es' },
});
