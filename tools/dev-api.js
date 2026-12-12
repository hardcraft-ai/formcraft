// SPDX-License-Identifier: Apache-2.0
// Backend API inside the Vite dev server: server/http.mjs (HTTP + SSE) over a backend module.
//   FC_BACKEND=server/memory.mjs (default, no database)   or   FC_BACKEND=server/postgres.mjs (see its header)
// The same API runs standalone with `node server/http.mjs`; the contract is in skill/formcraft-backend/contract.md.
import path from 'node:path';
import { httpHandler } from '../server/http.mjs';

export default function devApi() {
  let handler = null;
  return {
    name: 'formcraft-dev-api',
    apply: 'serve',
    async configureServer(server) {
      const backend = await import(path.resolve(process.env.FC_BACKEND ?? new URL('../server/memory.mjs', import.meta.url).pathname));
      handler = httpHandler(backend);
      server.middlewares.use('/api/', (req, res) => handler(req, res));
    },
  };
}
