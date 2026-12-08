import { describe, expect, it } from 'vitest';
import { applyNukiDoorLink, normalizeDevice, normalizePanel, parseLupusecJson, planCommand, rekeyDevices, stableId } from '../src/index.js';
import * as f from './fixtures.js';

describe('stable ids', () => {
  const row = (sid: string, zone: number, type = 74, area = 1) => ({ sid, type, name: sid, area, zone });

  it('builds area-zone-type from the panel row and keeps the panel id', () => {
    const d = normalizeDevice(row('ZS:2a4f01', 46))!;
    expect(d.panelId).toBe('ZS:2a4f01');
    expect(stableId(d)).toBe('1-046-74');
    expect(stableId({ ...d, type: 5, zone: 7 })).toBe('1-007-05');
  });

  it('uses the panel id when area or zone are missing', () => {
    const d = normalizeDevice({ sid: 'RF:1', type: 4, name: 'x' })!;
    expect(stableId(d)).toBe('RF:1');
  });

  it('a new panel id with the same area, zone and type is the same device', () => {
    const before = rekeyDevices(new Map([['ZS:2a4f01', normalizeDevice(row('ZS:2a4f01', 46))!]]));
    const after = rekeyDevices(new Map([['ZS:9999ab', normalizeDevice(row('ZS:9999ab', 46))!]]));
    expect([...before.keys()]).toEqual(['1-046-74']);
    expect([...after.keys()]).toEqual(['1-046-74']);
    expect(after.get('1-046-74')!.panelId).toBe('ZS:9999ab');
  });

  it('a clash gets a suffix instead of losing a device', () => {
    const clashes: string[] = [];
    const out = rekeyDevices(
      new Map([['ZS:a', normalizeDevice(row('ZS:a', 5))!], ['ZS:b', normalizeDevice(row('ZS:b', 5))!]]),
      id => clashes.push(id),
    );
    expect([...out.keys()]).toEqual(['1-005-74', '1-005-74-2']);
    expect(clashes).toEqual(['1-005-74']);
  });
});

describe('commands use the panel id', () => {
  it('sends the panel id even though the device is known by its stable id', () => {
    const d = { ...normalizeDevice({ sid: 'ZS:2a4f01', type: 74, name: 'LED', area: 1, zone: 46 })!, id: '1-046-74' };
    const actions = planCommand(d, { kind: 'brightness', percent: 50 });
    expect(JSON.stringify(actions)).toContain('ZS:2a4f01');
    expect(JSON.stringify(actions)).not.toContain('1-046-74');
  });
});

describe('normalizeDevice', () => {
  it('maps a closed and an open door contact (status_ex true = open)', () => {
    const closed = normalizeDevice(f.contactClosed)!;
    expect(closed.type).toBe(4);
    expect(closed.family).toBe('type_contact');
    expect(closed.name).toBe('Haustür');
    expect(closed.values.status_ex).toBe(false);
    expect(closed.values.status).toBe('CLOSE');
    expect(closed.values.battery_ok).toBe(true);
    expect(normalizeDevice(f.contactOpen)!.values.status_ex).toBe(true);
  });

  it('parses rssi and derives reachable', () => {
    const d = normalizeDevice(f.contactClosed)!;
    expect(d.values.rssi).toBe(9);
    expect(d.values.reachable).toBe(true);
    expect(normalizeDevice({ ...f.contactClosed, rssi: '{WEB_MSG_RSSI}0' })!.values.reachable).toBe(false);
  });

  it('keeps the alarm flag of a motion detector used as a doorbell', () => {
    expect(normalizeDevice(f.doorbell)!.values.alarm_status_ex).toBe(true);
  });

  it('extracts room sensor values and falls back to sname', () => {
    const d = normalizeDevice(f.roomSensor)!;
    expect(d.name).toBe('Temperatur Flur OG');
    expect(d.values.actual_temperature).toBe(20.52);
    expect(d.values.actual_humidity).toBe(46);
    expect(d.values.actual_air_pressure).toBe(1015.2);
    expect(d.values.actual_co2).toBe(931);
  });

  it('extracts thermostat values', () => {
    const d = normalizeDevice(f.thermostat)!;
    expect(d.values.actual_temperature).toBe(18.25);
    expect(d.values.valve).toBe(5);
    expect(d.values.set_temperature).toBe(18);
    expect(d.values.off).toBe(false);
    expect(d.values.mode).toBe(0);
    expect(d.values.thermo_offset).toBe(0.5);
  });

  it('converts hue values like the ioBroker adapter', () => {
    const d = normalizeDevice(f.hue)!;
    expect(d.values.status_ex).toBe(true);
    expect(d.values.hue).toBe(Math.floor((360 * 127) / 254));
    expect(d.values.sat).toBe(100);
    expect(d.values.ctempk).toBe(Math.floor(((2200 - 6500) / (500 - 169)) * 300 + (6500 - ((2200 - 6500) / (500 - 169)) * 169)));
  });

  it('reads power and energy of a power switch meter', () => {
    const d = normalizeDevice(f.powerMeter)!;
    expect(d.values.status_ex).toBe(true);
    expect(d.values.power).toBe(12.5);
    expect(d.values.powertotal).toBe(3.25);
  });

  it('does not report signal or reachability for the Nuki', () => {
    const d = normalizeDevice(f.nukiUnlocked)!;
    expect(d.values.nuki_state).toBe(3);
    expect('rssi' in d.values).toBe(false);
    expect('reachable' in d.values).toBe(false);
  });

  it('survives unknown device types', () => {
    const d = normalizeDevice(f.unknownType)!;
    expect(d.family).toBe('type_unknown');
    expect(d.typeName).toContain('999');
  });

  it('ignores rows without id or type', () => {
    expect(normalizeDevice({ name: 'x' })).toBeUndefined();
    expect(normalizeDevice({ id: 'RF:1' })).toBeUndefined();
  });
});

describe('real panel shapes (from a dump)', () => {
  it('reads the switch state from the PSS token, not from status_ex', () => {
    const d = normalizeDevice({ ...f.powerMeter, status_ex: '0', status: '{WEB_MSG_PSS_ON} {WEB_MSG_PSM_POWER} 5.0 {WEB_MSG_POWER_METER_ENERGY} 1.5' })!;
    expect(d.values.status_ex).toBe(true);
    expect(normalizeDevice({ ...f.powerMeter, status: '{WEB_MSG_PSS_OFF} {WEB_MSG_PSM_POWER} 0.0' })!.values.status_ex).toBe(false);
  });
  it('treats level -1 as unknown and falls back to the dimmer status text', () => {
    const shutter = normalizeDevice({ id: 'ZS:1', type: 76, name: 'R', level: -1, status: '' })!;
    expect('level' in shutter.values).toBe(false);
    const dimmer = normalizeDevice({ id: 'ZS:2', type: 66, name: 'D', level: -1, status: '' })!;
    expect('level' in dimmer.values).toBe(false);
    const fromText = normalizeDevice({ id: 'ZS:3', type: 66, name: 'D', status: '{WEB_MSG_DIMMER_OFF} 97' })!;
    expect(fromText.values.level).toBe(97);
  });
});

describe('nuki door link', () => {
  const make = (doorOpen: boolean, nuki = 3) =>
    new Map([
      ['NK:1', normalizeDevice({ ...f.nukiUnlocked, id: 'NK:1', nuki })!],
      ['RF:1', normalizeDevice({ ...f.contactClosed, id: 'RF:1', status_ex: doorOpen ? 1 : 0 })!],
    ]);

  it('reports open when unlocked and the door contact is open', () => {
    const m = make(true);
    applyNukiDoorLink(m, { 'NK:1': 'RF:1' });
    expect(m.get('NK:1')!.values.nuki_state).toBe(0);
  });
  it('accepts the serial numbers shown in Home Assistant instead of the panel ids', () => {
    const m = new Map([
      ['NK:1', normalizeDevice({ ...f.nukiUnlocked, id: 'NK:1', area: 1, zone: 36 })!],
      ['RF:1', normalizeDevice({ ...f.contactClosed, id: 'RF:1', area: 1, zone: 6, status_ex: 1 })!],
    ]);
    applyNukiDoorLink(m, { '1-036-57': '1-006-04' });
    expect(m.get('NK:1')!.values.nuki_state).toBe(0);
  });
  it('keeps unlocked when the door is closed', () => {
    const m = make(false);
    applyNukiDoorLink(m, { 'NK:1': 'RF:1' });
    expect(m.get('NK:1')!.values.nuki_state).toBe(3);
  });
  it('keeps locked even if the door contact is open', () => {
    const m = make(true, 1);
    applyNukiDoorLink(m, { 'NK:1': 'RF:1' });
    expect(m.get('NK:1')!.values.nuki_state).toBe(1);
  });
});

describe('normalizePanel', () => {
  it('reads modes, alarm and diagnostics', () => {
    const p = normalizePanel(f.panelCond);
    expect(p.modes).toEqual({ 1: 0, 2: 2 });
    expect(p.alarmEx).toBe(0);
    expect(p.doorContactsClosed).toBe(true);
    expect(p.batteryOk).toBe(true);
    expect(p.reachable).toBe(true);
  });
  it('copes with empty data', () => {
    expect(normalizePanel(undefined).modes).toEqual({ 1: undefined, 2: undefined });
  });
});

describe('parseLupusecJson', () => {
  it('removes control characters before parsing', () => {
    expect(parseLupusecJson('{"a":\n"x\ty"}')).toEqual({ a: 'x y' });
  });
  it('returns the text when it is not JSON', () => {
    expect(parseLupusecJson('<html>')).toBe('<html>');
  });
});
