// SPDX-License-Identifier: Apache-2.0
// One server-sent event stream for the whole browser, not one per tab. Browsers allow six HTTP/1.1 connections per
// server: with a stream per open tab the other tabs' requests queued behind them. SharedWorker also works on plain
// http (navigator.locks does not). The first tab sends the absolute events URL; changes go out on a BroadcastChannel.
const channel = new BroadcastChannel('formcraft-changes');
let source = null;
self.onconnect = (e) => {
  const port = e.ports[0];
  port.onmessage = (m) => {
    if (source || !m.data?.url) return;
    source = new EventSource(m.data.url);
    source.onmessage = (ev) => channel.postMessage(JSON.parse(ev.data));
  };
  port.start();
};
