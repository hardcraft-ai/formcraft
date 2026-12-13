#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// FormCraft HTTP transport: any backend (skill/formcraft-backend/contract.md) as an HTTP + SSE API, optionally with the
// generic WebSocket transport (--ws, server/ws.mjs) on the same port. Used by the Vite dev server (tools/dev-api.js) and
// as a standalone server that also serves the built app:
//
//   node server/http.mjs [--backend server/memory.mjs] [--port 5191] [--host 127.0.0.1] [--dist dist] [--ws]
//                        [--user-header X-Remote-User --trust 10.0.0.5,127.0.0.1]
//
// NO AUTHENTICATION of its own: anyone who reaches the port can read and write. Run it on localhost, or behind your own
// gateway that authenticates users and authorises each route. With --user-header the gateway tells who the user is:
// the header is believed only from the --trust addresses (default this machine), every API call without it is refused
// (401), saves are written as that user (not the name the browser sends) and GET /api/user answers { user, name }.
//
//   GET  /api/<route>?form=…&…          → backend.query(route, params)      (objects as JSON text)
//   POST /api/save?form=…  { key|null, changes, base, who, context }  → backend.save(); the change goes to others as SSE
//   POST /api/<route>?form=…  { … }     → backend.query(route, { ...query string, ...body })   (upload)
//   GET  /api/events[?form=…&key=…&who=…] → SSE: other users' saves (without key: all saves, form and key included)
//   GET  /api/user                       → { user, name } from the gateway's header, or null
// Errors: { error } with status 400 (query) or 409 (save).
import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createHub, saveAndPublish } from './hub.mjs';

export { createHub, saveAndPublish };

// ::ffff:10.0.0.5 → 10.0.0.5
const address = (req) => String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '');

/** Request handler. userHeader: header naming the signed-in user, believed only from the trust addresses. */
export function httpHandler(backend, hub = createHub(), { userHeader = null, trust = ['127.0.0.1', '::1'] } = {}) {
  const translate = backend.translateError ?? ((e) => e.message);
  const header = userHeader?.toLowerCase();
  const userOf = (req) => {
    if (!header || !trust.includes(address(req))) return null;
    const u = String(req.headers[header] ?? '').trim();
    return u || null;
  };
  const json = (res, status, v) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify(v ?? null));
  };
  async function readBody(req) {
    let t = '';
    for await (const chunk of req) t += chunk;
    return JSON.parse(t || '{}');
  }

  // req.url with or without the /api prefix (Vite mounts the middleware at /api/)
  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const route = url.pathname.replace(/^\/(api\/)?/, '');
    const p = Object.fromEntries(url.searchParams);
    const user = userOf(req);
    if (header && !user) return json(res, 401, { error: 'not signed in' });
    if (route === 'user') return json(res, 200, user ? { user, name: user } : null);
    if (route === 'events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': open\n\n');
      const beat = setInterval(() => res.write(': beat\n\n'), 25000);
      const key = p.key != null ? JSON.stringify(JSON.parse(p.key)) : null;
      const off = hub.subscribe((channel, v, except) => {
        if (channel !== 'change') return;
        if (key != null && (v.form !== p.form || JSON.stringify(v.key) !== key || (p.who && except === p.who))) return;
        res.write(`data: ${JSON.stringify(v)}\n\n`);
      });
      req.on('close', () => { clearInterval(beat); off(); });
      return;
    }
    const start = performance.now();
    let result, status = 200;
    try {
      if (route === 'save' && req.method === 'POST') {
        const body = await readBody(req);
        // behind a gateway the writer is the signed-in user; the browser's id and colour stay for presence and the flash
        if (user) body.who = { ...(body.who ?? {}), name: user, user };
        result = await saveAndPublish(backend, hub, p.form, body, user ?? undefined);
        if (result.error) status = 409;
      } else if (req.method === 'POST') result = await backend.query(route, { ...p, ...(await readBody(req)) });
      else result = await backend.query(route, p);
    } catch (e) { status = 400; result = { error: translate(e) }; }
    if (result && typeof result === 'object' && !Array.isArray(result)) result.ms = +(performance.now() - start).toFixed(1);
    json(res, status, result);
  }
  handle.hub = hub;
  return handle;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

/** Standalone server: API, optional WebSocket, optional built app. Returns the http.Server. */
export async function startServer({ backend, port = 5191, host = '127.0.0.1', dist, ws = false, userHeader = null, trust }) {
  if (ws && userHeader) throw new Error('--user-header is for the HTTP transport; put your gateway in front of --ws instead');
  const api = httpHandler(backend, undefined, { userHeader, ...(trust ? { trust } : {}) });
  const root = dist && path.resolve(dist);
  const server = http.createServer(async (req, res) => {
    if (req.url.startsWith('/api/')) return api(req, res);
    if (!root) { res.statusCode = 404; return res.end(); }
    // built app; unknown paths → index.html
    const file = path.join(root, path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    const target = file.startsWith(root) && path.extname(file) ? file : path.join(root, 'index.html');
    try {
      const body = await readFile(target);
      res.setHeader('content-type', TYPES[path.extname(target)] ?? 'application/octet-stream');
      res.end(body);
    } catch { res.statusCode = 404; res.end(); }
  });
  if (ws) (await import('./ws.mjs')).attachWebSocket(server, backend, api.hub);
  await new Promise((ok) => server.listen(port, host, ok));
  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values: o } = parseArgs({ options: {
    backend: { type: 'string', default: process.env.FC_BACKEND ?? new URL('./memory.mjs', import.meta.url).pathname },
    port: { type: 'string', default: '5191' },
    host: { type: 'string', default: '127.0.0.1' },
    dist: { type: 'string' },
    ws: { type: 'boolean', default: false },
    'user-header': { type: 'string' },
    trust: { type: 'string' },
  } });
  const backend = await import(path.resolve(o.backend));
  const trust = o.trust?.split(',').map((x) => x.trim()).filter(Boolean);
  const server = await startServer({ backend, port: +o.port, host: o.host, dist: o.dist, ws: o.ws, userHeader: o['user-header'], trust });
  console.log(`formcraft: http://${o.host}:${server.address().port}/ backend ${o.backend}${o.ws ? ', websocket /ws' : ''}${o.dist ? `, app ${o.dist}` : ''}`
    + (o['user-header'] ? `, user from ${o['user-header']} (trusted ${(trust ?? ['127.0.0.1', '::1']).join(', ')})` : ''));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { backend.close?.(); process.exit(0); });
}
