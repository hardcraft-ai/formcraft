---
name: formcraft-backend
description: Decide whether FormCraft (schema-driven, keyboard-first form + table in the browser, field-level locking, presence of several users, images and attachments) fits a project's data editing, and build its backend - the ready PostgreSQL backend, the in-memory template adapted to another store (REST API, SQLite, ERP, spreadsheet), or the HTTP contract in any language - then check it with the conformance test. Use when the user wants a form or table view on a database, a replacement for an admin panel or a no-code table tool, FormCraft in their own project, a new FormCraft backend, or when saving, search or attachments do not work with their backend.
---

# Taking FormCraft into use: the backend

FormCraft is a browser app that draws a form and a table from a JSON schema. The data comes from a backend whose
contract is in [contract.md](contract.md). The browser does not know what storage is behind it.

## 1. Does FormCraft fit?

Find out from the user or the code before building anything:

| fits | does not fit (suggest something else) |
|---|---|
| table-like data with a stable primary key | free-form documents, word processing |
| people edit records one at a time, also at the same time | heavy calculation between fields, spreadsheet formulas |
| hundreds to hundreds of thousands of rows, search, filter, sort | analytics, reports, charts (FormCraft draws none) |
| child rows (order lines, price breaks), references to other tables | multi-step approval chains and workflows |
| an image or an attached file (zip, csv, pdf …) per record | public anonymous forms (FormCraft expects signed-in users) |
| fast keyboard entry (stock, parts lists, measurement logs) | offline mobile field collection |

Ask at least:
- where the data lives,
- who edits it and how many at once,
- how users sign in,
- whether tables (attachments) or columns (version, writer) may be added to an existing database.

## 2. Pick a path

```
data in PostgreSQL?  ── yes → A: server/postgres.mjs as is
        │ no
backend can be JavaScript (Node)?  ── yes → B: copy server/memory-core.js, replace the stores
        │ no
C: implement the HTTP API of contract.md in your language
```

Every path ends with the same check, the conformance test (section 4).

### A. PostgreSQL

1. Schemas from the database, into a folder of your own:
   ```sh
   PGHOST=… PGUSER=… PGDATABASE=… PGPASSWORD=… PGSSLMODE=require \
     node tools/schema-from-db.mjs --schema <schema> --table <table> [--table …] --context <shared key column> --out my-schemas
   ```
   The generator infers types, required, limits, options, references and child rows (same key + one more column).
   Finish the schema by hand or on the form's Schema tab. Labels may become `{ "en": …, "fi": … }`.
   - Image table: same key as the parent, bytea `data` and `thumb` (see `tools/attachments.sql`).
   - File table: the same without `thumb`. Add `"types"` to the schema.
2. Configuration (environment): `FC_DATABASE_URL` (or `PG*` variables), `FC_PG_SCHEMA`, `FC_CONTEXT` (default for new
   records), `FC_PG_WHO_SETTING` (session setting your triggers read the writer from; unset = not set),
   `FC_PG_VERSION_COLUMN` (default `version`), `FC_SCHEMAS=my-schemas`.
3. Good to have in the database (not required):
   - a version column a trigger increments (`_version`, shown with conflicts),
   - writer and timestamp columns,
   - a history table.
   FormCraft writes only the form's fields. Triggers do the rest.
4. **Try a copy first.** Never run `--write` against production data.
5. Schema changes: a new column needs a new field in the schema (regenerate or add by hand). Dropping columns is not
   handled: remove the field from the schema first.

### B. Other storage in JavaScript

Copy `server/memory-core.js`. It implements the whole contract in memory and is loaded with the data files by
`server/memory.mjs` (Node) and by the sandbox worker (browser).

1. Its structure: one state per form `{ s: schema, records: Map, tables, attachments: Map, list }`.
   Replace the **three stores** with calls to your system and keep the shapes of the answers and the errors:
   - `records`: `keyText → { values, version, who }`; `keyText` is the JSON of the key column values in `source.key` order.
     `version` starts at 1 when seeding and grows on each write; `who` is stored for your history, never read back.
   - `attachments`: `` `${field}|${keyText}` `` → `{ data, mime, thumb, width, height, sha, name, kind }`.
   - `tables`: lookup copies of referenced tables (the data file's `tables`), used by `reference` display, `search` and
     `fetch` when the referenced table is not another form.
   - `list` is a derived cache of list rows (with `_search`); it is never stored. Clear it for **all** forms after every save.
2. Search, filter and sort: `src/lib/query.js` gives them ready (see contract.md, "query"). With many rows, translate the
   conditions into your own query language as `server/postgres.mjs` does into SQL.
3. The heart of a save is the field-level comparison (`same`) and all or nothing. Without transactions, check everything
   first, write after - as `memory-core.js` does. Drop an upload only after the write succeeded.
4. Schemas: the generator when the source has a PostgreSQL database, otherwise by hand (`src/metaschema.json` lists the
   field properties). `source.key` is required.
5. SQLite notes: `node:sqlite` needs `node --experimental-sqlite` on Node 22; booleans come back as 0/1 - convert to
   `true`/`false`; keep the form's values as JSON per record if columns do not matter to you.

### C. Your own language

Implement the HTTP + SSE API of [contract.md](contract.md).
- Build the app for HTTP: `npm run build` (HTTP is the default transport).
- Serve `dist/` from the same origin as `/api/`. The app calls relative paths `api/…`.
- Or speak the WebSocket protocol (contract.md) and build with `VITE_FC_TRANSPORT=ws`.

## 3. Transport and sign-in

| | command | sign-in |
|---|---|---|
| development | `npm run dev` (memory backend; `FC_BACKEND=server/postgres.mjs npm run dev` for the database) | none |
| standalone | `npm run build` and `node server/http.mjs --backend <backend.mjs> --dist dist [--ws]` | **none: put a reverse proxy with sign-in (e.g. an OIDC proxy) in front.** The writer is then the name the browser sends; pass the signed-in user to the backend (`save(form, body, who)`) if history matters. |
| sandbox | `npm run build:sandbox`, serve `dist-sandbox/` as static files | none; the data stays in the visitor's browser (IndexedDB) |

Permissions at your gateway:
- Readers: `query`, `position`, `record`, `search`, `fetch`, `attachment`, events and presence.
- Editors also: `save` and `upload`.

Handy by hand (note `-g`, so curl does not glob `{}`):

```sh
curl -sg 'http://127.0.0.1:5191/api/query?form=part&limit=2&sort=[{"field":"mpn","dir":1}]'
curl -sg 'http://127.0.0.1:5191/api/record?form=part&key={"org":"demo","id":"P0001"}'
```

## 4. Check with the conformance test

```sh
node server/http.mjs --backend <backend.mjs> --port 5191          # or your own server
node tools/conformance.mjs --base http://127.0.0.1:5191/ --form <form>                  # read
node tools/conformance.mjs --base http://127.0.0.1:5191/ --form <form> --write          # against a copy
node tools/conformance.mjs --base http://127.0.0.1:5191/ --form <form> --write --create  # + new records (they stay)
```

It covers:
- the list shape, paging, search, filters and sort (empties last),
- position, record (attachments under the field name), reference search and fetch (context, table restriction),
- input handling (quotes, `%_%`, unknown fields, wild numbers, path-like form names, extra key columns, foreign context),
- save, conflict (version unchanged when nothing is accepted), every key field immutable, SSE event,
- rows written and read back, chunked attachments and the content check,
- with `--create`: a new record, and a reference to another context's row refused.

Do not call the backend done before the test passes on every form - write mode tests rows and attachments only on forms
that have them. Then check persistence by hand: save, restart the backend, read back. Finally open two browser tabs:
conflicts and "X updated" show only that way.

## 5. Lessons (traps already stepped in)

- **A save must not be retried automatically**: the second try sees its own first save as a conflict. Reads may be.
- **Empty value**: a database may require `''`, not `null`, in a NOT NULL text column (`postgres.mjs` checks this). In
  comparisons `''` = `null` = missing.
- **A key column may be a reference on the form**: `_key` is always column values, the form value is a reference object
  that includes the context column. Form a new record's key from the column values; skip the context column on write.
- **References stay in their context**: check the referenced row's context on every save, new records included, and
  filter `search`/`fetch` by the server's context. The context comes from the server (`FC_CONTEXT` or the gateway's
  signed-in organisation), never from the client.
- **Inputs are data**: bind every value as a parameter, clamp numbers, escape `%` and `_` in LIKE, take identifiers only
  from the schema. `fetch` matches only the reference's key columns and returns only its columns.
- **Attachments in their own table**: a row history (`to_jsonb(old)`) would copy the image on every change.
- **1 MiB message limit** (WebSocket): attachments in 512 KiB chunks both ways. The thumbnail is made in the browser, so
  the server needs no image library.
- **Kind from content, not from the name or the browser's MIME**, and the extension must match the content (otherwise a
  downloaded file misleads).
- **Writer from the transport**: the browser's `who.name` cannot be trusted. Let your gateway set it.
- **SSE and HTTP/1.1**: the browser shares one event connection between its tabs (SharedWorker). If a backend opens
  per-record connections, six connections fill up and queries hang.
- **Plain http on a LAN**: `crypto.randomUUID` and `navigator.locks` need https. FormCraft does not use them. Do not add them.
- **`search` and `fetch` only for tables of reference fields**: otherwise the API could read any table.

## 6. When done

Write into the project's notes, and leave the user a command that shows the form:
- the chosen path,
- the backend file,
- the schemas,
- how sign-in is handled,
- the conformance result per form.
