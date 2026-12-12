// SPDX-License-Identifier: Apache-2.0
// FormCraft generic WebSocket transport: a small RFC 6455 server (no dependencies) speaking the FormCraft JSON protocol.
//
//   client → { id, type: 'req', route, params }        server → { id, type: 'res', ok: true, value }
//                                                                  { id, type: 'res', ok: false, error: { code, message } }
//   server → { type: 'ind', channel: 'change'|'presence', value }   (pushed to every connection)
//   client → { type: 'pub', channel: 'presence', value }           (rebroadcast to the other connections)
// route 'save' takes params { form, key|null, changes, base, who, context }; other routes are the backend's query routes.
// Error codes: 'route' (unknown route), 'failed' (backend error), 'format' (bad message).
//
// NO AUTHENTICATION: put it behind your own gateway that authenticates users and authorises each route, and that sets
// `who` from the session instead of trusting the client.
import { createHash } from 'node:crypto';
import { saveAndPublish } from './hub.mjs';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 1 << 20; // 1 MiB: an upload chunk (512 KiB as base64) fits
const PING_EVERY = 30_000;

function frame(opcode, payload) {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len])
    : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 255])
    : (() => { const h = Buffer.alloc(10); h[0] = 0x80 | opcode; h[1] = 127; h.writeBigUInt64BE(BigInt(len), 2); return h; })();
  return Buffer.concat([head, payload]);
}

/** One connection: frame parser, ping, close. onText(string) gets complete text messages. */
function connection(socket, onText, onClose) {
  let buf = Buffer.alloc(0), parts = [], partsLen = 0, alive = true, closed = false;
  const send = (opcode, payload = Buffer.alloc(0)) => { if (!closed) socket.write(frame(opcode, payload)); };
  const close = (code = 1000) => {
    if (closed) return;
    const p = Buffer.alloc(2); p.writeUInt16BE(code);
    send(8, p);
    closed = true;
    socket.end();
  };
  const timer = setInterval(() => { if (!alive) return socket.destroy(); alive = false; send(9); }, PING_EVERY);
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      const fin = buf[0] & 0x80, opcode = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; const big = buf.readBigUInt64BE(2); if (big > BigInt(MAX_MESSAGE)) return close(1009); len = Number(big); off = 10; }
      if (!masked) return close(1002); // clients must mask
      if (len > MAX_MESSAGE) return close(1009);
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buf = buf.subarray(off + 4 + len);
      if (opcode === 8) { close(1000); continue; }
      if (opcode === 9) { send(10, payload); continue; }
      if (opcode === 10) { alive = true; continue; }
      if (opcode === 2) return close(1003); // text only
      if (opcode === 1 || opcode === 0) {
        if (opcode === 1 && parts.length) return close(1002);
        parts.push(payload); partsLen += payload.length;
        if (partsLen > MAX_MESSAGE) return close(1009);
        if (fin) { const text = Buffer.concat(parts).toString('utf8'); parts = []; partsLen = 0; onText(text); }
        continue;
      }
      return close(1002);
    }
  });
  socket.on('close', () => { closed = true; clearInterval(timer); onClose(); });
  socket.on('error', () => socket.destroy());
  return { sendText: (s) => send(1, Buffer.from(s, 'utf8')), close };
}

/** Attaches the WebSocket transport at `path` to an http.Server. hub: createHub() from server/hub.mjs. */
export function attachWebSocket(server, backend, hub, { path = '/ws' } = {}) {
  const translate = backend.translateError ?? ((e) => e.message);
  const clients = new Set();
  hub.subscribe((channel, value, except) => {
    const msg = JSON.stringify({ type: 'ind', channel, value });
    for (const c of clients) if (c !== except && c.who !== except) c.conn.sendText(msg);
  });
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (new URL(req.url, 'http://x').pathname !== path || !key || req.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const accept = createHash('sha1').update(key + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const client = { who: null, conn: null };
    const reply = (m) => client.conn.sendText(JSON.stringify(m));
    client.conn = connection(socket, async (text) => {
      let m;
      try { m = JSON.parse(text); } catch { return reply({ type: 'res', ok: false, error: { code: 'format', message: 'not JSON' } }); }
      if (m?.type === 'pub' && m.channel === 'presence') {
        if (m.value?.who?.id) client.who = m.value.who.id;
        return hub.publish('presence', m.value, client);
      }
      if (m?.type !== 'req' || typeof m.route !== 'string') return reply({ id: m?.id, type: 'res', ok: false, error: { code: 'format', message: 'expected { id, type: "req", route, params }' } });
      const params = m.params ?? {};
      try {
        if (m.route === 'save') {
          if (params.who?.id) client.who = params.who.id;
          const r = await saveAndPublish(backend, hub, params.form, params);
          return reply({ id: m.id, type: 'res', ok: true, value: r });
        }
        if (!backend.ROUTES.includes(m.route)) return reply({ id: m.id, type: 'res', ok: false, error: { code: 'route', message: `no route ${m.route}` } });
        reply({ id: m.id, type: 'res', ok: true, value: await backend.query(m.route, params) });
      } catch (e) {
        reply({ id: m.id, type: 'res', ok: false, error: { code: 'failed', message: translate(e) } });
      }
    }, () => clients.delete(client));
    clients.add(client);
  });
}
