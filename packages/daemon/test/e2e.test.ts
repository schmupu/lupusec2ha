// The built daemon (dist/main.js) against a real MQTT broker and the fake panel: checks the wiring in main.ts,
// which the other tests do not reach. Needs the build (`npm run build`); without it the test is skipped.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as net from 'node:net';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakePanel, type FakePanel } from '../../core/test/fakepanel.js';
import * as f from '../../core/test/fixtures.js';

const main = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

describe.skipIf(!existsSync(main))('daemon end to end', () => {
  let panel: FakePanel;
  let server: net.Server;
  let broker: Awaited<ReturnType<typeof Aedes.createBroker>>;
  let client: mqtt.MqttClient;
  let daemon: ChildProcess;
  let log = '';
  const seen: { topic: string; payload: string; retain: boolean }[] = [];
  const last = (topic: string): string | undefined => seen.filter(m => m.topic === topic).at(-1)?.payload;
  const state = (id: string): any => JSON.parse(last(`lupusec2ha/test/${id}/state`) ?? '{}');
  const until = async (ok: () => boolean, ms = 4000): Promise<void> => {
    for (const end = Date.now() + ms; Date.now() < end && !ok(); ) await sleep(20);
    if (!ok()) throw new Error(`timeout; daemon log:\n${log}`);
  };

  beforeAll(async () => {
    panel = await startFakePanel();
    panel.sensorList = () => ({
      senrows: [
        { ...f.contactClosed, alarm_status: '' },
        { ...f.nukiUnlocked, area: 1, zone: 36 },
        { id: 'RF:aa11', type: 24, name: 'Steckdose', area: 1, zone: 12, status: '{WEB_MSG_PSS_OFF}' },
        (({ thermo_offset, ...row }) => ({ ...row, area: 1, zone: 14 }))(f.thermostat),
      ],
    });
    broker = await Aedes.createBroker();
    server = net.createServer(broker.handle);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const url = `mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`;
    client = await mqtt.connectAsync(url);
    // left over from an "earlier run": a switch-on time, a command (retained by mistake), and a device that no longer exists
    await client.publishAsync('lupusec2ha/test/1-012-24/cmd/power', 'ON', { retain: true });
    await client.publishAsync('lupusec2ha/test/1-012-24/state', JSON.stringify({ relay: 'OFF', pd: 30 }), { retain: true });
    await client.publishAsync('homeassistant/device/lupusec2ha_test_9-999-04/config', JSON.stringify({ components: { contact: { state_topic: 'lupusec2ha/test/9-999-04/state' } } }), { retain: true });
    client.on('message', (topic, payload, packet) => seen.push({ topic, payload: payload.toString(), retain: packet.retain }));
    await client.subscribeAsync(['lupusec2ha/test/#', 'homeassistant/#']);
    daemon = spawn(process.execPath, [main], {
      env: {
        PATH: process.env.PATH, LUPUSEC_HOST: '127.0.0.1', LUPUSEC_PORT: String(panel.port), LUPUSEC_PASSWORD: 'secret', MQTT_URL: url, INSTANCE: 'test',
        CONTROLS: 'switch,light,climate,lock,alarm', LOG_LEVEL: 'debug', ALARM_CODE: '4711',
      },
    });
    daemon.stdout!.on('data', d => (log += d));
    daemon.stderr!.on('data', d => (log += d));
  }, 20_000);

  afterAll(async () => {
    daemon?.kill('SIGKILL');
    await client?.endAsync(true);
    await new Promise<void>(r => broker.close(() => r()));
    await new Promise<void>(r => server.close(() => r()));
    await panel?.close();
  });

  it('announces the devices and goes online', async () => {
    await until(() => last('lupusec2ha/test/status') === 'online' && state('1-014-79').offset !== undefined);
    const cfg = JSON.parse(last('homeassistant/device/lupusec2ha_test_1-012-24/config')!);
    expect(Object.keys(cfg.components)).toEqual(['relay', 'pd']);
    expect(cfg.device.configuration_url).toBe(`http://127.0.0.1:${panel.port}`);
    expect(cfg.availability).toEqual([{ topic: 'lupusec2ha/test/status' }]);
    // the thermostat's offset comes from its edit form, read right after the first device list
    expect(state('1-014-79')).toMatchObject({ climate: 'heat', offset: -1.5 });
    const alarm = JSON.parse(last('homeassistant/device/lupusec2ha_test_panel/config')!).components.arm1;
    expect(alarm).toMatchObject({ code: 'REMOTE_CODE', code_arm_required: true, code_disarm_required: true });
  });

  it('takes over the switch-on time of the earlier run, ignores its retained command, and sends the time with "on"', async () => {
    await until(() => state('1-012-24').pd === 30);
    // the retained command of the earlier run was not carried out
    expect(panel.requests.some(r => r.path === '/action/haExecutePost')).toBe(false);
    await client.publishAsync('lupusec2ha/test/1-012-24/cmd/power', 'ON');
    await until(() => panel.requests.some(r => r.path === '/action/haExecutePost'));
    expect(decodeURIComponent(panel.requests.find(r => r.path === '/action/haExecutePost')!.body)).toBe('exec=a=1&z=12&sw=on&pd=:1800');
    await client.publishAsync('lupusec2ha/test/1-012-24/cmd/pd', '0');
    await until(() => state('1-012-24').pd === 0);
  });

  it('shows the lock moving, then the result', async () => {
    panel.delays['/action/nukiCmd'] = 300;
    const from = seen.length;
    await client.publishAsync('lupusec2ha/test/1-036-57/cmd/lock', 'LOCK');
    await until(() => state('1-036-57').door_lock === 'LOCKED');
    const shown = seen.slice(from).filter(m => m.topic === 'lupusec2ha/test/1-036-57/state').map(m => JSON.parse(m.payload).door_lock);
    expect(shown).toEqual(['LOCKING', 'LOCKED']);
  });

  it('asks for the alarm code at every change', async () => {
    const posts = (): number => panel.requests.filter(r => r.path === '/action/panelCondPost').length;
    await client.publishAsync('lupusec2ha/test/panel/cmd/arm1', 'ARM_AWAY');
    await client.publishAsync('lupusec2ha/test/panel/cmd/arm1', JSON.stringify({ action: 'ARM_AWAY', code: '0000' }));
    await sleep(300);
    expect(posts()).toBe(0);
    await client.publishAsync('lupusec2ha/test/panel/cmd/arm1', JSON.stringify({ action: 'ARM_AWAY', code: '4711' }));
    await until(() => posts() === 1);
    expect(log).not.toContain('4711');
  });

  it('keeps a device whose list is missing for a moment and clears what an earlier run left behind', async () => {
    const cfg = 'homeassistant/device/lupusec2ha_test_1-006-04/config';
    const good = panel.sensorList!;
    panel.sensorList = () => ({ result: 0, message: 'busy' });
    await sleep(2500);
    panel.sensorList = good;
    await until(() => last('lupusec2ha/test/status') === 'online', 8000);
    expect(seen.filter(m => m.topic === cfg).every(m => m.payload !== '')).toBe(true);
    // ten seconds after the first poll the leftovers nobody claimed are removed
    await until(() => last('homeassistant/device/lupusec2ha_test_9-999-04/config') === '', 12_000);
    expect(last(cfg)).not.toBe('');
  }, 30_000);

  it('goes offline on shutdown', async () => {
    daemon.kill('SIGTERM');
    await until(() => last('lupusec2ha/test/status') === 'offline');
    expect(log).toContain('Shutting down');
  });
});
