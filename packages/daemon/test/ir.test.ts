import { describe, expect, it } from 'vitest';
import { irApplianceDevices, normalizeDevice } from '@lupusec2ha/core';
import { buildDiscovery, cmdTopic } from '../src/discovery.js';
import { specsFor, type Control } from '../src/mapping.js';

const topics = { baseTopic: 'lupusec2ha', discoveryPrefix: 'homeassistant', instance: 'lupusec', version: '0.1.0' };

/** IR remote as the panel reports it (deviceListUPICGet): appliance names and button names, empty = unused. */
const irRemote = {
  area: 1, zone: 38, type: 52, name: 'IR Fernbdienung', id: 'ZS:6e0701', battery_ok: 1, tamper_ok: 1, cond_ok: 1, rssi: '{WEB_MSG_RSSI}8',
  appliance_1: 'TV', mode_name_17: 'TV on', mode_name_18: 'TV off', mode_name_19: '', mode_name_20: '-', mode_name_24: 'AV Laut',
  appliance_2: 'Mein Gerät', mode_name_33: 'A21',
  appliance_3: 'huhu', mode_name_49: '', mode_name_50: '',
  appliance_4: '',
  appliance_5: '', mode_name_88: 'neu',
};

describe('IR appliances', () => {
  const remote = { ...normalizeDevice(irRemote)!, id: '1-038-52' };
  const tv = irApplianceDevices(irRemote, remote)[0];

  it('creates one button per named button, nothing fixed', () => {
    const specs = specsFor(tv, true, new Set<Control>(['remote']));
    expect(specs.map(s => [s.key, s.name])).toEqual([['mode_17', 'TV on'], ['mode_18', 'TV off'], ['mode_24', 'AV Laut']]);
    const more = { ...tv, values: { ...tv.values, mode_21: 'AV Leise' } };
    expect(specsFor(more, true, new Set<Control>(['remote'])).map(s => s.name)).toEqual(['TV on', 'TV off', 'AV Leise', 'AV Laut']);
  });

  it('is only published when remote is enabled and hangs below the remote', () => {
    expect(specsFor(tv, true, new Set<Control>(['switch']))).toEqual([]);
    const cfg = buildDiscovery(topics, tv, specsFor(tv, true, new Set<Control>(['remote']))) as { device: Record<string, unknown>; components: Record<string, Record<string, unknown>> };
    expect(cfg.device).toMatchObject({ name: 'IR Fernbdienung TV', serial_number: '1-038-52-a1', via_device: 'lupusec2ha_lupusec_1-038-52' });
    expect(cfg.components.mode_24).toMatchObject({ platform: 'button', name: 'AV Laut', payload_press: '24', command_topic: cmdTopic(topics, tv.id, 'ir') });
  });
});
