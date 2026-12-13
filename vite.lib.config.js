// SPDX-License-Identifier: Apache-2.0
// The table library (src/embed/table.svelte.js): one ES module with Svelte inside and one stylesheet, for any page.
//   npm run build:lib → dist-lib/formcraft-table.js, dist-lib/formcraft-table.css (+ LICENSE, NOTICE)
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [svelte()],
  publicDir: false,
  build: {
    outDir: 'dist-lib',
    emptyOutDir: true,
    cssCodeSplit: false,
    minify: true,
    lib: { entry: 'src/embed/table.svelte.js', formats: ['es'], fileName: () => 'formcraft-table.js', cssFileName: 'formcraft-table' },
  },
});
