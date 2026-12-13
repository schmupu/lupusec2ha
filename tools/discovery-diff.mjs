#!/usr/bin/env node
// Compares two files written by tools/discovery-snapshot.mjs (before, after) and reports everything that
// would change for Home Assistant. Exit code 1 if an existing entity is lost or changes its identity.
import { readFileSync } from 'node:fs';

const [a, b] = process.argv.slice(2, 4).map(f => JSON.parse(readFileSync(f, 'utf8')));
// What makes an entity the same entity for Home Assistant, and what it is controlled through.
const IDENTITY = ['platform', 'unique_id', 'name', 'device_class', 'state_topic', 'command_topic', 'entity_category', 'enabled_by_default', 'unit_of_measurement', 'state_class', 'options'];
let broken = 0;
const added = [];
const changed = new Map();
const note = (what, where) => changed.set(what, [...(changed.get(what) ?? []), where]);

for (const topic of Object.keys(a.configs)) {
  const before = a.configs[topic];
  const after = b.configs[topic];
  if (!after) { broken++; console.log(`LOST device ${topic}`); continue; }
  for (const k of ['identifiers', 'name', 'manufacturer', 'model', 'serial_number', 'hw_version', 'via_device']) {
    if (JSON.stringify(before.device[k]) !== JSON.stringify(after.device[k])) { broken++; console.log(`CHANGED device.${k} of ${topic}: ${JSON.stringify(before.device[k])} -> ${JSON.stringify(after.device[k])}`); }
  }
  for (const k of Object.keys(after.device)) if (!(k in before.device)) note(`device.${k} added`, topic);
  for (const [key, comp] of Object.entries(before.components)) {
    const now = after.components[key];
    if (!now) { broken++; console.log(`LOST entity ${comp.unique_id}`); continue; }
    for (const k of IDENTITY) {
      if (JSON.stringify(comp[k]) !== JSON.stringify(now[k])) { broken++; console.log(`CHANGED ${comp.unique_id}.${k}: ${JSON.stringify(comp[k])} -> ${JSON.stringify(now[k])}`); }
    }
    for (const k of new Set([...Object.keys(comp), ...Object.keys(now)])) {
      if (IDENTITY.includes(k) || JSON.stringify(comp[k]) === JSON.stringify(now[k])) continue;
      note(`${comp.platform}.${k}: ${JSON.stringify(comp[k])} -> ${JSON.stringify(now[k])}`.replace(new RegExp(key, 'g'), '<key>'), comp.unique_id);
    }
  }
  for (const [key, comp] of Object.entries(after.components)) if (!before.components[key]) added.push(`${comp.platform} ${comp.unique_id}${comp.enabled_by_default === false ? ' (disabled by default)' : ''}`);
}
const newDevices = Object.keys(b.configs).filter(t => !a.configs[t]);

let stateDiffs = 0;
for (const [topic, before] of Object.entries(a.states)) {
  const after = b.states[topic];
  if (typeof before !== 'object' || before === null) continue;
  for (const [k, v] of Object.entries(before)) {
    // measured values move between the two runs; everything else has to be the same
    if (typeof v === 'number' || after?.[k] === v) continue;
    stateDiffs++;
    console.log(`STATE ${topic} ${k}: ${JSON.stringify(v)} -> ${JSON.stringify(after?.[k])}`);
  }
}

const count = c => Object.values(c).reduce((n, d) => n + Object.keys(d.components).length, 0);
console.log(`before: ${Object.keys(a.configs).length} devices, ${count(a.configs)} entities; after: ${Object.keys(b.configs).length} devices, ${count(b.configs)} entities`);
console.log(`existing entities lost or changed in identity: ${broken}`);
console.log(`state values that differ (numbers left out): ${stateDiffs}`);
console.log(`new devices: ${newDevices.length}${newDevices.length ? ' ' + newDevices.join(', ') : ''}`);
console.log(`new entities: ${added.length}`);
const byKind = new Map();
for (const e of added) { const k = e.replace(/lupusec2ha_[a-z0-9]+_[A-Za-z0-9-]+?_(?=[a-z_]+( \(|$))/, '*_'); byKind.set(k, (byKind.get(k) ?? 0) + 1); }
for (const [k, n] of byKind) console.log(`  ${n} x ${k}`);
console.log('other differences in the discovery messages (entity kept as it is):');
for (const [what, where] of changed) console.log(`  ${where.length} x ${what}`);
process.exit(broken ? 1 : 0);
