# FormCraft

Schema-driven, keyboard-first forms and tables for any backend.

FormCraft draws a form and a data table in the browser from a JSON schema: field types, widths in characters, required
fields, checks, help texts, conditional visibility, sections, child rows, references to other tables, images and file
attachments. Several people can edit the same record at once: saves are locked per field, so only a field two people
changed differently becomes a conflict, and everyone sees who is on which field.

The backend is yours. FormCraft speaks a small contract (HTTP + SSE, or WebSocket) and ships three backends: an
in-memory reference, PostgreSQL, and a sandbox that runs entirely in the browser.

[FormCraft](https://hardcraft.ai/formcraft/) is part of [Hardcraft](https://hardcraft.ai): open bench tools for embedded developers, designed with AI.

## Quick start

    npm install
    npm run dev          # http://localhost:5173 with the in-memory backend and fictional demo data

Other ways to run it:

| | command |
|---|---|
| standalone server | `npm run build && node server/http.mjs --dist dist [--ws] [--port 5191]` |
| PostgreSQL in development | `FC_BACKEND=server/postgres.mjs FC_DATABASE_URL=postgres://… npm run dev` |
| sandbox (no server) | `npm run build:sandbox` and serve `dist-sandbox/` as static files |
| WebSocket transport | `VITE_FC_TRANSPORT=ws npm run build` + `node server/http.mjs --ws --dist dist` |

The bundled servers have **no authentication**: run them on localhost, or behind your own gateway (see Security).

Links: `?form=part` opens a form's table, `?form=part&key={"org":"demo","id":"P0001"}` (URL-encoded JSON key) opens
that record on the form, e.g. from another application's page.

## Backends

A backend is a module with `ROUTES`, `query(route, params)` and `save(form, body, who)`; the transports in `server/` turn
it into an API. The full contract is [skill/formcraft-backend/contract.md](skill/formcraft-backend/contract.md), and
[skill/formcraft-backend/SKILL.md](skill/formcraft-backend/SKILL.md) is a guide for an AI assistant (or a person)
deciding whether FormCraft fits a project and building its backend.

- `server/memory-core.js` - the whole contract in memory, pure JavaScript (Node and browser). The template for your own.
- `server/memory.mjs` - loads schemas and data files for Node (`FC_SCHEMAS`, `FC_DATA`, `FC_CONTEXT`).
- `server/postgres.mjs` - PostgreSQL (`FC_DATABASE_URL`, `FC_PG_SCHEMA`, `FC_PG_WHO_SETTING`, `FC_PG_VERSION_COLUMN`).
- `tools/schema-from-db.mjs` - a default schema (and data file) from PostgreSQL tables; `tools/attachments.sql` - tables for images and files.
- `tools/conformance.mjs` - the contract test: `--self` runs it against the memory backend, `--base URL --form F --write` against yours.

## Schema

```json
{ "name": "part", "order": 1, "title": { "en": "Part", "fi": "Osa" },
  "source": { "table": "part", "key": ["org", "id"], "context": "org" },
  "sections": [
    { "title": "Details", "fields": [
      { "name": "mpn", "label": "MPN", "type": "text", "required": true, "width": 21 },
      { "name": "lifecycle", "label": { "en": "Lifecycle", "fi": "Elinkaari" }, "type": "select", "options": ["Active", "Obsolete"] }
    ] }
  ] }
```

Field types: `text`, `textarea`, `number`, `quantity` (SI prefixes: `4k7`, `100n`), `select`, `buttons`, `toggle`,
`date`, `link`, `reference`, `rows`, `image`, `file`. Common properties: `required`, `width`, `lines`, `newLine`, `help`,
`options`, `unit`, `min`, `max`, `integer`, `pattern`, `patternMessage`, `maxLength`, `showIf`. `src/metaschema.json`
describes every property, and the app's Schema tab edits schemas with FormCraft itself. Demo schemas: `src/schemas/`;
demo data (fictional) is made by `npm run demo-data`.

## Keyboard

- Form: Enter / Shift+Enter next and previous field, Esc restores a field, Ctrl+Enter or ⌘S saves; select lists by
  typing, button rows by number or first letter, toggles with Space.
- Table (Alt+T): arrows, PgUp/PgDn, Home/End, Enter opens the record, Space selects, ⌘C copies as TSV, `/` searches,
  Alt+F goes to the column filters (`10..50`, `>=5`, `2026-11`, `=` empty, `*` not empty).
- Alt+PageUp / Alt+PageDown browse records of the same result; Alt+S opens the schema editor; Alt+1…9 picks a skin.
- In a conflict: Alt+O takes the other value, Alt+P keeps yours.

## Using FormCraft in your own project

Install FormCraft as a dependency and keep only your own parts in your project: schemas, a transport for your gateway if
the built-in ones do not fit, and your backend. `tools/vite-config.js` builds the app with them:

```js
// vite.config.js
import { defineConfig } from 'vite';
import { formcraftConfig } from 'formcraft/tools/vite-config.js';

export default defineConfig(formcraftConfig({
  schemas: 'schemas',                       // your *.json form schemas (FC_SCHEMAS); the backend reads the same folder
  transport: 'src/my-transport.js',         // or http | ws | sandbox (VITE_FC_TRANSPORT)
  backend: 'node_modules/formcraft/server/postgres.mjs', // served under /api by `vite` (FC_BACKEND)
  lang: 'fi',                               // default language (VITE_FC_LANG)
  outDir: 'dist',
}));
```

Your project needs `vite`, `svelte` and `@sveltejs/vite-plugin-svelte` as dev dependencies, and should run
`node node_modules/formcraft/tools/fetch-fonts.mjs` after install (e.g. as `postinstall`). A transport module exports
`call(route, params, { timeout, retries })`, `subscribe(channel, fn)`, `publish(channel, value)` and `user()`, like
`src/lib/transport/ws.js`; run `node node_modules/formcraft/tools/conformance.mjs --base … --form …` against your backend.

## The table in your own page

The data table is also a small library for a page that has its rows already and no FormCraft backend:
`npm run build:lib` makes `dist-lib/formcraft-table.js` (an ES module, Svelte included) and `formcraft-table.css`.
Each release carries the two files with `SHA256SUMS`; pin a version and check the sums when you fetch them.

```js
import { mountTable } from './formcraft-table.js';   // and <link rel="stylesheet" href="formcraft-table.css">

const table = mountTable(document.querySelector('#list'), {
  columns: [
    { key: 'id', label: 'Part', get: (r) => r.id, html: (r) => `<a href="#part/${r.id}">${r.id}</a>` },
    { key: 'price', label: 'Price', get: (r) => r.price ?? Infinity, text: (r) => r.price ?? '' },
  ],
  rows,                        // your objects, as they are
  rowKey: (r) => r.id,
  onOpen: (r) => { location.hash = `part/${r.id}`; },   // Enter or double click
  rowHeight: 36,               // px, for cells with more than one line
  storageKey: 'parts',         // remembers search, filters, sort, columns and widths in localStorage
  lang: 'en',
});
table.result();                // the rows as filtered and sorted now, e.g. for a CSV export
table.update({ rows });        // new rows or columns
```

`get` gives the value to sort and filter by (numbers get range filters such as `10..50`), `text` the text to search
and copy, `html` what the cell shows (your own markup, escaped by you). Columns share the full width in proportion to
their text unless `fill: false`; `width` (characters) fixes one. The colours come from the page: set `--fc-text`,
`--fc-muted`, `--fc-panel`, `--fc-line`, `--fc-accent`, `--fc-accent-text`, `--fc-input-bg` and `--fc-radius` on the
element or above it, and give the element a height.

## Languages

English and Finnish (EN | FI in the header; the default follows the browser, or `VITE_FC_LANG` at build time). Backend
messages use the server's language, `FC_LANG`. Dictionaries are `src/i18n/*.en.js` and
`*.fi.js`; schema labels may be a string or `{ "en": …, "fi": … }`. `npm test` checks that the dictionaries have the
same keys. A new language is a new pair of dictionary files plus an entry in `LANGS` (`src/lib/i18n.js`).

## Security

- Values from the client are always bound parameters, never SQL text; numbers are clamped; LIKE patterns escape `%` and `_`.
- Table and column names come only from the schema files and are quoted; unknown filter and sort fields are ignored.
- `search` and `fetch` read only tables of reference fields, and only their columns.
- The context (organisation, tenant) of a new record comes from the server, never from the client.
- **The bundled servers do not authenticate.** Put them behind a gateway that signs users in, authorises each route
  (readers: read routes; editors: also `save` and `upload`) and passes the signed-in user as the writer.
- Behind such a gateway, `node server/http.mjs --dist dist --user-header X-Remote-User --trust <gateway address>`
  takes the writer from the gateway's header (believed only from the trusted addresses), refuses calls without it and
  tells the page who is signed in (`GET /api/user`).

## Licence

Apache License 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Dependencies are fetched from npm when the project is
built; `npm sbom --sbom-format spdx` lists their exact versions.
