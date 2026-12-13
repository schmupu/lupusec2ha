#!/usr/bin/env node
// Reads the panel with the built daemon of this checkout and writes what it would publish
// (discovery and state messages) to a JSON file, without touching an MQTT broker.
// Two such files, made by two versions, show with tools/discovery-diff.mjs whether an update
// keeps the existing Home Assistant entities.
//
//   LUPUSEC_HOST=... LUPUSEC_PASSWORD=... [LUPUSEC_HTTPS=true] [CONTROLS=...] [L2H_ROOT=../old-checkout] node tools/discovery-snapshot.mjs out.json
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// L2H_ROOT: another checkout (for example the previous version) whose build is to be used.
const root = resolve(process.env.L2H_ROOT ?? new URL('..', import.meta.url).pathname);
const load = p => import(pathToFileURL(resolve(root, p)).href);
const core = await load('packages/core/dist/index.js');
const { Publisher } = await load('packages/daemon/dist/publisher.js');
const { loadConfig } = await load('packages/daemon/dist/config.js');
const commands = await load('packages/daemon/dist/commands.js');

const cfg = loadConfig({ ...process.env, MQTT_URL: 'mqtt://unused' });
const client = new core.LupusecClient({ ...cfg.lupusec });
const poller = new core.Poller(client, { fastMs: 1000, nukiDoorLinks: cfg.nukiDoorLinks });
const out = { configs: {}, states: {} };
const topics = { baseTopic: 'lupusec2ha', discoveryPrefix: 'homeassistant', instance: cfg.instance, version: 'snapshot', panelUrl: client.url };
const publisher = new Publisher(
  { publish: (topic, payload) => void ((topic.endsWith('/config') ? out.configs : out.states)[topic] = payload) },
  topics, cfg.exposeDiagnostics, new Set(cfg.controls),
);
const times = commands.SwitchOnTimes ? new commands.SwitchOnTimes() : undefined;
let snapshots = 0;
const errors = [];
poller.on('snapshot', s => { snapshots++; void publisher.handle(times ? times.apply(s) : s); });
poller.on('error', e => errors.push(e.message));
poller.start();
const seconds = Number(process.env.SNAPSHOT_SECONDS ?? 8);
await new Promise(r => setTimeout(r, seconds * 1000));
poller.stop();
client.close();
for (const k of Object.keys(out.configs)) out.configs[k] = out.configs[k] === '' ? null : JSON.parse(out.configs[k]);
for (const k of Object.keys(out.states)) { try { out.states[k] = JSON.parse(out.states[k]); } catch { /* status topic */ } }
writeFileSync(process.argv[2] ?? 'snapshot.json', JSON.stringify(out, null, 1));
console.log(`${client.url ?? cfg.lupusec.host}: ${snapshots} polls in ${seconds} s, ${Object.keys(out.configs).length} devices, ${Object.values(out.configs).reduce((n, c) => n + Object.keys(c?.components ?? {}).length, 0)} entities, ${errors.length} errors${errors.length ? ': ' + [...new Set(errors)].join('; ') : ''}`);
process.exit(0);
