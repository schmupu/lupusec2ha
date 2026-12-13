#!/usr/bin/env node
// Switches one device on and off with the built daemon core while the status polling runs, and prints the timing.
//   LUPUSEC_HOST=... LUPUSEC_PASSWORD=... [LUPUSEC_HTTPS=true] node tools/live-check.mjs <serial number shown in Home Assistant, e.g. 1-049-74>
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const core = await import(pathToFileURL(resolve(root, 'packages/core/dist/index.js')).href);
const { loadConfig } = await import(pathToFileURL(resolve(root, 'packages/daemon/dist/config.js')).href);
const cfg = loadConfig({ ...process.env, MQTT_URL: 'mqtt://unused' });
const client = new core.LupusecClient({ ...cfg.lupusec });
const poller = new core.Poller(client, { fastMs: 1000 });
const want = process.argv[2];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let last;
const polls = [];
poller.on('snapshot', s => { last = s; polls.push(Date.now()); });
poller.on('error', e => console.log('poll error:', e.message));
poller.start();
await sleep(2500);
const device = last?.devices.get(want);
if (!device) { console.log(`no device ${want}`); process.exit(1); }
const shown = () => { const d = last.devices.get(want); return `${d.values.status_ex ? 'on' : 'off'}${d.values.level === undefined ? '' : ' ' + d.values.level + ' %'}`; };
console.log(`${client.url}: ${last.devices.size} devices, "${device.name}" is ${shown()}`);
for (const on of [true, false]) {
  const t = Date.now();
  await core.runCommand(client, device, { kind: 'power', on });
  const took = Date.now() - t;
  const during = polls.filter(p => p >= t && p <= t + took).length;
  await poller.refresh();
  console.log(`power ${on ? 'on' : 'off'}: ${took} ms, status polls finished meanwhile: ${during}, panel reports: ${shown()}`);
  await sleep(2500);
}
// two commands for the same device at once: they have to run one after the other
const t = Date.now();
await Promise.all([core.runCommand(client, device, { kind: 'power', on: true }), core.runCommand(client, device, { kind: 'power', on: false })]);
await poller.refresh();
console.log(`on and off sent together: ${Date.now() - t} ms, panel reports: ${shown()}`);
poller.stop();
client.close();
process.exit(0);
