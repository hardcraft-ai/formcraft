// SPDX-License-Identifier: Apache-2.0
// The one place the app talks to a backend. Chosen at build time with VITE_FC_TRANSPORT:
//   http     REST + server-sent events (server/http.mjs, or your own server speaking the contract)  [default]
//   ws       one WebSocket with the generic req/res/ind protocol (server/http.mjs --ws, or your gateway)
//   sandbox  the memory backend running in the browser itself (SharedWorker + IndexedDB): no server at all
//   <path>   a transport module of your own with the same exports (tools/vite-config.js); NAME is then 'custom'
// Only the chosen module ends up in the bundle: the alias @fc-transport points at it (tools/vite-config.js).
export const NAME = import.meta.env?.VITE_FC_TRANSPORT || 'http';

let impl = null;
const load = () => (impl ??= import('@fc-transport'));

/** Call a backend route. Resolves to its value, throws Error(message). Save passes {retries: 1}: never retried. */
export async function call(route, params = {}, opts = {}) {
  return (await load()).call(route, params, { timeout: 10_000, retries: 2, ...opts });
}

/** Listen to 'change' (others' saves) or 'presence'. Returns unsubscribe. */
export function subscribe(channel, fn) {
  let off = null, gone = false;
  load().then((m) => { if (!gone) off = m.subscribe(channel, fn); });
  return () => { gone = true; off?.(); };
}

/** Send a presence message to the others. */
export function publish(channel, value) {
  load().then((m) => m.publish(channel, value));
}

/** Signed-in user {user, name} if the transport knows one, else null. */
export const user = async () => (await load()).user();

/** Sandbox only: forget everything stored in this browser and start over. */
export const resetSandbox = async () => (await load()).reset?.();
