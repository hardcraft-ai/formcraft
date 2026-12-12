#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Fictional demo data for the demo schemas (src/schemas/part.json, offer.json) → src/schemas/data/<form>.json.
// Everything is made up: makers, sellers and part numbers are fictional. Deterministic (fixed seed), so the files only
// change when this script changes.
//
//   node tools/demo-data.mjs [--out src/schemas/data]
//
// Data file shape (read by server/memory-core.js and the sandbox):
//   { example: <one record in form shape>, records: [ { _key, ...fields } ], tables: { <table>: [rows] } }
// `tables` are lookup copies of referenced tables, for backends that serve a form without the referenced form.
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values: o } = parseArgs({ options: { out: { type: 'string', default: new URL('../src/schemas/data', import.meta.url).pathname } } });

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));

const MAKERS = { Resistor: ['Brightline Passives', 'Acme Components'], Capacitor: ['Brightline Passives', 'Acme Components'],
  IC: ['Northfield Semi', 'Acme Components'], Connector: ['Keystone Connectors'], Inductor: ['Brightline Passives'] };
const SELLERS = ['parts-depot', 'bolt-and-board', 'chipyard'];
const LIFECYCLE = ['Active', 'Active', 'Active', 'Active', 'Active', 'Not Recommended for New Designs', 'Last Time Buy', 'Obsolete'];
const E12 = [1, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const SIZES = ['0402', '0603', '0805'];
const date = (d) => new Date(Date.UTC(2026, 0, 1) + d * 86400000).toISOString().slice(0, 10);

function eng(x, unit) {
  const e = Math.floor(Math.log10(x) / 3) * 3;
  const p = { '-12': 'p', '-9': 'n', '-6': 'µ', '-3': 'm', 0: '', 3: 'k', 6: 'M' }[e];
  return `${+(x / 10 ** e).toPrecision(3)} ${p}${unit}`;
}

function parts(org, share) {
  const out = [];
  let n = 1;
  const add = (p) => {
    const id = `P${String(n++).padStart(4, '0')}`;
    const lifecycle = pick(LIFECYCLE);
    out.push({
      _key: { org, id }, org, id, ...p, lifecycle,
      datasheet: `https://example.com/datasheets/${encodeURIComponent(p.mpn)}.pdf`,
      preferred: rnd() < 0.2, generic: p.category === 'Resistor' || p.category === 'Capacitor',
      added: date(int(0, 330)), rev: 1,
      ...(rnd() < 0.1 ? { note: pick(['Check stock before ordering', 'Used on the sensor board', 'Second source wanted']) } : {}),
      part_link: rnd() < 0.5 ? [{ n: 1, url: `https://example.com/parts/${encodeURIComponent(p.mpn)}` }] : [],
      alternate: [], part_rev: [{ rev: 1, at: date(int(0, 330)), what: 'Added' }],
    });
  };
  for (const d of [1, 2, 3, 4, 5]) for (const m of E12) {
    if (rnd() > share) continue;
    const r = m * 10 ** d, size = pick(SIZES);
    add({ mpn: `GR${size}-${String(+r.toPrecision(3)).replace('.', 'R')}-F`, maker: pick(MAKERS.Resistor), category: 'Resistor', package: size,
      description: `Resistor ${eng(r, 'Ω')} 1 % ${size}` });
  }
  for (const c of [10e-12, 22e-12, 100e-12, 1e-9, 10e-9, 100e-9, 1e-6, 4.7e-6, 10e-6, 22e-6]) {
    if (rnd() > share) continue;
    const size = pick(SIZES);
    add({ mpn: `GC${size}X7R${Math.round(c * 1e12)}K`, maker: pick(MAKERS.Capacitor), category: 'Capacitor', package: size,
      description: `Capacitor ${eng(c, 'F')} X7R ${size}` });
  }
  for (const [mpn, pkg, desc] of [['NF4810-48', 'LQFP-48', 'MCU 32-bit 128 KB flash, USB, CAN'], ['NF4820LP-32', 'QFN-32', 'MCU 32-bit low power 128 KB flash'],
    ['NFC220-8', 'SOIC-8', 'CAN transceiver 5 Mbit/s'], ['AR3305-5', 'SOT-23-5', 'LDO 3.3 V 300 mA'], ['AR3356-6', 'DFN-6', 'LDO 3.3 V 500 mA'],
    ['NFL460-8', 'VSSOP-8', 'I²C level shifter'], ['NF5902-56', 'QFN-56', 'MCU dual core, 264 KB RAM'], ['AR3310-3', 'SOT-223', 'LDO 3.3 V 1 A']]) {
    if (rnd() > share + 0.3) continue;
    add({ mpn, maker: mpn.startsWith('AR') ? 'Acme Components' : 'Northfield Semi', category: 'IC', package: pkg, description: desc });
  }
  for (const pins of [2, 3, 4, 6, 8]) {
    add({ mpn: `IC-XH${pins}-V`, maker: 'Keystone Connectors', category: 'Connector', package: 'THT', description: `Connector ${pins}-pin 2.5 mm vertical` });
    if (rnd() < share) add({ mpn: `IC-PH${pins}-H`, maker: 'Keystone Connectors', category: 'Connector', package: 'SMD', description: `Connector ${pins}-pin 2.0 mm horizontal` });
  }
  for (const l of [1e-6, 2.2e-6, 4.7e-6, 10e-6, 22e-6]) {
    if (rnd() > share) continue;
    add({ mpn: `GL4020-${Math.round(l * 1e7)}`, maker: 'Brightline Passives', category: 'Inductor', package: '4020', description: `Inductor ${eng(l, 'H')} shielded 4020` });
  }
  // a few alternates between parts of the same category
  for (const p of out) if (rnd() < 0.08) {
    const q = pick(out.filter((x) => x.category === p.category && x !== p));
    if (q) p.alternate.push({ mpn: q.mpn, kind: pick(['drop-in', 'functional', 'pin-compatible']), note: 'Same function' });
  }
  return out;
}

function offers(parts) {
  const out = [];
  for (const p of parts) {
    const sellers = SELLERS.filter(() => rnd() < 0.55);
    let rank = 1;
    for (const seller of sellers) {
      const base = p.category === 'IC' ? 0.5 + rnd() * 6 : p.category === 'Connector' ? 0.1 + rnd() * 0.6 : 0.002 + rnd() * 0.08;
      const code = `${seller.slice(0, 2).toUpperCase()}-${p.mpn}`;
      const breaks = [1, 10, 100, 1000].map((qty, i) => ({ qty, price: +(base * (1 - i * 0.18)).toPrecision(4) }));
      out.push({
        _key: { org: p.org, part: p.id, seller, code }, org: p.org, part: { org: p.org, id: p.id }, seller, code, rank: rank++,
        url: `https://example.com/${seller}/${encodeURIComponent(p.mpn)}`, currency: 'EUR', moq: pick([1, 1, 10, 100]),
        stock: int(0, 20000), packaging: pick(['Cut Tape', 'Reel', 'Tray', 'Bulk']), lead_days: int(5, 120), lifecycle: p.lifecycle,
        basic: rnd() < 0.3, not_normally_stocked: rnd() < 0.05, seen: date(int(300, 345)), offer_break: breaks,
      });
    }
  }
  return out;
}

const all = [...parts('demo', 0.6), ...parts('lab', 0.3)];
const off = offers(all);
const lookup = all.map(({ org, id, mpn, maker, description }) => ({ org, id, mpn, maker, description }));
mkdirSync(o.out, { recursive: true });
const write = (name, d) => writeFileSync(path.join(o.out, `${name}.json`), JSON.stringify(d) + '\n');
write('part', { example: all[0], records: all, tables: {} });
write('offer', { example: off[0], records: off, tables: { part: lookup } });
console.log(`demo data: ${all.length} parts, ${off.length} offers → ${o.out}`);
