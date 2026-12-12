// SPDX-License-Identifier: Apache-2.0
// Presence: who else has this record open, and in which field. A heartbeat from the app ({type:'present', field})
// every few seconds, {type:'left'} when the page goes away; the transport carries it (http: between the tabs of one
// browser; ws and sandbox: to everyone on the same record). Field-level merging of others' saves is in App.svelte.
import * as transport from './transport/index.js';
import { FORM } from './api.js';

let current = null; // key text of the open record, null for a new one
export function selectRecord(key) { current = key ?? null; }

export const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// messages are copied into plain data: Svelte state proxies cannot be posted
const plain = (o) => JSON.parse(JSON.stringify(o));

/** Send {type:'present'|'left', who, field} for the open record. */
export function announce(msg) {
  transport.publish('presence', plain({ ...msg, form: FORM, key: current }));
}

/** Others' presence on the open record. Returns unsubscribe. */
export function listen(fn) {
  return transport.subscribe('presence', (v) => {
    if (!v || v.form !== FORM || v.key !== current || v.who?.id === me().id) return;
    fn({ type: v.type, who: v.who, field: v.field ?? null });
  });
}

// neutral names for anonymous tabs; a signed-in user's own name replaces them (setMe)
export const NAME_CHOICES = [['Otter', '#d97706'], ['Heron', '#2563eb'], ['Lynx', '#16a34a'], ['Moose', '#9333ea'], ['Puffin', '#db2777'], ['Wren', '#0891b2']];

/** This tab's identity {id, name, color}, kept for the session of the tab. */
export function me() {
  let m = null;
  try { m = JSON.parse(sessionStorage.getItem('fc-me') ?? 'null'); } catch { /* ignore */ }
  if (!m) {
    const [name, color] = NAME_CHOICES[Math.floor(Math.random() * NAME_CHOICES.length)];
    m = { id: Math.random().toString(36).slice(2, 8), name, color };
    try { sessionStorage.setItem('fc-me', JSON.stringify(m)); } catch { /* ignore */ }
  }
  return m;
}

/** Use the signed-in user's name (hello = {user, name}); the colour follows from the user id so it stays the same.
 *  Without hello, m is stored as is (the name picker). */
export function setMe(m, hello) {
  let next = { ...m };
  if (hello) {
    const id = hello.user ?? hello.name ?? m.name;
    let h = 0;
    for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    next = { ...m, name: hello.name || hello.user || m.name, color: NAME_CHOICES[h % NAME_CHOICES.length][1], user: hello.user };
  }
  try { sessionStorage.setItem('fc-me', JSON.stringify(next)); } catch { /* ignore */ }
  return next;
}
