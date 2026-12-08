import type { Device, Scalar } from '@lupusec2ha/core';
import { PANEL_ID, type EntitySpec } from './mapping.js';

export interface TopicConfig {
  baseTopic: string;
  discoveryPrefix: string;
  instance: string;
  version: string;
}

/** `RF:025b2510` -> `RF_025b2510` (safe for topics and object ids). */
export function safeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export const nodeId = (c: TopicConfig, deviceId: string): string => `lupusec2ha_${c.instance}_${safeId(deviceId)}`;
export const statusTopic = (c: TopicConfig): string => `${c.baseTopic}/${c.instance}/status`;
export const stateTopic = (c: TopicConfig, deviceId: string): string => `${c.baseTopic}/${c.instance}/${safeId(deviceId)}/state`;
export const configTopic = (c: TopicConfig, deviceId: string): string => `${c.discoveryPrefix}/device/${nodeId(c, deviceId)}/config`;

/** Device-based discovery payload (one message per device, several components). */
export function buildDiscovery(c: TopicConfig, device: Device, specs: EntitySpec[]): Record<string, unknown> {
  const node = nodeId(c, device.id);
  const isPanel = device.id === PANEL_ID;
  const components: Record<string, unknown> = {};
  for (const s of specs) {
    const comp: Record<string, unknown> = {
      platform: s.component,
      name: s.name,
      unique_id: `${node}_${s.key}`,
      value_template: `{{ value_json.${s.key} }}`,
    };
    if (s.deviceClass) comp.device_class = s.deviceClass;
    if (s.unit) comp.unit_of_measurement = s.unit;
    if (s.stateClass) comp.state_class = s.stateClass;
    if (s.icon) comp.icon = s.icon;
    if (s.category) comp.entity_category = s.category;
    if (s.enabledByDefault === false) comp.enabled_by_default = false;
    if (s.options) comp.options = s.options;
    components[s.key] = comp;
  }
  const dev: Record<string, unknown> = {
    identifiers: [node],
    name: device.name,
    manufacturer: 'Lupus Electronic',
    model: device.typeName,
  };
  if (!isPanel) {
    dev.serial_number = device.id;
    dev.via_device = nodeId(c, PANEL_ID);
  }
  return {
    device: dev,
    origin: { name: 'lupusec2ha', sw_version: c.version, support_url: 'https://github.com/schmupu/lupusec2ha' },
    state_topic: stateTopic(c, device.id),
    availability: [{ topic: statusTopic(c) }],
    availability_mode: 'all',
    components,
  };
}

/** State payload: one flat JSON object keyed by entity key; booleans become ON/OFF. */
export function buildState(device: Device, specs: EntitySpec[]): Record<string, Scalar> {
  const out: Record<string, Scalar> = {};
  for (const s of specs) {
    const v = s.value(device);
    if (v === undefined) continue;
    out[s.key] = typeof v === 'boolean' ? (v ? 'ON' : 'OFF') : v;
  }
  return out;
}
