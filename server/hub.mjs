// SPDX-License-Identifier: Apache-2.0
// Shared by the HTTP and WebSocket transports: change and presence fan-out, save + publish.
/** Fan-out of change and presence messages to every transport (SSE, WebSocket). */
export function createHub() {
  const listeners = new Set();
  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    publish(channel, value, except) { for (const f of listeners) f(channel, value, except); },
  };
}

/** Runs a save and publishes the change; shared by HTTP and WebSocket. */
export async function saveAndPublish(backend, hub, form, body, who) {
  const result = await backend.save(form, body, who);
  if (!result.error && Object.keys(result.accepted ?? {}).length && !result.created)
    hub.publish('change', { type: 'change', form, key: result.key, fields: result.accepted, who: body.who, version: result.version }, body.who?.id);
  return result;
}
