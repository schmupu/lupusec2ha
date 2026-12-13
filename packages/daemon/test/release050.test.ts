import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { LupusecClient, normalizeDevice, normalizePanel, type Command, type Snapshot } from '@lupusec2ha/core';
import { CommandHandler, SwitchOnTimes, type HandlerOptions } from '../src/commands.js';
import { optionsToEnv } from '../src/addon.js';
import { buildDiscovery, buildState } from '../src/discovery.js';
import { Expectations } from '../src/expectations.js';
import { specsFor, type Control } from '../src/mapping.js';
import { startFakePanel, type FakePanel } from '../../core/test/fakepanel.js';
import * as f from '../../core/test/fixtures.js';

const topics = { baseTopic: 'lupusec2ha', discoveryPrefix: 'homeassistant', instance: 'lupusec', version: 'x', panelUrl: 'https://192.168.1.20' };
const ALL = new Set<Control>(['switch', 'light', 'cover', 'climate', 'lock', 'alarm', 'remote']);
const plug = normalizeDevice({ id: 'RF:aa11', type: 24, name: 'Steckdose', area: 1, zone: 12, status: '{WEB_MSG_PSS_OFF}' })!;
const hue = normalizeDevice({ ...f.hue, area: 1, zone: 25 })!;
const thermo = normalizeDevice({ ...f.thermostat, thermo_offset: 0 })!;
const nuki = normalizeDevice({ ...f.nukiUnlocked, area: 1, zone: 36 })!;
const contact = normalizeDevice(f.contactClosed)!;
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

let panel: FakePanel;
let client: LupusecClient;
afterEach(async () => {
  client?.close();
  await panel?.close();
});

const setup = async (extra: Partial<HandlerOptions> = {}) => {
  panel = await startFakePanel();
  client = new LupusecClient({ host: '127.0.0.1', port: panel.port, username: 'a', password: 'b' });
  const snap: Snapshot = { panel: normalizePanel(f.panelCond), devices: new Map([plug, hue, thermo, nuki, contact].map(d => [d.id, d])), timestamp: 0 };
  const expectations = new Expectations();
  const switchOnTimes = new SwitchOnTimes();
  const after: Command[] = [];
  const handler = new CommandHandler(client, topics, () => snap, { controls: ALL, expectations, switchOnTimes, afterCommand: c => after.push(c), ...extra });
  const view = (): Snapshot => expectations.apply(switchOnTimes.apply(snap));
  const lockState = (): unknown => {
    const d = view().devices.get(nuki.id)!;
    return buildState(d, specsFor(d, false, ALL)).door_lock;
  };
  return { handler, view, lockState, after, switchOnTimes, posts: () => panel.requests.filter(r => r.method === 'POST') };
};

describe('lock states', () => {
  const cmd = 'lupusec2ha/lupusec/NK_1ba3d1e4/cmd/lock';

  it('shows locking while the lock moves and locked when the panel has answered', async () => {
    const { handler, lockState } = await setup();
    panel.delays['/action/nukiCmd'] = 150;
    expect(lockState()).toBe('UNLOCKED');
    const done = handler.handle(cmd, 'LOCK');
    await sleep(50);
    expect(lockState()).toBe('LOCKING');
    await done;
    // the panel still reports "unlocked" for a while: the result of the command is shown meanwhile
    expect(lockState()).toBe('LOCKED');
  });

  it('shows unlocking, also while the door is opened, and after opening what the panel reports', async () => {
    const { handler, lockState } = await setup();
    panel.delays['/action/nukiCmd'] = 100;
    let done = handler.handle(cmd, 'UNLOCK');
    await sleep(30);
    expect(lockState()).toBe('UNLOCKING');
    await done;
    expect(lockState()).toBe('UNLOCKED');
    done = handler.handle(cmd, 'OPEN');
    await sleep(30);
    expect(lockState()).toBe('UNLOCKING');
    await done;
    expect(lockState()).toBe('UNLOCKED');
  });

  it('goes back to the state of the panel when the lock does not confirm', async () => {
    const { handler, lockState } = await setup({ run: { nukiRetries: 2, nukiRetryMs: 10 } });
    panel.nukiFailures = 5;
    await handler.handle(cmd, 'LOCK');
    expect(lockState()).toBe('UNLOCKED');
  });

  it('keeps the newer command on display when two follow each other', async () => {
    const { handler, lockState } = await setup();
    panel.delays['/action/nukiCmd'] = 120;
    const first = handler.handle(cmd, 'LOCK');
    await sleep(20);
    const second = handler.handle(cmd, 'UNLOCK');
    await first;
    expect(lockState()).toBe('UNLOCKING');
    await second;
    expect(lockState()).toBe('UNLOCKED');
    expect(panel.requests.filter(r => r.path === '/action/nukiCmd').map(r => new URLSearchParams(r.body).get('action'))).toEqual(['2', '1']);
  });

  it('announces a lock that knows the moving states by their Home Assistant names', async () => {
    await setup();
    const lock: any = (buildDiscovery(topics, nuki, specsFor(nuki, false, ALL)).components as any).door_lock;
    expect(lock).toMatchObject({ platform: 'lock', payload_lock: 'LOCK', payload_unlock: 'UNLOCK', payload_open: 'OPEN' });
    // LOCKING, UNLOCKING and OPEN are Home Assistant's own default state payloads
    expect(lock.state_locking).toBeUndefined();
  });
});

describe('switch-on time', () => {
  it('is a number entity kept by the daemon and goes with the next "on"', async () => {
    const { handler, view, posts, switchOnTimes } = await setup();
    const shown = (): any => {
      const d = view().devices.get(plug.id)!;
      return { specs: specsFor(d, false, ALL), state: buildState(d, specsFor(d, false, ALL)) };
    };
    expect(shown().state).toEqual({ relay: 'OFF', pd: 0 });
    const number: any = (buildDiscovery(topics, view().devices.get(plug.id)!, shown().specs).components as any).pd;
    expect(number).toMatchObject({ platform: 'number', min: 0, max: 180, entity_category: 'config', unit_of_measurement: 'min', command_topic: 'lupusec2ha/lupusec/RF_aa11/cmd/pd' });

    await handler.handle('lupusec2ha/lupusec/RF_aa11/cmd/pd', '30');
    expect(posts()).toHaveLength(0); // nothing is sent to the panel yet
    expect(shown().state.pd).toBe(30);
    await handler.handle('lupusec2ha/lupusec/RF_aa11/cmd/power', 'ON');
    await handler.handle('lupusec2ha/lupusec/RF_aa11/cmd/power', 'OFF');
    const execs = posts().map(r => decodeURIComponent(r.body));
    expect(execs[0]).toBe('exec=a=1&z=12&sw=on&pd=:1800');
    expect(execs[1]).toBe('exec=a=1&z=12&sw=off&pd=');

    await handler.handle('lupusec2ha/lupusec/RF_aa11/cmd/pd', '0');
    expect(switchOnTimes.get('RF_aa11')).toBe(0);
    for (const bad of ['-1', '181', 'abc', '']) await handler.handle('lupusec2ha/lupusec/RF_aa11/cmd/pd', bad);
    expect(switchOnTimes.get('RF_aa11')).toBe(0);
    // a device that cannot be timed
    await handler.handle('lupusec2ha/lupusec/NK_1ba3d1e4/cmd/pd', '5');
    expect(switchOnTimes.get('NK_1ba3d1e4')).toBe(0);
  });

  it('survives a restart through the retained state, unless it was set anew', () => {
    const store = new SwitchOnTimes();
    store.restore('RF_aa11', 45);
    store.restore('RF_bb22', 0);
    store.restore('RF_cc33', 999);
    expect([store.get('RF_aa11'), store.get('RF_bb22'), store.get('RF_cc33')]).toEqual([45, 0, 0]);
    store.set('RF_dd44', 10);
    store.restore('RF_dd44', 60);
    expect(store.get('RF_dd44')).toBe(10);
  });

  it('applies to colours of a light too', async () => {
    const { handler, posts } = await setup();
    await handler.handle('lupusec2ha/lupusec/ZS_2a4f01/cmd/pd', '2');
    await handler.handle('lupusec2ha/lupusec/ZS_2a4f01/cmd/colortemp', '2200');
    expect(decodeURIComponent(posts()[0]!.body)).toContain('hue=-1,-1,500,-1,-1&pd=:120');
  });
});

describe('thermostat offset', () => {
  it('is a number entity; the command is read back from the edit form', async () => {
    const { handler, view, posts, after } = await setup();
    const specs = specsFor(thermo, false, ALL);
    const number: any = (buildDiscovery(topics, thermo, specs).components as any).offset;
    expect(number).toMatchObject({ platform: 'number', min: -2.5, max: 2.5, step: 0.5, entity_category: 'config' });
    expect(buildState(thermo, specs).offset).toBe(0);
    await handler.handle('lupusec2ha/lupusec/ZS_ba0e01/cmd/offset', '-1.5');
    expect(posts()[0]!.body).toContain('thermo_offset=-15');
    expect(after.map(c => c.kind)).toEqual(['thermoOffset']);
    const d = view().devices.get(thermo.id)!;
    expect(buildState(d, specsFor(d, false, ALL)).offset).toBe(-1.5);
  });
});

describe('discovery', () => {
  it('links every device to the web interface of the panel', () => {
    expect((buildDiscovery(topics, contact, specsFor(contact, true)).device as any).configuration_url).toBe('https://192.168.1.20');
    expect((buildDiscovery({ ...topics, panelUrl: undefined }, contact, specsFor(contact, true)).device as any).configuration_url).toBeUndefined();
  });

  it('does not change the unique ids and names of the existing entities', () => {
    const c: any = buildDiscovery(topics, contact, specsFor(contact, true)).components;
    expect(c.contact).toMatchObject({ unique_id: 'lupusec2ha_lupusec_RF_025b2510_contact', name: 'Contact', platform: 'binary_sensor' });
    expect(c.alarm_type).toMatchObject({ platform: 'sensor', entity_category: 'diagnostic', enabled_by_default: false });
  });
});

describe('client address', () => {
  it('names the scheme and leaves out the standard port', () => {
    const url = (o: object): string => new LupusecClient({ host: '192.168.1.20', username: 'a', password: 'b', ...o }).url;
    expect(url({})).toBe('http://192.168.1.20');
    expect(url({ https: true })).toBe('https://192.168.1.20');
    expect(url({ https: true, port: 8443 })).toBe('https://192.168.1.20:8443');
  });
});

describe('add-on options', () => {
  it('uses port 443 when HTTPS is switched on and the port was left at 80', () => {
    expect(optionsToEnv({ lupusec_https: true, lupusec_port: 80 }).LUPUSEC_PORT).toBe('443');
    expect(optionsToEnv({ lupusec_https: true, lupusec_port: 8443 }).LUPUSEC_PORT).toBe('8443');
    expect(optionsToEnv({ lupusec_https: false, lupusec_port: 80 }).LUPUSEC_PORT).toBe('80');
  });

  it('ignores the options of earlier versions that no longer exist', () => {
    const env = optionsToEnv({ exec_mode: 'debounce', exec_delay_ms: 300 } as never);
    expect(Object.keys(env).filter(k => k.startsWith('EXEC'))).toEqual([]);
  });
});

describe('version', () => {
  it('is the same everywhere', () => {
    const root = new URL('../../../', import.meta.url);
    const read = (p: string): string => readFileSync(new URL(p, root), 'utf8');
    const version = JSON.parse(read('package.json')).version as string;
    expect(JSON.parse(read('packages/core/package.json')).version).toBe(version);
    const daemon = JSON.parse(read('packages/daemon/package.json'));
    expect(daemon.version).toBe(version);
    expect(daemon.dependencies['@lupusec2ha/core']).toBe(version);
    expect(read('addon/lupusec2ha/config.yaml')).toMatch(new RegExp(`^version: "${version.replace(/\./g, '\\.')}"$`, 'm'));
    expect(read('packages/daemon/src/main.ts')).toContain(`const VERSION = '${version}';`);
    expect(read('addon/lupusec2ha/CHANGELOG.md')).toContain(`## ${version}`);
  });
});
