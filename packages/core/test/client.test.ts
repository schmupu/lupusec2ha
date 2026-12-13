import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LupusecClient, Poller } from '../src/index.js';
import { startFakePanel, type FakePanel } from './fakepanel.js';

let panel: FakePanel;
let client: LupusecClient;
beforeEach(async () => {
  panel = await startFakePanel();
  client = new LupusecClient({ host: '127.0.0.1', port: panel.port, username: 'admin', password: 'secret', timeoutMs: 2000 });
});
afterEach(async () => {
  client.close();
  await panel.close();
});

describe('LupusecClient', () => {
  it('fetches a token once and sends it with later requests', async () => {
    await client.panelCond();
    await client.panelCond();
    const tokenCalls = panel.requests.filter(r => r.path === '/action/tokenGet');
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0].auth).toBe('Basic ' + Buffer.from('admin:secret').toString('base64'));
    expect(panel.requests.filter(r => r.path === '/action/panelCondGet').every(r => r.token === 'TOKEN123')).toBe(true);
  });

  it('never has more than one request in flight', async () => {
    await Promise.all([client.panelCond(), client.deviceRows(), client.panelCond(), client.deviceRows()]);
    expect(panel.maxConcurrent).toBe(1);
  });

  it('gets a new token and repeats the request after a 401', async () => {
    await client.panelCond();
    panel.unauthorized = 1;
    await expect(client.panelCond()).resolves.toBeTruthy();
    expect(panel.requests.filter(r => r.path === '/action/tokenGet')).toHaveLength(2);
  });

  it('gives up after a second 401', async () => {
    panel.unauthorized = 5;
    await expect(client.panelCond()).rejects.toThrow(/HTTP 401/);
  });

  it('lets a command overtake waiting polls', async () => {
    await client.panelCond(); // token fetched
    panel.requests.length = 0;
    const a = client.panelCond();
    const b = client.deviceRows();
    const c = client.post('/action/haExecutePost', { exec: 'a=1&z=1&sw=on&pd=' }, { priority: true });
    await Promise.all([a, b, c]);
    const order = panel.requests.filter(r => r.path !== '/action/tokenGet').map(r => r.path);
    expect(order[0]).toBe('/action/panelCondGet');
    expect(order[1]).toBe('/action/haExecutePost');
  });

  it('merges the three device lists', async () => {
    const rows = await client.deviceRows();
    expect(rows.map(r => r.id)).toEqual(['RF:025b2510', 'ZS:0eed01', 'NK:1ba3d1e4', 'RF:99', 'ZS:a61d01']);
  });

  it('reads an edit form', async () => {
    const form = await client.deviceEdit('RF:025b2510');
    expect(form).toMatchObject({ id: 'RF:025b2510', bypass: 1 });
  });

  it('rejects on HTTP errors', async () => {
    panel.failing = true;
    await expect(client.panelCond()).rejects.toThrow(/HTTP 500/);
  });
});

describe('Poller', () => {
  it('emits a snapshot with panel and devices', async () => {
    const poller = new Poller(client, { fastMs: 50, slowMs: 60_000, nukiDoorLinks: { 'NK:1ba3d1e4': 'RF:025b2510' } });
    const snap = await new Promise<any>(resolve => {
      poller.once('snapshot', resolve);
      poller.start();
    });
    poller.stop();
    expect(snap.panel.modes[2]).toBe(2);
    expect(snap.devices.size).toBe(5);
    // door contact is open and Nuki unlocked -> "open"
    expect(snap.devices.get('NK:1ba3d1e4').values.nuki_state).toBe(0);
    expect(poller.isOnline).toBe(true);
  });

  it('reads the fast data at most twice when several refreshes overlap', async () => {
    const poller = new Poller(client, { fastMs: 60_000 });
    poller.on('error', () => {});
    // the first starts a read, the others share one more read that starts after it
    await Promise.all([poller.refresh(), poller.refresh(), poller.refresh()]);
    expect(panel.requests.filter(r => r.path === '/action/panelCondGet')).toHaveLength(2);
  });

  it('a refresh without a read under way reads once', async () => {
    const poller = new Poller(client, { fastMs: 60_000 });
    poller.on('error', () => {});
    await poller.refresh();
    await poller.refresh();
    expect(panel.requests.filter(r => r.path === '/action/panelCondGet')).toHaveLength(2);
  });

  it('reads no edit forms of devices whose form is not used', async () => {
    const poller = new Poller(client, { fastMs: 30, slowMs: 30 });
    poller.start();
    await new Promise(r => setTimeout(r, 400));
    poller.stop();
    // only the thermostat's form is read (its temperature offset); the test panel has no thermostat
    expect(panel.requests.some(r => r.path === '/action/deviceEditGet')).toBe(false);
  });

  it('goes offline after repeated failures and recovers', async () => {
    const poller = new Poller(client, { fastMs: 20, offlineAfterFailures: 2, maxBackoffMs: 40 });
    poller.on('error', () => {});
    const events: boolean[] = [];
    poller.on('online', v => events.push(v));
    poller.start();
    await new Promise(r => setTimeout(r, 150));
    panel.failing = true;
    await new Promise(r => setTimeout(r, 300));
    panel.failing = false;
    client.invalidateToken();
    await new Promise(r => setTimeout(r, 300));
    poller.stop();
    expect(events).toEqual([true, false, true]);
  });
});
