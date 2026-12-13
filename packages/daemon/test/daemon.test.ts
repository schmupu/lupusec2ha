import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { LupusecClient, Poller, normalizeDevice, type Snapshot } from '@lupusec2ha/core';
import { loadConfig } from '../src/config.js';
import { buildDiscovery, buildState, configTopic, safeId, statusTopic, stateTopic } from '../src/discovery.js';
import { specsFor, panelAsDevice, panelSpecs } from '../src/mapping.js';
import { Publisher, type MqttLike } from '../src/publisher.js';
import * as f from '../../core/test/fixtures.js';
import { startFakePanel } from '../../core/test/fakepanel.js';
import { normalizePanel } from '@lupusec2ha/core';

const topics = { baseTopic: 'lupusec2ha', discoveryPrefix: 'homeassistant', instance: 'lupusec', version: '0.1.0' };

class FakeMqtt implements MqttLike {
  messages: { topic: string; payload: string; retain: boolean }[] = [];
  publish(topic: string, payload: string, opts: { retain: boolean }) {
    this.messages.push({ topic, payload, retain: opts.retain });
  }
  last(topic: string) {
    return [...this.messages].reverse().find(m => m.topic === topic);
  }
  count(topic: string) {
    return this.messages.filter(m => m.topic === topic).length;
  }
}

const snapshot = (...rows: Record<string, unknown>[]): Snapshot => ({
  panel: normalizePanel(f.panelCond),
  devices: new Map(rows.map(r => normalizeDevice(r)!).map(d => [d.id, d])),
  timestamp: 0,
});

describe('mapping', () => {
  it('maps a door contact to an opening sensor plus diagnostics', () => {
    const d = normalizeDevice(f.contactOpen)!;
    const keys = specsFor(d, true).map(s => s.key);
    expect(keys).toEqual(['contact', 'alarm', 'alarm_type', 'battery', 'tamper', 'connectivity', 'signal', 'condition']);
    expect(buildState(d, specsFor(d, true))).toMatchObject({ contact: 'ON', battery: 'OFF', tamper: 'OFF', connectivity: 'ON', signal: 9 });
  });

  it('omits diagnostics when disabled', () => {
    expect(specsFor(normalizeDevice(f.contactOpen)!, false).map(s => s.key)).toEqual(['contact', 'alarm']);
  });

  it('never exposes raw technical values', () => {
    const d = normalizeDevice(f.contactOpen)!;
    const names = specsFor(d, true).flatMap(s => [s.key, s.name.toLowerCase()]);
    for (const raw of ['zone', 'area', 'type', 'logmsg', 'status']) expect(names).not.toContain(raw);
  });

  it('maps room sensor, thermostat, power meter and nuki', () => {
    const state = (row: Record<string, unknown>) => {
      const d = normalizeDevice(row)!;
      return buildState(d, specsFor(d, false));
    };
    expect(state(f.roomSensor)).toMatchObject({ temperature: 20.52, humidity: 46, pressure: 1015.2, co2: 931 });
    expect(state(f.thermostat)).toMatchObject({ temperature: 18.25, setpoint: 18, valve: 5 });
    expect(state(f.powerMeter)).toMatchObject({ switch: 'ON', power: 12.5, energy: 3.25 });
    expect(state(f.nukiUnlocked)).toEqual({ lock: 'unlocked' });
  });

  it('maps sirens and smart switches to an alarm flag and the thermostat mode', () => {
    const siren = normalizeDevice({ sid: 'ZS:63', type: 23, name: 'Sirene', alarm_status: '', battery_ok: 1, rssi: '{WEB_MSG_STRONG} 9' })!;
    expect(buildState(siren, specsFor(siren, false))).toEqual({ alarm: 'OFF' });
    // the kind of alarm is a diagnostic value
    expect(buildState(siren, specsFor(siren, true))).toMatchObject({ alarm: 'OFF', alarm_type: 'none' });
    const ringing = normalizeDevice({ ...f.doorbell })!;
    expect(buildState(ringing, specsFor(ringing, true))).toMatchObject({ alarm: 'ON', alarm_type: 'doorbell' });
    const thermo = normalizeDevice(f.thermostat)!;
    expect(buildState(thermo, specsFor(thermo, false)).mode).toBe('manual');
  });

  it('gives unknown types only diagnostics', () => {
    const keys = specsFor(normalizeDevice(f.unknownType)!, true).map(s => s.key);
    expect(keys).toEqual(['battery', 'connectivity', 'signal']);
  });

  it('maps the control panel', () => {
    const p = panelAsDevice(normalizePanel(f.panelCond));
    const state = buildState(p, panelSpecs(p, true));
    expect(state).toMatchObject({ mode1: 'disarmed', mode2: 'home1', alarm1: 'OFF', alarm2: 'OFF', doors_open: 'OFF', battery: 'OFF', mains: 'OFF', gsm: 'OFF' });
  });
});

describe('discovery', () => {
  it('builds a device-based discovery message', () => {
    const d = normalizeDevice(f.contactClosed)!;
    const msg: any = buildDiscovery(topics, d, specsFor(d, true));
    expect(configTopic(topics, d.id)).toBe('homeassistant/device/lupusec2ha_lupusec_RF_025b2510/config');
    expect(msg.device).toMatchObject({ name: 'Haustür', model: 'Door/window contact', serial_number: 'RF:025b2510', via_device: 'lupusec2ha_lupusec_panel' });
    expect(msg.origin.name).toBe('lupusec2ha');
    expect(msg.components.contact.state_topic).toBe('lupusec2ha/lupusec/RF_025b2510/state');
    expect(msg.availability).toEqual([{ topic: 'lupusec2ha/lupusec/status' }]);
    expect(msg.components.contact).toMatchObject({ platform: 'binary_sensor', device_class: 'opening', unique_id: 'lupusec2ha_lupusec_RF_025b2510_contact', value_template: '{{ value_json.contact | default(none) }}' });
    expect(msg.components.signal).toMatchObject({ entity_category: 'diagnostic', enabled_by_default: false });
    expect(msg.components.battery.entity_category).toBe('diagnostic');
  });

  it('sanitises ids', () => {
    expect(safeId('RF:025b2510')).toBe('RF_025b2510');
  });
});

describe('Publisher', () => {
  it('publishes discovery and state retained, then only changes', async () => {
    const mq = new FakeMqtt();
    const pub = new Publisher(mq, topics, true);
    await pub.setOnline(true);
    await pub.handle(snapshot(f.contactClosed));
    const cfg = configTopic(topics, 'RF:025b2510');
    const st = stateTopic(topics, 'RF:025b2510');
    expect(mq.last(statusTopic(topics))!.payload).toBe('online');
    expect(mq.last(cfg)!.retain).toBe(true);
    expect(JSON.parse(mq.last(st)!.payload).contact).toBe('OFF');

    await pub.handle(snapshot(f.contactClosed));
    expect(mq.count(cfg)).toBe(1);
    expect(mq.count(st)).toBe(1);

    await pub.handle(snapshot(f.contactOpen));
    expect(mq.count(cfg)).toBe(1);
    expect(mq.count(st)).toBe(2);
    expect(JSON.parse(mq.last(st)!.payload).contact).toBe('ON');
  });

  it('re-sends discovery when the component set changes', async () => {
    const mq = new FakeMqtt();
    const pub = new Publisher(mq, topics, true);
    const { battery_ok, ...withoutBattery } = f.contactClosed;
    await pub.handle(snapshot(withoutBattery));
    await pub.handle(snapshot(f.contactClosed));
    expect(mq.count(configTopic(topics, 'RF:025b2510'))).toBe(2);
  });

  it('keeps an entity whose value is missing for a while instead of announcing the device anew', async () => {
    const mq = new FakeMqtt();
    const pub = new Publisher(mq, topics, true);
    await pub.handle(snapshot(f.contactClosed));
    const cfg = configTopic(topics, 'RF:025b2510');
    const st = stateTopic(topics, 'RF:025b2510');
    const { battery_ok, ...withoutBattery } = f.contactClosed;
    await pub.handle(snapshot(withoutBattery));
    // the device is not cleared (that would delete it in Home Assistant with all its settings) ...
    expect(mq.messages.filter(m => m.topic === cfg).map(m => m.payload)).toHaveLength(1);
    // ... the value is just left out, which the value template turns into "unknown"
    expect(JSON.parse(mq.last(st)!.payload).battery).toBeUndefined();
    expect(JSON.parse(mq.last(cfg)!.payload).components.battery.value_template).toContain('default(none)');
    await pub.handle(snapshot(f.contactClosed));
    expect(mq.count(cfg)).toBe(1);
    expect(JSON.parse(mq.last(st)!.payload).battery).toBe('OFF');
  });

  it('keeps the entities of an earlier run (retained discovery) as well', async () => {
    const mq = new FakeMqtt();
    const first = new Publisher(mq, topics, true);
    await first.handle(snapshot(f.contactClosed));
    const cfg = configTopic(topics, 'RF:025b2510');
    const pub = new Publisher(mq, topics, true);
    pub.learn(cfg, mq.last(cfg)!.payload);
    const { battery_ok, ...withoutBattery } = f.contactClosed;
    await pub.handle(snapshot(withoutBattery));
    expect(mq.messages.filter(m => m.topic === cfg).some(m => m.payload === '')).toBe(false);
    expect(Object.keys(JSON.parse(mq.last(cfg)!.payload).components)).toContain('battery');
  });

  it('clears the old discovery message when an entity no longer exists at all (a control was switched off)', async () => {
    const mq = new FakeMqtt();
    const plug = { id: 'RF:aa11', type: 24, name: 'Steckdose', area: 1, zone: 12, status: '{WEB_MSG_PSS_ON}' };
    const cfg = configTopic(topics, 'RF:aa11');
    await new Publisher(mq, topics, false, new Set(['switch'])).handle(snapshot(plug));
    const pub = new Publisher(mq, topics, false, new Set());
    pub.learn(cfg, mq.last(cfg)!.payload);
    mq.messages.length = 0;
    await pub.handle(snapshot(plug));
    const payloads = mq.messages.filter(m => m.topic === cfg).map(m => m.payload);
    expect(payloads[0]).toBe('');
    expect(Object.keys(JSON.parse(payloads[1]!).components)).toEqual(['switch']);
  });

  it('removes a device only after it was missing from the polls for ten minutes', async () => {
    const mq = new FakeMqtt();
    let now = 0;
    const pub = new Publisher(mq, topics, true, new Set(), () => now);
    await pub.handle(snapshot(f.contactClosed, f.roomSensor));
    const cfg = configTopic(topics, 'ZS:0eed01');
    for (let i = 0; i < 50; i++) await pub.handle(snapshot(f.contactClosed));
    now = 9 * 60_000;
    await pub.handle(snapshot(f.contactClosed));
    expect(mq.last(cfg)!.payload).not.toBe('');
    now = 10 * 60_000 + 1;
    await pub.handle(snapshot(f.contactClosed));
    expect(mq.last(cfg)!.payload).toBe('');
  });

  it('does not count publish rounds after commands as missing polls', async () => {
    const mq = new FakeMqtt();
    let now = 0;
    const pub = new Publisher(mq, topics, true, new Set(), () => now);
    await pub.handle(snapshot(f.contactClosed, f.roomSensor));
    now = 60 * 60_000;
    for (let i = 0; i < 20; i++) await pub.handle(snapshot(f.contactClosed), false);
    await pub.republishAll();
    expect(mq.last(configTopic(topics, 'ZS:0eed01'))!.payload).not.toBe('');
  });

  it('tolerates a device flapping in and out', async () => {
    const mq = new FakeMqtt();
    const pub = new Publisher(mq, topics, true);
    await pub.handle(snapshot(f.contactClosed, f.roomSensor));
    await pub.handle(snapshot(f.contactClosed));
    await pub.handle(snapshot(f.contactClosed, f.roomSensor));
    for (let i = 0; i < 4; i++) await pub.handle(snapshot(f.contactClosed));
    expect(mq.last(configTopic(topics, 'ZS:0eed01'))!.payload).not.toBe('');
  });

  it('republishes everything on request', async () => {
    const mq = new FakeMqtt();
    const pub = new Publisher(mq, topics, true);
    await pub.setOnline(true);
    await pub.handle(snapshot(f.contactClosed));
    await pub.republishAll();
    expect(mq.count(configTopic(topics, 'RF:025b2510'))).toBe(2);
    expect(mq.count(statusTopic(topics))).toBe(2);
  });

  it('marks the bridge offline', async () => {
    const mq = new FakeMqtt();
    const pub = new Publisher(mq, topics, true);
    await pub.setOnline(true);
    await pub.setOnline(false);
    expect(mq.last(statusTopic(topics))!.payload).toBe('offline');
  });
});

describe('config', () => {
  const base = { LUPUSEC_HOST: '192.168.1.5', LUPUSEC_PASSWORD: 'pw' };
  it('reads environment variables and applies defaults', () => {
    const c = loadConfig({ ...base, MQTT_HOST: 'broker', NUKI_DOOR_LINKS: 'NK:1=RF:2, NK:3=RF:4' });
    expect(c.lupusec).toMatchObject({ host: '192.168.1.5', port: 80, https: false, username: 'admin', pollInterval: 1 });
    expect(c.mqtt).toMatchObject({ url: 'mqtt://broker:1883', baseTopic: 'lupusec2ha', discoveryPrefix: 'homeassistant' });
    expect(c.nukiDoorLinks).toEqual({ 'NK:1': 'RF:2', 'NK:3': 'RF:4' });
    expect(c.exposeDiagnostics).toBe(true);
  });
  it('uses port 443 for https', () => {
    expect(loadConfig({ ...base, LUPUSEC_HTTPS: 'true' }).lupusec.port).toBe(443);
  });
  it('reports missing required settings', () => {
    expect(() => loadConfig({})).toThrow(/LUPUSEC_HOST[\s\S]*LUPUSEC_PASSWORD/);
  });
  it('reads the alarm code and warns when YAML turned it into a number', () => {
    expect(loadConfig({ ...base, ALARM_CODE: ' 0123 ' }).alarmCode).toBe('0123');
    expect(loadConfig(base).alarmCode).toBe('');
    const dir = mkdtempSync(join(tmpdir(), 'l2h-'));
    const file = join(dir, 'config.yaml');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      writeFileSync(file, 'alarm_code: 0123\n');
      expect(loadConfig({ ...base, CONFIG_FILE: file }).alarmCode).toBe('123');
      expect(String(err.mock.calls[0]?.[0])).toContain('leading zeros');
      writeFileSync(file, 'alarm_code: "0123"\n');
      expect(loadConfig({ ...base, CONFIG_FILE: file }).alarmCode).toBe('0123');
    } finally {
      err.mockRestore();
    }
  });
  it('does not put the offending line of a broken YAML file into the error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'l2h-'));
    const file = join(dir, 'config.yaml');
    writeFileSync(file, 'lupusec:\n  password: [secret-value\n');
    let message = '';
    try {
      loadConfig({ CONFIG_FILE: file });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('secret-value');
  });
  it('rejects unsafe instance names', () => {
    expect(() => loadConfig({ ...base, INSTANCE: 'a/b' })).toThrow(/instance/);
  });
});

describe('end to end against a fake panel', () => {
  it('publishes everything the panel reports', async () => {
    const panel = await startFakePanel();
    const client = new LupusecClient({ host: '127.0.0.1', port: panel.port, username: 'admin', password: 'x', timeoutMs: 2000 });
    const mq = new FakeMqtt();
    const pub = new Publisher(mq, topics, true);
    const poller = new Poller(client, { fastMs: 50, nukiDoorLinks: { 'NK:1ba3d1e4': 'RF:025b2510' } });
    const done = new Promise<void>(resolve => poller.once('snapshot', async s => { await pub.handle(s); resolve(); }));
    poller.start();
    await done;
    poller.stop();
    client.close();
    await panel.close();
    const configs = mq.messages.filter(m => m.topic.endsWith('/config')).map(m => m.topic);
    expect(configs).toHaveLength(6); // panel + 5 devices
    expect(JSON.parse(mq.last(stateTopic(topics, 'NK:1ba3d1e4'))!.payload)).toMatchObject({ lock: 'open' });
    expect(JSON.parse(mq.last(stateTopic(topics, 'panel'))!.payload).mode2).toBe('home1');
  });
});
