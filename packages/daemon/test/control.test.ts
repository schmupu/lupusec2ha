import { afterEach, describe, expect, it, vi } from 'vitest';
import { LupusecClient, normalizeDevice, normalizePanel, planCommand, type Snapshot } from '@lupusec2ha/core';
import { CommandHandler, type HandlerOptions } from '../src/commands.js';
import { redactUrl } from '../src/log.js';
import { Expectations } from '../src/expectations.js';
import { buildDiscovery, buildState, cmdTopic, parseCmdTopic } from '../src/discovery.js';
import { panelAsDevice, panelSpecs, specsFor, type Control } from '../src/mapping.js';
import { startFakePanel, type FakePanel } from '../../core/test/fakepanel.js';
import * as f from '../../core/test/fixtures.js';

const topics = { baseTopic: 'lupusec2ha', discoveryPrefix: 'homeassistant', instance: 'lupusec', version: '0.1.0' };
const ALL = new Set<Control>(['switch', 'light', 'cover', 'climate', 'lock', 'alarm']);

const plug = normalizeDevice({ id: 'RF:aa11', type: 24, name: 'Funksteckdose OG', area: 1, zone: 12, status: '{WEB_MSG_PSS_ON}', rssi: '{WEB_MSG_RSSI}9' })!;
const dimmer = normalizeDevice({ id: 'ZS:d1', type: 66, name: 'Dimmer', area: 1, zone: 20, status: '{WEB_MSG_DIMMER_ON} 60', level: 60 })!;
const hue = normalizeDevice({ ...f.hue, area: 1, zone: 25 })!;
const shutter = normalizeDevice({ id: 'ZS:s1', type: 76, name: 'Rolladen', area: 1, zone: 30, level: -1 })!;
const thermo = normalizeDevice(f.thermostat)!;
const thermoOff = normalizeDevice({ ...f.thermostat, status: '{WEB_MSG_TS_DEGREE} 18.25 {WEB_MSG_TRV_VALVE} 0 {WEB_MSG_TRV_SETPOINT} 5 {WEB_MSG_TRV_OFF}' })!;
const nuki = normalizeDevice(f.nukiUnlocked)!;

describe('planCommand', () => {
  it('switches with area and zone', () => {
    expect(planCommand(plug, { kind: 'power', on: true })).toEqual([{ path: '/action/haExecutePost', form: { exec: 'a=1&z=12&sw=on&pd=' } }]);
    expect(planCommand(plug, { kind: 'power', on: false, minutes: 5 })[0].form.exec).toBe('a=1&z=12&sw=off&pd=:300');
  });

  it('sets the dimmer level and clamps it', () => {
    expect(planCommand(dimmer, { kind: 'brightness', percent: 55.4 })).toEqual([{ path: '/action/deviceSwitchDimmerPost', form: { id: 'ZS:d1', level: 55 } }]);
    expect(planCommand(dimmer, { kind: 'brightness', percent: 140 })[0].form.level).toBe(100);
  });

  it('converts hue colour and colour temperature', () => {
    expect(planCommand(hue, { kind: 'color', hue: 180, sat: 50 })[0].form.exec).toBe('a=1&z=25&dimmer=on&hue=127,127,-1,-1,-1&pd=');
    expect(planCommand(hue, { kind: 'colorTemp', kelvin: 2200 })[0].form.exec).toContain('hue=-1,-1,500,-1,-1');
    expect(planCommand(hue, { kind: 'colorTemp', kelvin: 6500 })[0].form.exec).toContain('hue=-1,-1,169,-1,-1');
  });

  it('maps shutter actions', () => {
    expect(planCommand(shutter, { kind: 'shutter', action: 'up' })[0].form.exec).toBe('a=1&z=30&shutter=on');
    expect(planCommand(shutter, { kind: 'shutter', action: 'down' })[0].form.exec).toBe('a=1&z=30&shutter=off');
    expect(planCommand(shutter, { kind: 'shutter', action: 'stop' })[0].form.exec).toBe('a=1&z=30&shutter=stop');
  });

  it('plans thermostat commands', () => {
    expect(planCommand(thermo, { kind: 'setpoint', celsius: 21 })).toEqual([
      { path: '/action/deviceEditThermoPost', form: { id: 'ZS:ba0e01', act: 't_setpoint', thermo_setpoint: 2100 } },
    ]);
    expect(planCommand(thermo, { kind: 'setpoint', celsius: 21.3 })[0].form.thermo_setpoint).toBe(2150);
    expect(planCommand(thermo, { kind: 'thermoMode', mode: 'off' })[0].form).toMatchObject({ act: 't_mode', thermo_mode: 0 });
    expect(planCommand(thermo, { kind: 'thermoMode', mode: 'auto' }).map(a => a.form.act)).toEqual(['t_schd_setting']);
    // A switched-off thermostat is switched on first.
    expect(planCommand(thermoOff, { kind: 'thermoMode', mode: 'auto' }).map(a => a.form)).toMatchObject([{ act: 't_mode', thermo_mode: 4 }, { act: 't_schd_setting', thermo_schd_setting: 1 }]);
    expect(planCommand(thermoOff, { kind: 'thermoMode', mode: 'manual' })[1].form.thermo_schd_setting).toBe(0);
  });

  it('plans lock and alarm commands', () => {
    expect(planCommand(nuki, { kind: 'lock', action: 'unlock' })[0].form).toEqual({ id: 'NK:1ba3d1e4', action: 1 });
    expect(planCommand(nuki, { kind: 'lock', action: 'lock' })[0].form.action).toBe(2);
    expect(planCommand(nuki, { kind: 'lock', action: 'open' })[0].form.action).toBe(3);
    expect(planCommand(undefined, { kind: 'arm', area: 2, mode: 3 })).toEqual([{ path: '/action/panelCondPost', form: { area: 2, mode: 3 } }]);
  });

  it('rejects commands the device cannot do', () => {
    expect(() => planCommand(thermo, { kind: 'power', on: true })).toThrow(/not supported/);
    expect(() => planCommand(undefined, { kind: 'power', on: true })).toThrow(/not supported/);
  });
});

describe('control entities', () => {
  it('read-only by default: no controls, sensors stay', () => {
    expect(specsFor(plug, false).map(s => s.key)).toEqual(['switch']);
    expect(specsFor(nuki, false).map(s => s.key)).toEqual(['lock']);
    expect(panelSpecs(panelAsDevice(normalizePanel(f.panelCond)), false).map(s => s.component)).not.toContain('alarm_control_panel');
  });

  it('switch replaces the read-only state sensor', () => {
    const specs = specsFor(plug, false, new Set<Control>(['switch']));
    expect(specs.map(s => `${s.component}:${s.key}`)).toEqual(['switch:relay']);
    const msg: any = buildDiscovery(topics, plug, specs);
    expect(msg.components.relay).toMatchObject({
      platform: 'switch', name: null, command_topic: 'lupusec2ha/lupusec/RF_aa11/cmd/power', state_topic: 'lupusec2ha/lupusec/RF_aa11/state', value_template: '{{ value_json.relay }}',
    });
    expect(buildState(plug, specs)).toEqual({ relay: 'ON' });
  });

  it('lights: dimmer with brightness, hue with colour', () => {
    const d: any = buildDiscovery(topics, dimmer, specsFor(dimmer, false, ALL)).components;
    expect(d.light).toMatchObject({ platform: 'light', brightness_command_topic: expect.stringContaining('/cmd/brightness'), brightness_scale: 100, state_value_template: '{{ value_json.light }}' });
    expect(d.light.hs_command_topic).toBeUndefined();
    expect(buildState(dimmer, specsFor(dimmer, false, ALL))).toEqual({ light: 'ON', level: 60 });

    const h: any = buildDiscovery(topics, hue, specsFor(hue, false, ALL)).components;
    expect(h.light).toMatchObject({ hs_command_topic: expect.stringContaining('/cmd/color'), color_temp_kelvin: true, color_temp_command_topic: expect.stringContaining('/cmd/colortemp') });
    expect(buildState(hue, specsFor(hue, false, ALL))).toMatchObject({ light: 'ON', level: 80, hue: 180, sat: 100 });
  });

  it('cover has commands but no state topic', () => {
    const specs = specsFor(shutter, false, ALL);
    expect(specs.map(s => s.key)).toEqual(['cover']);
    const c: any = (buildDiscovery(topics, shutter, specs).components as any).cover;
    expect(c).toMatchObject({ platform: 'cover', command_topic: expect.stringContaining('/cmd/shutter'), optimistic: true, device_class: 'shutter' });
    expect(c.state_topic).toBeUndefined();
    expect(buildState(shutter, specs)).toEqual({});
  });

  it('climate exposes mode, target, current and action', () => {
    const specs = specsFor(thermo, false, ALL);
    const c: any = (buildDiscovery(topics, thermo, specs).components as any).climate;
    expect(c).toMatchObject({ platform: 'climate', modes: ['off', 'heat', 'auto'], min_temp: 4.5, temp_step: 0.5 });
    expect(buildState(thermo, specs)).toMatchObject({ climate: 'heat', target: 18, current: 18.25, action: 'heating' });
    expect(buildState(thermoOff, specsFor(thermoOff, false, ALL))).toMatchObject({ climate: 'off', action: 'off' });
  });

  it('lock and alarm panel only when enabled', () => {
    expect(specsFor(nuki, false, new Set<Control>(['switch', 'light', 'cover', 'climate'])).map(s => s.component)).toEqual(['sensor']);
    const specs = specsFor(nuki, false, ALL);
    expect(specs.map(s => `${s.component}:${s.key}`)).toEqual(['lock:door_lock', 'button:door_open']);
    expect((buildDiscovery(topics, nuki, specs).components as any).door_open).toMatchObject({ platform: 'button', payload_press: 'OPEN', command_topic: expect.stringContaining('/cmd/lock') });
    expect(buildState(nuki, specs)).toEqual({ door_lock: 'UNLOCKED' });

    const panel = panelAsDevice(normalizePanel(f.panelCond));
    const alarm = panelSpecs(panel, false, ALL).filter(s => s.component === 'alarm_control_panel');
    expect(alarm.length).toBeGreaterThan(0);
    const a: any = (buildDiscovery(topics, panel, alarm).components as any).arm1;
    expect(a).toMatchObject({ platform: 'alarm_control_panel', code_arm_required: false, code_disarm_required: false, command_topic: expect.stringContaining('/cmd/arm1') });
    expect(['disarmed', 'armed_away', 'armed_home', 'armed_night', 'armed_custom_bypass', 'triggered']).toContain(buildState(panel, alarm).arm1);
  });
});

describe('Publisher with retained discovery from an earlier run', () => {
  it('clears discovery messages under an old id that no device claims, with their state topics', async () => {
    const sent: { topic: string; payload: string }[] = [];
    const { Publisher } = await import('../src/publisher.js');
    const { configTopic } = await import('../src/discovery.js');
    const pub = new Publisher({ publish: (t, p) => void sent.push({ topic: t, payload: p }) }, topics, false, new Set<Control>(['switch']));
    const oldTopic = configTopic(topics, 'ZS:old001');
    pub.learn(oldTopic, JSON.stringify({ components: { relay: { state_topic: 'lupusec2ha/lupusec/ZS_old001/state' } } }));
    pub.learn(configTopic(topics, plug.id), JSON.stringify({ components: { relay: {}, switch: {} } }));
    await pub.handle({ panel: normalizePanel(f.panelCond), devices: new Map([[plug.id, plug]]), timestamp: 0 });
    sent.length = 0;
    expect(await pub.pruneOrphans()).toBe(1);
    expect(sent).toEqual([
      { topic: oldTopic, payload: '' },
      { topic: 'lupusec2ha/lupusec/ZS_old001/state', payload: '' },
    ]);
    expect(await pub.pruneOrphans()).toBe(0);
  });

  it('clears the device config first when a learned component is gone', async () => {
    const sent: { topic: string; payload: string }[] = [];
    const { Publisher } = await import('../src/publisher.js');
    const { configTopic } = await import('../src/discovery.js');
    const pub = new Publisher({ publish: (t, p) => void sent.push({ topic: t, payload: p }) }, topics, false, new Set<Control>(['switch']));
    pub.learn(configTopic(topics, plug.id), JSON.stringify({ components: { relay: {}, switch: {} } }));
    await pub.handle({ panel: normalizePanel(f.panelCond), devices: new Map([[plug.id, plug]]), timestamp: 0 });
    const cfg = sent.filter(m => m.topic === configTopic(topics, plug.id));
    expect(cfg[0].payload).toBe('');
    expect(Object.keys(JSON.parse(cfg[1].payload).components)).toEqual(['relay']);
  });
});

describe('command topics', () => {
  it('round-trips', () => {
    const t = cmdTopic(topics, 'RF:aa11', 'power');
    expect(t).toBe('lupusec2ha/lupusec/RF_aa11/cmd/power');
    expect(parseCmdTopic(topics, t)).toEqual({ safeId: 'RF_aa11', name: 'power' });
    expect(parseCmdTopic(topics, 'lupusec2ha/lupusec/RF_aa11/state')).toBeUndefined();
  });
});

describe('CommandHandler', () => {
  let panel: FakePanel;
  let client: LupusecClient;
  afterEach(async () => {
    client?.close();
    await panel?.close();
  });

  const setup = async (controls: Control[] = ['switch', 'light', 'cover', 'climate'], mode?: 'latest' | 'debounce', extra: Partial<HandlerOptions> = {}) => {
    panel = await startFakePanel();
    client = new LupusecClient({ host: '127.0.0.1', port: panel.port, username: 'a', password: 'b' });
    const snap: Snapshot = { panel: normalizePanel(f.panelCond), devices: new Map([plug, dimmer, thermo, nuki].map(d => [d.id, d])), timestamp: 0 };
    let after = 0;
    const handler = new CommandHandler(client, topics, () => snap, { controls: new Set(controls), delayMs: 30, mode, expectations: new Expectations(), afterCommand: () => after++, ...extra });
    return { handler, posts: () => panel.requests.filter(r => r.method === 'POST'), after: () => after };
  };

  it('sends a switch command and reads back afterwards', async () => {
    const { handler, posts, after } = await setup();
    await handler.handle('lupusec2ha/lupusec/RF_aa11/cmd/power', 'OFF');
    expect(posts()).toHaveLength(1);
    expect(posts()[0].path).toBe('/action/haExecutePost');
    expect(decodeURIComponent(posts()[0].body)).toBe('exec=a=1&z=12&sw=off&pd=');
    expect(after()).toBe(1);
  });

  it('debounce mode: only the last slider value is sent', async () => {
    const { handler, posts } = await setup(undefined, 'debounce');
    for (const v of ['10', '20', '30']) await handler.handle('lupusec2ha/lupusec/ZS_d1/cmd/brightness', v);
    await new Promise(r => setTimeout(r, 150));
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body).toContain('level=30');
  });

  it('latest mode: the first slider value is sent at once, then only the newest one', async () => {
    const { handler, posts } = await setup();
    const sends = ['10', '20', '30'].map(v => handler.handle('lupusec2ha/lupusec/ZS_d1/cmd/brightness', v));
    await Promise.all(sends);
    await new Promise(r => setTimeout(r, 100));
    const levels = posts().map(r => /level=(\d+)/.exec(r.body)?.[1]);
    expect(levels).toEqual(['10', '30']);
  });

  const lv = (p: { body: string }): string | undefined => /level=(\d+)/.exec(p.body)?.[1];

  it('drops the extra "on" that HA sends right after a brightness', async () => {
    const { handler, posts } = await setup();
    await Promise.all([
      handler.handle('lupusec2ha/lupusec/ZS_d1/cmd/brightness', '40'),
      handler.handle('lupusec2ha/lupusec/ZS_d1/cmd/power', 'ON'),
    ]);
    await new Promise(r => setTimeout(r, 100));
    expect(posts().map(r => r.path)).toEqual(['/action/deviceSwitchDimmerPost']);
  });

  it('drops "on" after every slider step, also when the light is on already', async () => {
    const { handler, posts } = await setup();
    const step = async (v: string): Promise<void> => {
      await Promise.all([
        handler.handle('lupusec2ha/lupusec/ZS_d1/cmd/brightness', v),
        handler.handle('lupusec2ha/lupusec/ZS_d1/cmd/power', 'ON'),
      ]);
    };
    await step('40');
    await step('80');
    await new Promise(r => setTimeout(r, 100));
    expect(posts().map(r => r.path)).toEqual(['/action/deviceSwitchDimmerPost', '/action/deviceSwitchDimmerPost']);
  });

  it('sends a plain "on" at once, without waiting', async () => {
    const { handler, posts } = await setup();
    const t0 = Date.now();
    await handler.handle('lupusec2ha/lupusec/ZS_d1/cmd/power', 'ON');
    expect(Date.now() - t0).toBeLessThan(25);
    expect(posts().map(r => r.path)).toEqual(['/action/haExecutePost']);
  });

  it('"off" drops a waiting brightness', async () => {
    const { handler, posts } = await setup();
    await Promise.all([
      handler.handle('lupusec2ha/lupusec/ZS_d1/cmd/brightness', '10'),
      handler.handle('lupusec2ha/lupusec/ZS_d1/cmd/brightness', '20'),
      handler.handle('lupusec2ha/lupusec/ZS_d1/cmd/power', 'OFF'),
    ]);
    await new Promise(r => setTimeout(r, 100));
    const p = posts();
    expect(p).toHaveLength(2);
    expect(lv(p[0])).toBe('10');
    expect(p[1].path).toBe('/action/haExecutePost');
  });

  it('on, off, on: the first on is sent, the rest collapses', async () => {
    const { handler, posts } = await setup();
    await Promise.all(['ON', 'OFF', 'ON'].map(v => handler.handle('lupusec2ha/lupusec/RF_aa11/cmd/power', v)));
    await new Promise(r => setTimeout(r, 100));
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body).toContain('sw%3Don');
  });

  it('on, off: both are sent', async () => {
    const { handler, posts } = await setup();
    await Promise.all(['ON', 'OFF'].map(v => handler.handle('lupusec2ha/lupusec/RF_aa11/cmd/power', v)));
    await new Promise(r => setTimeout(r, 100));
    expect(posts().map(r => /sw%3D(\w+)/.exec(r.body)?.[1])).toEqual(['on', 'off']);
  });

  it('ignores a power payload that is neither ON nor OFF', async () => {
    const { handler, posts } = await setup();
    for (const v of ['TOGGLE', '', 'ONN']) await handler.handle('lupusec2ha/lupusec/RF_aa11/cmd/power', v);
    expect(posts()).toHaveLength(0);
  });

  describe('alarm code', () => {
    const arm = 'lupusec2ha/lupusec/panel/cmd/arm1';
    const json = (action: string, code?: string): string => JSON.stringify({ action, code: code ?? null });

    it('arming needs no code, disarming needs the right one', async () => {
      const { handler, posts } = await setup(['alarm'], undefined, { alarmCode: '1234' });
      await handler.handle(arm, json('ARM_AWAY'));
      expect(posts()).toHaveLength(1);
      await handler.handle(arm, 'DISARM'); // plain payload: no code
      await handler.handle(arm, json('DISARM'));
      await handler.handle(arm, json('DISARM', '9999'));
      expect(posts()).toHaveLength(1);
      await handler.handle(arm, json('DISARM', '1234'));
      expect(posts()).toHaveLength(2);
      expect(posts()[1].body).toContain('mode=0');
    });

    it('blocks disarming for five minutes after five wrong codes', async () => {
      const { handler, posts } = await setup(['alarm'], undefined, { alarmCode: '1234' });
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      try {
        for (let i = 0; i < 5; i++) await handler.handle(arm, json('DISARM', '0000'));
        await handler.handle(arm, json('DISARM', '1234'));
        expect(posts()).toHaveLength(0);
        clock.mockReturnValue(now + 4 * 60_000);
        await handler.handle(arm, json('DISARM', '1234'));
        expect(posts()).toHaveLength(0);
        clock.mockReturnValue(now + 5 * 60_000 + 1000);
        await handler.handle(arm, json('DISARM', '1234'));
        expect(posts()).toHaveLength(1);
      } finally {
        clock.mockRestore();
      }
    });

    it('a missing code does not count, a right code resets the counter', async () => {
      const { handler, posts } = await setup(['alarm'], undefined, { alarmCode: '1234' });
      for (let i = 0; i < 10; i++) await handler.handle(arm, json('DISARM'));
      for (let i = 0; i < 4; i++) await handler.handle(arm, json('DISARM', '0000'));
      await handler.handle(arm, json('DISARM', '1234'));
      expect(posts()).toHaveLength(1);
      for (let i = 0; i < 4; i++) await handler.handle(arm, json('DISARM', '0000'));
      await handler.handle(arm, json('DISARM', '1234'));
      expect(posts()).toHaveLength(2);
    });

    it('accepts only a string or a number as code', async () => {
      const { handler, posts } = await setup(['alarm'], undefined, { alarmCode: '1234' });
      await handler.handle(arm, '{"action":"DISARM","code":["1234"]}');
      await handler.handle(arm, '{"action":"DISARM","code":{"a":1}}');
      await handler.handle(arm, '{"action":"DISARM","code":true}');
      expect(posts()).toHaveLength(0);
      await handler.handle(arm, '{"action":"DISARM","code":1234}');
      expect(posts()).toHaveLength(1);
    });

    it('never writes the payload of an alarm command to the log', async () => {
      const { handler } = await setup(['alarm'], undefined, { alarmCode: '1234' });
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      const out = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        await handler.handle(arm, '{"action":"TRIGGER","code":"1234"}');
        await handler.handle(arm, 'DISARM 1234');
        await handler.handle(arm, '{"action":"DISARM","code":"9999"}');
        const written = [...err.mock.calls, ...out.mock.calls].map(c => String(c[0])).join('\n');
        expect(written).toContain('Ignoring');
        expect(written).not.toContain('1234');
        expect(written).not.toContain('9999');
      } finally {
        err.mockRestore();
        out.mockRestore();
      }
    });

    it('without a configured code the plain payload still works', async () => {
      const { handler, posts } = await setup(['alarm']);
      await handler.handle(arm, 'DISARM');
      expect(posts()).toHaveLength(1);
    });

    it('discovery asks for the code only when disarming', () => {
      const panel = panelAsDevice(normalizePanel(f.panelCond));
      const alarm = panelSpecs(panel, false, ALL).filter(s => s.component === 'alarm_control_panel');
      const plain: any = (buildDiscovery(topics, panel, alarm).components as any).arm1;
      expect(plain.code).toBeUndefined();
      const withCode: any = (buildDiscovery({ ...topics, alarmPin: 'REMOTE_CODE' }, panel, alarm).components as any).arm1;
      expect(withCode).toMatchObject({ code: 'REMOTE_CODE', code_arm_required: false, code_disarm_required: true });
      expect(withCode.command_template).toContain('tojson');
      expect(JSON.stringify(withCode)).not.toContain('1234');
    });
  });

  it('removes credentials from a URL for the log', () => {
    expect(redactUrl('mqtt://user:secret@broker:1883')).toBe('mqtt://broker:1883');
    expect(redactUrl('mqtt://broker:1883')).toBe('mqtt://broker:1883');
  });

  it('ignores controls that are not enabled', async () => {
    const { handler, posts } = await setup();
    await handler.handle('lupusec2ha/lupusec/NK_1ba3d1e4/cmd/lock', 'UNLOCK');
    await handler.handle('lupusec2ha/lupusec/panel/cmd/arm1', 'ARM_AWAY');
    expect(posts()).toHaveLength(0);
  });

  it('runs lock and alarm commands once enabled; the Nuki is retried until it confirms', async () => {
    const { handler, posts } = await setup(['lock', 'alarm']);
    panel.nukiFailures = 1;
    await handler.handle('lupusec2ha/lupusec/panel/cmd/arm1', 'DISARM');
    expect(posts()[0].path).toBe('/action/panelCondPost');
    expect(posts()[0].body).toBe('area=1&mode=0');
    await handler.handle('lupusec2ha/lupusec/NK_1ba3d1e4/cmd/lock', 'LOCK');
    expect(posts().filter(r => r.path === '/action/nukiCmd')).toHaveLength(2);
  }, 10_000);

  it('drops invalid payloads and unknown devices without sending anything', async () => {
    const { handler, posts } = await setup();
    await handler.handle('lupusec2ha/lupusec/ZS_ba0e01/cmd/setpoint', 'warm');
    await handler.handle('lupusec2ha/lupusec/ZS_ba0e01/cmd/thermomode', 'cool');
    await handler.handle('lupusec2ha/lupusec/ZS_ba0e01/cmd/thermomode', 'constructor');
    await handler.handle('lupusec2ha/lupusec/RF_nope/cmd/power', 'ON');
    expect(posts()).toHaveLength(0);
  });
});
