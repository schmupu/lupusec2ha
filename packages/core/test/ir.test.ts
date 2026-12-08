import { describe, expect, it } from 'vitest';
import { irApplianceDevices, normalizeDevice, planCommand } from '../src/index.js';

/** IR remote as the panel reports it (deviceListUPICGet): appliance names and button names, empty = unused. */
const irRemote = {
  area: 1, zone: 38, type: 52, name: 'IR Fernbdienung', id: 'ZS:6e0701', battery_ok: 1, tamper_ok: 1, cond_ok: 1, rssi: '{WEB_MSG_RSSI}8',
  appliance_1: 'TV', mode_name_17: 'TV on', mode_name_18: 'TV off', mode_name_19: '', mode_name_20: '-', mode_name_24: 'AV Laut',
  appliance_2: 'Mein Gerät', mode_name_33: 'A21',
  appliance_3: 'huhu', mode_name_49: '', mode_name_50: '',
  appliance_4: '',
  appliance_5: '', mode_name_88: 'neu',
};

describe('IR remote', () => {
  const remote = { ...normalizeDevice(irRemote)!, id: '1-038-52' };
  const apps = irApplianceDevices(irRemote, remote);

  it('makes one device per appliance that has named buttons', () => {
    expect(remote.family).toBe('type_ir_remotecontrol');
    expect(apps.map(a => a.id)).toEqual(['1-038-52-a1', '1-038-52-a2', '1-038-52-a5']);
    expect(apps[0]).toMatchObject({ name: 'IR Fernbdienung TV', family: 'type_ir_appliance', parentId: '1-038-52' });
    expect(apps[2].name).toBe('IR Fernbdienung Appliance 5');
  });

  it('takes every named button and leaves out unnamed ones and "-"', () => {
    expect(apps[0].values).toEqual({ mode_17: 'TV on', mode_18: 'TV off', mode_24: 'AV Laut' });
    expect(apps[1].values).toEqual({ mode_33: 'A21' });
    expect(apps[2].values).toEqual({ mode_88: 'neu' });
  });

  it('plans a button press only for an existing button', () => {
    expect(planCommand(apps[0], { kind: 'ir', mode: 24 })).toEqual([{ path: '/action/deviceDoUPICPost', form: { id: 'ZS:6e0701', mode: 24 } }]);
    expect(() => planCommand(apps[0], { kind: 'ir', mode: 19 })).toThrow(/no button/);
    expect(() => planCommand(remote, { kind: 'ir', mode: 17 })).toThrow(/not supported/);
  });
});
