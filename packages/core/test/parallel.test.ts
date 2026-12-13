import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ExpiredError, LupusecClient, Poller, normalizeDevice, runCommand, type Snapshot } from '../src/index.js';
import { startFakePanel, type FakePanel } from './fakepanel.js';
import * as f from './fixtures.js';

let panel: FakePanel;
let client: LupusecClient;
const make = (extra: Partial<ConstructorParameters<typeof LupusecClient>[0]> = {}): LupusecClient =>
  new LupusecClient({ host: '127.0.0.1', port: panel.port, username: 'admin', password: 'secret', timeoutMs: 2000, ...extra });
beforeEach(async () => {
  panel = await startFakePanel();
  client = make();
});
afterEach(async () => {
  client.close();
  await panel.close();
});
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

const nuki = normalizeDevice({ ...f.nukiUnlocked, area: 1, zone: 36 })!;
const plug = normalizeDevice({ id: 'RF:aa11', type: 24, name: 'Steckdose', area: 1, zone: 12, status: '{WEB_MSG_PSS_OFF}' })!;
const lamp = normalizeDevice({ ...f.hue, area: 1, zone: 25 })!;

describe('commands next to status requests', () => {
  it('a slow Nuki command holds up neither the status requests nor a light command', async () => {
    panel.delays['/action/nukiCmd'] = 600;
    await client.panelCond(); // token fetched
    const t = Date.now();
    const lock = runCommand(client, nuki, { kind: 'lock', action: 'lock' });
    await sleep(20);
    await runCommand(client, plug, { kind: 'power', on: true });
    const lightMs = Date.now() - t;
    await client.panelCond();
    await client.deviceRows();
    const readsMs = Date.now() - t;
    expect(await lock).toBe(true);
    expect(lightMs).toBeLessThan(300);
    expect(readsMs).toBeLessThan(400);
    expect(Date.now() - t).toBeGreaterThanOrEqual(590);
  });

  it('sends commands of different devices at the same time, commands of one device one after the other', async () => {
    panel.delays['/action/haExecutePost'] = 150;
    await client.panelCond();
    let t = Date.now();
    await Promise.all([runCommand(client, plug, { kind: 'power', on: true }), runCommand(client, lamp, { kind: 'power', on: true })]);
    expect(Date.now() - t).toBeLessThan(280);
    t = Date.now();
    await Promise.all([runCommand(client, plug, { kind: 'power', on: true }), runCommand(client, plug, { kind: 'power', on: false })]);
    expect(Date.now() - t).toBeGreaterThanOrEqual(290);
    const execs = panel.requests.filter(r => r.path === '/action/haExecutePost').slice(-2).map(r => /sw%3D(\w+)/.exec(r.body)?.[1]);
    expect(execs).toEqual(['on', 'off']);
  });

  it('never runs more commands at once than there are command connections', async () => {
    client.close();
    client = make({ commandConnections: 2 });
    panel.delays['/action/haExecutePost'] = 60;
    await client.panelCond();
    panel.maxConcurrent = 0;
    const devices = [11, 12, 13, 14, 15].map(z => normalizeDevice({ id: `RF:${z}`, type: 24, name: `S${z}`, area: 1, zone: z, status: '{WEB_MSG_PSS_OFF}' })!);
    await Promise.all(devices.map(d => runCommand(client, d, { kind: 'power', on: true })));
    expect(panel.maxConcurrent).toBe(2);
  });

  it('drops a command that waited too long instead of carrying it out late', async () => {
    panel.delays['/action/nukiCmd'] = 400;
    await client.panelCond();
    const first = runCommand(client, nuki, { kind: 'lock', action: 'lock' });
    await sleep(20);
    // the same lock: it has to wait for the first command, which takes longer than it may wait
    await expect(runCommand(client, nuki, { kind: 'lock', action: 'open' }, { maxWaitMs: 100 })).rejects.toBeInstanceOf(ExpiredError);
    expect(await first).toBe(true);
    await sleep(50);
    expect(panel.requests.filter(r => r.path === '/action/nukiCmd')).toHaveLength(1);
  });

  it('gives a Nuki command more time than other commands', async () => {
    client.close();
    client = make({ timeoutMs: 100 });
    panel.delays['/action/nukiCmd'] = 250;
    panel.delays['/action/haExecutePost'] = 250;
    await expect(runCommand(client, nuki, { kind: 'lock', action: 'lock' })).resolves.toBe(true);
    await expect(runCommand(client, plug, { kind: 'power', on: true })).rejects.toThrow(/timeout/);
  });

  it('stops repeating a Nuki command when its time is used up', async () => {
    panel.nukiFailures = 100;
    const ok = await runCommand(client, nuki, { kind: 'lock', action: 'lock' }, { nukiRetryMs: 40, nukiBudgetMs: 150 });
    expect(ok).toBe(false);
    const tries = panel.requests.filter(r => r.path === '/action/nukiCmd').length;
    expect(tries).toBeGreaterThan(1);
    expect(tries).toBeLessThan(6);
  });

  it('shares one token between status requests and commands', async () => {
    await Promise.all([client.panelCond(), runCommand(client, plug, { kind: 'power', on: true }), runCommand(client, lamp, { kind: 'power', on: true })]);
    expect(panel.requests.filter(r => r.path === '/action/tokenGet')).toHaveLength(1);
  });

  it('repeats a token request that the panel refused once', async () => {
    panel.tokenUnauthorized = 1;
    await expect(client.panelCond()).resolves.toBeTruthy();
    expect(panel.requests.filter(r => r.path === '/action/tokenGet')).toHaveLength(2);
    client.invalidateToken();
    panel.tokenUnauthorized = 2;
    await expect(client.panelCond()).rejects.toThrow(/HTTP 401/);
  });

  it('plans the temperature offset of a thermostat', async () => {
    const thermo = normalizeDevice(f.thermostat)!;
    await runCommand(client, thermo, { kind: 'thermoOffset', celsius: -1.4 });
    await runCommand(client, thermo, { kind: 'thermoOffset', celsius: 9 });
    const bodies = panel.requests.filter(r => r.path === '/action/deviceEditThermoPost').map(r => r.body);
    expect(bodies[0]).toContain('act=t_offset');
    expect(bodies[0]).toContain('thermo_offset=-15');
    expect(bodies[1]).toContain('thermo_offset=25');
  });
});

describe('Poller: answers of the panel that are no device list', () => {
  it('treats an answer without the device list as a failed poll, not as an empty system', async () => {
    const poller = new Poller(client, { fastMs: 30, offlineAfterFailures: 3, maxBackoffMs: 60 });
    const sizes: number[] = [];
    const errors: string[] = [];
    poller.on('snapshot', s => sizes.push(s.devices.size));
    poller.on('error', e => errors.push(e.message));
    poller.start();
    await sleep(150);
    const before = sizes.length;
    expect(sizes.at(-1)).toBeGreaterThan(0);
    panel.sensorList = () => ({ result: 0, message: 'busy' });
    await sleep(400);
    expect(sizes.length).toBe(before); // no snapshot without devices
    expect(errors.some(e => /no device list/.test(e))).toBe(true);
    expect(poller.isOnline).toBe(false);
    panel.sensorList = undefined;
    await sleep(250);
    poller.stop();
    expect(sizes.length).toBeGreaterThan(before);
    expect(poller.isOnline).toBe(true);
  });

  it('waits longer and longer while the panel does not answer', async () => {
    const poller = new Poller(client, { fastMs: 20, maxBackoffMs: 2000 });
    poller.on('error', () => {});
    poller.start();
    await sleep(100);
    panel.failing = true;
    await sleep(15); // let a cycle that is under way run into the failure
    panel.requests.length = 0;
    await sleep(700);
    poller.stop();
    // without the growing pause there would be about 25 tries in 700 ms (40, 80, 160, 320 ms: 4 or 5)
    const tries = panel.requests.filter(r => r.path === '/action/panelCondGet').length;
    expect(tries).toBeGreaterThanOrEqual(2);
    expect(tries).toBeLessThanOrEqual(7);
    // the first failing request ends the cycle
    expect(panel.requests.filter(r => r.path === '/action/deviceListGet')).toHaveLength(0);
  });
});

describe('Poller: slow loop', () => {
  // like the real panel: the offset is part of the edit form only
  const { thermo_offset, ...row } = f.thermostat;
  const thermostats = [1, 2, 3].map(n => ({ ...row, id: `ZS:t${n}`, area: 1, zone: 70 + n }));

  it('reads each thermostat form once per round, although the fast loop replaces the device list meanwhile', async () => {
    panel.sensorList = () => ({ senrows: [f.contactOpen, ...thermostats] });
    panel.delays['/action/deviceEditThermoGet'] = 60;
    const poller = new Poller(client, { fastMs: 20, slowMs: 60_000 });
    let last: Snapshot | undefined;
    poller.on('snapshot', s => (last = s));
    poller.start();
    await sleep(700);
    poller.stop();
    const forms = panel.requests.filter(r => r.path === '/action/deviceEditThermoGet').map(r => new URLSearchParams(r.body).get('id'));
    expect(forms).toEqual(['ZS:t1', 'ZS:t2', 'ZS:t3']);
    // the first round starts with the first device list, not one interval later
    expect([...last!.devices.values()].filter(d => d.type === 79).map(d => d.values.thermo_offset)).toEqual([-1.5, -1.5, -1.5]);
  });

  it('reports whether the Nuki bridge answers', async () => {
    const reach = async (url: string): Promise<unknown> => {
      panel.nukiUrl = url;
      const poller = new Poller(client, { fastMs: 20, slowMs: 60_000 });
      let last: Snapshot | undefined;
      poller.on('snapshot', s => (last = s));
      poller.on('error', () => {});
      poller.start();
      await sleep(300);
      poller.stop();
      return [...last!.devices.values()].find(d => d.type === 57)!.values.reachable;
    };
    expect(await reach(`http://127.0.0.1:${panel.port}`)).toBe(true);
    expect(await reach('127.0.0.1:1')).toBe(false);
    expect(await reach('')).toBeUndefined();
  });
});
