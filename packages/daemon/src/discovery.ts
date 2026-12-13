import type { Device, Scalar } from '@lupusec2ha/core';
import { PANEL_ID, type EntitySpec } from './mapping.js';

export interface TopicConfig {
  baseTopic: string;
  discoveryPrefix: string;
  instance: string;
  version: string;
  /** Set when an alarm code is configured (see `CmdTopics.alarmPin`). */
  alarmPin?: 'REMOTE_CODE' | 'REMOTE_CODE_TEXT';
  /** Address of the panel's web interface; Home Assistant shows it as "Visit" link on every device. */
  panelUrl?: string;
}

/** `RF:025b2510` -> `RF_025b2510` (safe for topics and object ids). */
export function safeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export const nodeId = (c: TopicConfig, deviceId: string): string => `lupusec2ha_${c.instance}_${safeId(deviceId)}`;
export const statusTopic = (c: TopicConfig): string => `${c.baseTopic}/${c.instance}/status`;
export const stateTopic = (c: TopicConfig, deviceId: string): string => `${c.baseTopic}/${c.instance}/${safeId(deviceId)}/state`;
export const configTopic = (c: TopicConfig, deviceId: string): string => `${c.discoveryPrefix}/device/${nodeId(c, deviceId)}/config`;

export const cmdTopic = (c: TopicConfig, deviceId: string, name: string): string => `${c.baseTopic}/${c.instance}/${safeId(deviceId)}/cmd/${name}`;
export const cmdSubscription = (c: TopicConfig): string => `${c.baseTopic}/${c.instance}/+/cmd/+`;
export const stateSubscription = (c: TopicConfig): string => `${c.baseTopic}/${c.instance}/+/state`;

/** `lupusec2ha/<instance>/<safeId>/cmd/<name>` -> { safeId, name } */
export function parseCmdTopic(c: TopicConfig, topic: string): { safeId: string; name: string } | undefined {
  const prefix = `${c.baseTopic}/${c.instance}/`;
  if (!topic.startsWith(prefix)) return undefined;
  const parts = topic.slice(prefix.length).split('/');
  return parts.length === 3 && parts[1] === 'cmd' ? { safeId: parts[0], name: parts[2] } : undefined;
}

/** Components whose current state is read with `value_template` (light uses `state_value_template`). */
const TEMPLATED = new Set(['binary_sensor', 'sensor', 'switch', 'lock', 'alarm_control_panel', 'number']);

/** Device-based discovery payload (one message per device, several components). */
export function buildDiscovery(c: TopicConfig, device: Device, specs: EntitySpec[]): Record<string, unknown> {
  const node = nodeId(c, device.id);
  const isPanel = device.id === PANEL_ID;
  const components: Record<string, unknown> = {};
  for (const s of specs) {
    const state = stateTopic(c, device.id);
    const comp: Record<string, unknown> = {
      platform: s.component,
      name: s.name === '' ? null : s.name,
      unique_id: `${node}_${s.key}`,
    };
    // The state topic is set per component (not shared) because covers have no state topic.
    if (s.component !== 'cover' && s.component !== 'button') comp.state_topic = state;
    // A value that is missing for the moment gives "None", which Home Assistant takes as "unknown".
    if (TEMPLATED.has(s.component)) comp.value_template = `{{ value_json.${s.key} | default(none) }}`;
    if (s.component === 'light') comp.state_value_template = `{{ value_json.${s.key} | default(none) }}`;
    if (s.deviceClass) comp.device_class = s.deviceClass;
    if (s.unit) comp.unit_of_measurement = s.unit;
    if (s.stateClass) comp.state_class = s.stateClass;
    if (s.icon) comp.icon = s.icon;
    if (s.category) comp.entity_category = s.category;
    if (s.enabledByDefault === false) comp.enabled_by_default = false;
    if (s.options) comp.options = s.options;
    if (s.discovery) {
      const extra = s.discovery({ cmd: n => cmdTopic(c, device.id, n), state, alarmPin: c.alarmPin });
      for (const [k, v] of Object.entries(extra)) {
        if (v === undefined) delete comp[k];
        else comp[k] = v;
      }
    }
    components[s.key] = comp;
  }
  const dev: Record<string, unknown> = {
    identifiers: [node],
    name: device.name,
    manufacturer: 'Lupus Electronic',
    model: device.typeName,
  };
  if (c.panelUrl) dev.configuration_url = c.panelUrl;
  if (!isPanel) {
    dev.serial_number = device.id;
    if (device.panelId !== device.id) dev.hw_version = device.panelId;
    dev.via_device = nodeId(c, device.parentId ?? PANEL_ID);
  }
  return {
    device: dev,
    origin: { name: 'lupusec2ha', sw_version: c.version, support_url: 'https://github.com/schmupu/lupusec2ha' },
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
    for (const [k, fn] of Object.entries(s.extra ?? {})) {
      const x = fn(device);
      if (x !== undefined) out[k] = typeof x === 'boolean' ? (x ? 'ON' : 'OFF') : x;
    }
  }
  return out;
}
