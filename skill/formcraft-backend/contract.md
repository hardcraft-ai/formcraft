# FormCraft backend contract

This is what the FormCraft browser app expects from a backend. The contract is the same on every transport:

| transport | file | when |
|---|---|---|
| HTTP + SSE | `server/http.mjs` (also inside the Vite dev server, `tools/dev-api.js`) | development; standalone behind your own gateway |
| WebSocket | `server/ws.mjs` (`server/http.mjs --ws`) | one connection per tab, presence across machines; behind your own gateway |
| sandbox | `src/lib/transport/sandboxWorker.js` | the browser runs `server/memory-core.js` itself; demos, tests, no server |
| your own | – | implement the HTTP API below in any language |

When the backend is a JavaScript module, the transports are ready. The module exports:

```js
export const ROUTES = ['query', 'position', 'record', 'search', 'fetch', 'attachment', 'upload'];
export async function query(route, params) { … }   // read routes + upload; throws → { error }
export async function save(form, body, who) { … }  // returns { error } instead of throwing
export const translateError = (e) => e.message;    // error text for the user (optional)
export const close = () => {};                     // (optional)
```

Params come as text over HTTP (objects as JSON text, numbers as strings) and as objects over WebSocket and the sandbox.
Accept both: `typeof v === 'string' ? JSON.parse(v) : v`. Templates: `server/memory-core.js` (memory, no database) and
`server/postgres.mjs` (PostgreSQL).

## Schema

A form is a JSON schema `src/schemas/<form>.json` (or the folder in `FC_SCHEMAS`). The browser gets it at build time and
the backend reads the same file. `src/metaschema.json` lists every property of a field; it is itself a FormCraft form.

```json
{ "name": "part", "title": { "en": "Part", "fi": "Osa" },
  "source": { "table": "part", "key": ["org", "id"], "context": "org", "system": ["version", "changed", "who"] },
  "sections": [ { "title": "Details", "fields": [ { "name": "mpn", "label": "MPN", "type": "text", "required": true } ] } ] }
```

- `title`, `label`, `help` and section titles are a string or `{ "en": …, "fi": … }`. Option values are plain strings.
- `source.key` is the record's primary key as columns. `_key` is always an object of these columns with column values,
  e.g. `{ "org": "demo", "id": "P0001" }`, also when a key column is a reference on the form.
- `source.context` is a shared key column (organisation, tenant). It is not on the form; a new record gets it from the
  server's setting (`FC_CONTEXT`, or your gateway's signed-in organisation) - never from the request.
- `source.system` lists columns the backend keeps (version, change time, writer). They are not on the form.

### Field values in form shape

| type | value | on the list (query) |
|---|---|---|
| `text`, `textarea`, `link`, `select`, `buttons` | string | same |
| `number`, `quantity` | number (a quantity in base units, e.g. 4700, not "4k7") | same |
| `date` | `"2026-12-13"` | same |
| `toggle` | `true` / `false` | same |
| `reference` | object of the referenced table's columns. `reference.map` = { own column: referenced column }, the value is { referenced column: value }, e.g. `{ "org": "demo", "id": "P0001" }`. **It includes the context column**; on write, skip that column (the record's own context is used) | display text from the `reference.display` template, e.g. `"P0001  NW32F072-48"` |
| `rows` | array of objects of the `columns` fields (child table: `source.key` = the parent's key, `rowKey` = the row's extra key) | not listed |
| `image` | `{ sha, mime, width, height, bytes, name }` | not listed |
| `file` | `{ sha, mime, kind, bytes, name }`; allowed kinds in `types` (`src/lib/fileKinds.js`), `max` in MB | not listed |

An empty value is `undefined` or `null`, both in answers and in comparisons. `""` counts as empty, and so does a key whose
value is `null` inside an object.

## Routes

Every request carries `form` = the schema name. HTTP: `GET /api/<route>?form=…&…`. Errors come back as
`{ "error": "text for the user" }`, with status 400 for queries and 409 for a save. On the WebSocket an error is
`{ ok: false, error: { code, message } }`, except that a failed save is a normal answer `{ ok: true, value: { error } }`.

### query: a page of the table

`{ search, filter, sort, offset = 0, limit = 50 (≤ 20000) }` → `{ rows: [{ _key, field: value… }], matched, total }`

- A row holds the list fields only: no `rows`, `image` or `file` fields, and a reference as display text.
- `matched` counts the rows that pass the conditions, `total` the whole table. When `total ≤ 3000` the browser fetches
  the whole table at once (`limit` 20000) and filters locally; otherwise it pages and leaves search and filters to the
  backend. Both must give the same result, defined by `src/lib/query.js`.
- `search`: words separated by spaces. Each word must be found in some list field (case does not matter, part of a word is enough).
- `filter`: `{ field: condition }`, where the condition is one of:
  - `{ contains: "x" }`
  - `{ min, max }` (inclusive)
  - `{ values: ["a", ""] }` (`""` = empty)
  - `{ is: true|false }`
  - `{ empty: true|false }`
- `sort`: `[{ field, dir: 1 | -1 }]`. Empties are last in both directions. Ties are broken by the primary key (or another
  stable order). The collation may follow the backend's own comparison.

A backend that fetches its rows itself can use `src/lib/query.js` as is:

```js
import { run, searchText } from '../src/lib/query.js';
const names = listFields.map((k) => k.name);
for (const r of rows) r._search = searchText(r, names);       // once per row; keep with the cached list
const result = run(rows, { search, filter, sort });            // filter + sort, then slice offset/limit
```

### position: place of a row

`{ key, search, filter, sort }` → `{ position }`: the index in the same query, or -1. It keeps the form's previous and
next buttons inside the table's result.

### record: one record in form shape

`{ key }` → `{ _key, _version, field: value… }` or `null`.

`_version` is the row version (grows on every save that writes) or `null`. Child rows, attachment descriptors and the
context are included. **An attachment descriptor sits under the field's name**: for the field `image` of the demo part
form it is `record.image`.

### search and fetch: choosing a reference

- `search { table, q, limit = 50 (≤ 200) }` → `{ rows, matched }`: rows of the referenced table with the columns
  `reference.key` + `reference.columns`. Each word must hit some column; for a single word an exact hit comes first.
- `fetch { table, key }` → the referenced row or `null`: matched on the reference's `key` columns only (other columns in
  `key` are ignored), answering with the `key` + `columns` columns only.
- `table` must be the table of some reference field of the form: no other table may be read through these routes.
- Both see only rows of the server's context, when the reference's `map` includes the context column.

### save: field-level optimistic locking

```
{ key | null, changes: { field: new }, base: { field: value the user saw }, who: { id, name, color } }
→ { accepted: { field: value after the save }, conflicts: { field: current value }, key, version, created }
```

1. `key` = null means a new record: the key is formed from the changes + the server's context (a `context` in the body is ignored). If the key exists already, the answer is `{ error }`.
2. For each changed field the backend checks that its current value still equals `base[field]`. The comparison is
   normalised: empties = null, object key order does not matter, empty row cells are dropped.
   - Same: the change is accepted.
   - Changed: the change is refused and the current value is returned in `conflicts`. Other fields are still saved.
3. When nothing is accepted on a saved record, nothing is written: the version and the writer stay as they were.
4. The accepted changes are written at once, all or nothing. Any error (a required value missing, a key field change on a
   saved record, a database check, an attachment that is not valid, a reference to another context's row) returns
   `{ error }` and changes nothing. Without transactions: check everything first, then write (as `memory-core.js` does).
5. Every key field is immutable on a saved record, whether it is a plain field or a reference (compare the key columns
   the value maps to).
6. A reference must point to a row of the record's own context, for new records too.
7. A `rows` field is replaced as a whole.
8. `accepted` returns the values as `record` would now give them. For attachments: the descriptor, not the upload.
9. The writer: store `formcraft:<name>` in your history or `who` column. Take the name from the transport's signed-in
   user when there is one (the `who` argument of `save`); otherwise `body.who.name`, which comes from the browser and
   cannot be trusted.

**A save is never retried automatically.** A second try would see its own first save as a conflict. Reads may be retried.

### Attachments: upload and attachment

Images and files travel in chunks, so that one message stays under 1 MiB (the WebSocket frame limit):

- `upload { upload, part, parts, data }` → `{ received }`:
  - `upload` is an id the browser draws (16–64 characters `[0-9a-f-]`).
  - `data` is base64, at most 512 KiB raw. `part` counts from 0 to `parts - 1`.
  - The chunks wait in the backend's memory for the save; they expire in 15 minutes and have a total limit (200 MB).
  - The upload is dropped once the save that uses it has been written.
  - This is a write: allow it to editors only.
- As a save change, an image is `{ upload, name, width, height, thumb }` (`thumb` is the browser's ≤ 320 px thumbnail as
  base64) and a file `{ upload, name }`; other keys the browser sends (`mime`, `bytes`, `kind`, `thumbMime`) are hints and are ignored; `null` deletes the attachment.
- The backend decides the kind from the content (`detect()` in `src/lib/fileKinds.js`) and does not trust the browser's
  MIME type. For a file the name's extension must match the content.
  - Image: JPEG, PNG, WebP or GIF, at most 25 MB.
  - File: only the schema's `types`, at most `max` MB (≤ 100).
- `attachment { key, field, variant: thumb|full, offset }` → `{ mime, data, offset, bytes, done }` or `null`.
  - `thumb` returns the thumbnail. Without one it returns the original when that is ≤ 512 KiB, otherwise `{ needFull: true, bytes }`.
  - `full` returns a 512 KiB chunk from `offset`. The browser goes on until `done`.
  - The same route serves a file field (always `full`).
- An attachment belongs in a table of its own, not on the record's row: a row history would copy it on every change.

An upload, step by step:

```sh
B=http://127.0.0.1:5191/api
curl -s -X POST "$B/upload?form=part" -H 'content-type: application/json' \
  -d '{"upload":"0123456789abcdef0123","part":0,"parts":1,"data":"iVBORw0KGgo="}'
# → {"received":1}
curl -s -X POST "$B/save?form=part" -H 'content-type: application/json' \
  -d '{"key":{"org":"demo","id":"P0001"},"changes":{"image":{"upload":"0123456789abcdef0123","name":"a.png"}},"base":{"image":null},"who":{"id":"me","name":"Me"}}'
# → {"accepted":{"image":{"sha":"…","mime":"image/png",…}},"conflicts":{},…}
curl -sg "$B/attachment?form=part&key={\"org\":\"demo\",\"id\":\"P0001\"}&field=image&variant=full"
```

(`-g` keeps curl from reading `{}` in the URL as a glob.)

## Changes to others

A successful save (not of a new record, and only when something was accepted) goes out to the others:

```
{ type: 'change', form, key, fields: accepted, who, version }
```

- HTTP: SSE `GET /api/events`.
  - Without `key` the subscriber gets every change, `form` and `key` included. The browser opens one such connection for
    all its tabs (SharedWorker), because HTTP/1.1 allows only six connections per server.
  - `?form&key&who` narrows the subscription to one record, without one's own changes.
  - Send a comment line `: beat` every 25 seconds.
- WebSocket: `{ type: 'ind', channel: 'change', value }` to every connection except the writer's.
- Presence (who is on which field): `{ type: 'present' | 'left', form, key, who, field }` on the `presence` channel. Over
  WebSocket the client publishes `{ type: 'pub', channel: 'presence', value }` and the server passes it on; over HTTP
  presence stays between the tabs of one browser (BroadcastChannel).

The browser drops events with its own `who.id`.

## Security

- **Parameters are always bound.** Values from the client (search words, filter values, keys, limits, offsets) go to
  the database as bound parameters, never as SQL text. Numbers are clamped integers (`limit` 1–20000, `search` limit
  1–200, `offset` ≥ 0); anything else falls back to the default. LIKE patterns escape the user's `%`, `_` and `\`.
- **Identifiers only from the schema, quoted.** Table and column names come from the schema files, never from a request;
  unknown filter and sort fields are ignored; a form name must match `^[a-z_][a-z0-9_]*$`.
- **`fetch` and `search` read only reference tables**, match on the reference's key columns and return only its columns.
- **The context comes from the server**, never from the client body.
- **No authentication in the bundled servers** (`server/http.mjs`, `server/ws.mjs`): put them behind a gateway that
  signs users in, authorises each route (readers: read routes; editors: also `save` and `upload`) and passes the
  signed-in user as the writer.
- `node tools/conformance.mjs` includes input tests: quotes and semicolons, `%_%`, unknown fields, wild numbers,
  path-like form names, extra key columns on `fetch`, a foreign context on a save.

## WebSocket protocol

One JSON message per text frame, at most 1 MiB:

```
client → { id, type: 'req', route, params }          route 'save' takes { form, key, changes, base, who }
server → { id, type: 'res', ok: true, value }
server → { id, type: 'res', ok: false, error: { code: 'route' | 'failed' | 'format', message } }
server → { type: 'ind', channel: 'change' | 'presence', value }
client → { type: 'pub', channel: 'presence', value }
```

`id` is chosen by the client and echoed back. The client reconnects with a growing delay; requests pending when the
connection drops fail with code `timeout` (reads may be retried, saves are not).

## Data files and seeding

The memory backend and the sandbox read `<schemas>/data/<form>.json`:

```json
{ "example": { … one record … }, "records": [ { "_key": { … }, "field": … } ], "tables": { "<table>": [ rows ] } }
```

- `records` are in form shape with `_key`; references as key objects, rows as arrays.
- `tables` are lookup copies of referenced tables (columns `reference.key` + `reference.columns`), for when the
  referenced table is not itself a form of the backend.
- `tools/demo-data.mjs` writes the demo; `tools/schema-from-db.mjs` writes schema + data from PostgreSQL.
- Seeding a backend of your own: read these files once into your store when it is empty; `_version` starts at 1.
- A conformance run with `--write` against your own store: start from a fresh seed (delete the database file and seed again).

## Test

```sh
node tools/conformance.mjs --base http://127.0.0.1:5191/ --form <form>                    # read
node tools/conformance.mjs --base http://127.0.0.1:5191/ --form <form> --write            # + save, conflict, SSE, keys, rows, attachments
node tools/conformance.mjs --base http://127.0.0.1:5191/ --form <form> --write --create   # + new records (they stay: there is no delete route)
node tools/conformance.mjs --self                                                         # the memory backend, every form
```

`--write` changes the first record of the query and restores it. It leaves attachments alone when the record already has
one. Run it only against a copy or the memory backend. Write mode covers rows and attachments only on forms that have
them: run it on every form. Persistence across a restart is not covered: save, restart your backend, read back.
