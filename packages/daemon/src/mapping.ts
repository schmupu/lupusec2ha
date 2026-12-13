import type { Device, Panel, Scalar } from '@lupusec2ha/core';

/** Control categories; `lock` and `alarm` are opt-in because they are security relevant. */
export type Control = 'switch' | 'light' | 'cover' | 'climate' | 'lock' | 'alarm' | 'remote';
export const ALL_CONTROLS: Control[] = ['switch', 'light', 'cover', 'climate', 'lock', 'alarm', 'remote'];
export const DEFAULT_CONTROLS: Control[] = ['switch', 'light', 'cover', 'climate', 'remote'];

/** Topics handed to entities that accept commands. */
export interface CmdTopics {
  /** Command topic for a named command. */
  cmd: (name: string) => string;
  state: string;
  /** An alarm code is configured: Home Assistant asks for it (numeric or text dialog) and hands it to the daemon. */
  alarmPin?: 'REMOTE_CODE' | 'REMOTE_CODE_TEXT';
}

/**
 * Declarative entity mapping: which Home Assistant entities a Lupusec device produces.
 * Technical raw values (type, zone, area, status, logmsg, ...) are intentionally not exposed.
 */
export interface EntitySpec {
  /** Unique within the device; also the key in the JSON state payload. */
  key: string;
  component: 'binary_sensor' | 'sensor' | 'switch' | 'light' | 'cover' | 'climate' | 'lock' | 'alarm_control_panel' | 'button' | 'number';
  /** Empty string: the entity takes the name of the device. */
  name: string;
  /** Entity accepts commands; only present when this control is enabled. */
  control?: Control;
  /** Read-only entity that is superseded (hidden) when this control is enabled. */
  hiddenBy?: Control;
  /** Present even if `value` is undefined (e.g. a shutter whose position is unknown). */
  always?: boolean;
  /** Further keys for the state payload (used by lights and thermostats). */
  extra?: Record<string, (d: Device) => Scalar | undefined>;
  /** Component specific discovery fields; an `undefined` value removes a default field. */
  discovery?: (t: CmdTopics) => Record<string, unknown>;
  deviceClass?: string;
  unit?: string;
  stateClass?: 'measurement' | 'total_increasing' | 'total';
  icon?: string;
  category?: 'diagnostic' | 'config';
  enabledByDefault?: boolean;
  /** For enum sensors. */
  options?: string[];
  /** Value for the entity. Booleans are published as ON/OFF. undefined = entity is omitted. */
  value: (d: Device) => Scalar | undefined;
}

const inv = (v: Scalar | undefined): boolean | undefined => (typeof v === 'boolean' ? !v : undefined);
const val = (key: string) => (d: Device) => d.values[key];

const DIAGNOSTICS: EntitySpec[] = [
  { key: 'battery', component: 'binary_sensor', name: 'Battery', deviceClass: 'battery', category: 'diagnostic', value: d => inv(d.values.battery_ok) },
  { key: 'tamper', component: 'binary_sensor', name: 'Tamper', deviceClass: 'tamper', category: 'diagnostic', value: d => inv(d.values.tamper_ok) },
  { key: 'connectivity', component: 'binary_sensor', name: 'Connectivity', deviceClass: 'connectivity', category: 'diagnostic', value: val('reachable') },
  { key: 'signal', component: 'sensor', name: 'Signal strength', icon: 'mdi:signal', stateClass: 'measurement', category: 'diagnostic', enabledByDefault: false, value: val('rssi') },
  { key: 'condition', component: 'binary_sensor', name: 'Condition', deviceClass: 'problem', category: 'diagnostic', enabledByDefault: false, value: d => inv(d.values.cond_ok) },
];

// The kind of alarm as text ("doorbell", "burglar", ..., "none"); a detail for those who need it, so off by default.
const ALARM_TYPE: EntitySpec = {
  key: 'alarm_type', component: 'sensor', name: 'Alarm type', icon: 'mdi:alarm-light-outline', category: 'diagnostic', enabledByDefault: false, value: val('alarm_type'),
};

const alarm = (name: string, deviceClass: string): EntitySpec[] => [
  { key: 'alarm', component: 'binary_sensor', name, deviceClass, value: val('alarm_status_ex') },
  ALARM_TYPE,
];

const MODE_NAMES = ['manual', 'auto', 'off'];

const temperature = (key = 'temperature', name = 'Temperature', source = 'actual_temperature'): EntitySpec => ({
  key, component: 'sensor', name, deviceClass: 'temperature', unit: '°C', stateClass: 'measurement', value: val(source),
});

const NUKI_STATES: Record<number, string> = { 0: 'open', 1: 'locked', 3: 'unlocked' };

// 101 and 103 stand for a lock command under way (see NUKI_MOVING in expectations.ts).
const NUKI_CONTROL_STATES: Record<number, string> = { 0: 'OPEN', 1: 'LOCKED', 3: 'UNLOCKED', 101: 'LOCKING', 103: 'UNLOCKING' };

const RELAY: EntitySpec = {
  key: 'relay', component: 'switch', control: 'switch', name: '', deviceClass: 'outlet', value: val('status_ex'),
  discovery: t => ({ command_topic: t.cmd('power') }),
};
/** Switch-on time: with a value above 0 the device switches off by itself that many minutes after it was switched on. */
const switchOnTime = (control: Control): EntitySpec => ({
  key: 'pd', component: 'number', control, name: 'Switch-on time', unit: 'min', icon: 'mdi:timer-outline', category: 'config', value: val('pd'),
  discovery: t => ({ command_topic: t.cmd('pd'), min: 0, max: 180, step: 1, mode: 'box' }),
});
const RELAY_TIME = switchOnTime('switch');
const LIGHT_TIME = switchOnTime('light');

const RELAY_STATE: EntitySpec = { key: 'switch', component: 'binary_sensor', name: 'State', deviceClass: 'power', hiddenBy: 'switch', value: val('status_ex') };

const brightness = (t: CmdTopics): Record<string, unknown> => ({
  command_topic: t.cmd('power'),
  brightness_command_topic: t.cmd('brightness'),
  brightness_scale: 100,
  brightness_state_topic: t.state,
  brightness_value_template: '{{ value_json.level | default(0) }}',
});

const DIMMER: EntitySpec = { key: 'light', component: 'light', control: 'light', name: '', value: val('status_ex'), extra: { level: val('level') }, discovery: brightness };

const HUE: EntitySpec = {
  key: 'light', component: 'light', control: 'light', name: '', value: val('status_ex'),
  extra: { level: val('level'), hue: val('hue'), sat: val('sat'), ctempk: val('ctempk'), cmode: d => (d.values.hue_cmode === 2 ? 'color_temp' : 'hs') },
  discovery: t => ({
    ...brightness(t),
    color_mode_state_topic: t.state,
    color_mode_value_template: '{{ value_json.cmode | default("hs") }}',
    hs_command_topic: t.cmd('color'),
    hs_state_topic: t.state,
    hs_value_template: '{{ value_json.hue | default(0) }},{{ value_json.sat | default(0) }}',
    color_temp_kelvin: true,
    color_temp_command_topic: t.cmd('colortemp'),
    color_temp_state_topic: t.state,
    color_temp_value_template: '{{ value_json.ctempk | default(4000) }}',
    min_kelvin: 2200,
    max_kelvin: 6500,
  }),
};

// The shutter relay reports no usable open/closed state, so the cover works with assumed state.
const COVER: EntitySpec = {
  key: 'cover', component: 'cover', control: 'cover', name: '', deviceClass: 'shutter', always: true, value: () => undefined,
  discovery: t => ({ command_topic: t.cmd('shutter'), payload_open: 'OPEN', payload_close: 'CLOSE', payload_stop: 'STOP', optimistic: true }),
};

const hvacMode = (d: Device): string | undefined =>
  d.values.off === true ? 'off' : typeof d.values.mode === 'number' ? (d.values.mode === 1 ? 'auto' : 'heat') : undefined;

const CLIMATE: EntitySpec = {
  key: 'climate', component: 'climate', control: 'climate', name: '', value: hvacMode,
  extra: {
    target: val('set_temperature'),
    current: val('actual_temperature'),
    action: d => (d.values.off === true ? 'off' : typeof d.values.valve === 'number' && d.values.valve > 0 ? 'heating' : 'idle'),
  },
  discovery: t => ({
    modes: ['off', 'heat', 'auto'],
    mode_command_topic: t.cmd('thermomode'),
    mode_state_topic: t.state,
    mode_state_template: '{{ value_json.climate | default(none) }}',
    temperature_command_topic: t.cmd('setpoint'),
    temperature_state_topic: t.state,
    temperature_state_template: '{{ value_json.target | default(none) }}',
    current_temperature_topic: t.state,
    current_temperature_template: '{{ value_json.current | default(none) }}',
    action_topic: t.state,
    action_template: '{{ value_json.action | default(none) }}',
    min_temp: 4.5,
    max_temp: 30,
    temp_step: 0.5,
    temperature_unit: 'C',
  }),
};

const THERMO_OFFSET: EntitySpec = {
  key: 'offset', component: 'number', control: 'climate', name: 'Temperature offset', unit: '°C', icon: 'mdi:thermometer-plus', category: 'config', value: val('thermo_offset'),
  discovery: t => ({ command_topic: t.cmd('offset'), min: -2.5, max: 2.5, step: 0.5, mode: 'box' }),
};

const LOCK: EntitySpec = {
  key: 'door_lock', component: 'lock', control: 'lock', name: '', icon: 'mdi:door-closed-lock',
  value: d => (typeof d.values.nuki_state === 'number' ? NUKI_CONTROL_STATES[d.values.nuki_state] : undefined),
  discovery: t => ({ command_topic: t.cmd('lock'), payload_lock: 'LOCK', payload_unlock: 'UNLOCK', payload_open: 'OPEN' }),
};

// Home Assistant shows "open" only in the lock's more-info dialog, so it is also offered as a button.
const OPEN_DOOR: EntitySpec = {
  key: 'door_open', component: 'button', control: 'lock', name: 'Open door', icon: 'mdi:door-open', always: true, value: () => undefined,
  discovery: t => ({ command_topic: t.cmd('lock'), payload_press: 'OPEN' }),
};

const FAMILY: Record<string, EntitySpec[]> = {
  type_contact: [
    { key: 'contact', component: 'binary_sensor', name: 'Contact', deviceClass: 'opening', value: val('status_ex') },
    { key: 'alarm', component: 'binary_sensor', name: 'Alarm', deviceClass: 'safety', enabledByDefault: false, value: val('alarm_status_ex') },
    ALARM_TYPE,
  ],
  type_sensor_water: alarm('Water', 'moisture'),
  type_motion: alarm('Motion', 'motion'),
  type_sensor_fire: alarm('Smoke', 'smoke'),
  type_heatdetector: alarm('Heat', 'heat'),
  type_sensor_co: alarm('Carbon monoxide', 'carbon_monoxide'),
  type_sensor_glas: alarm('Glass break', 'vibration'),
  type_shock_sensor: alarm('Shock', 'vibration'),
  type_panic_button: alarm('Panic', 'safety'),
  type_siren: alarm('Alarm', 'safety'),
  type_statusanzeige: alarm('Alarm', 'safety'),
  type_repeater: alarm('Alarm', 'safety'),
  type_smart_switch: alarm('Alarm', 'safety'),
  type_raumsensor54: [
    temperature(),
    { key: 'humidity', component: 'sensor', name: 'Humidity', deviceClass: 'humidity', unit: '%', stateClass: 'measurement', value: val('actual_humidity') },
    { key: 'pressure', component: 'sensor', name: 'Pressure', deviceClass: 'pressure', unit: 'hPa', stateClass: 'measurement', value: val('actual_air_pressure') },
    { key: 'co2', component: 'sensor', name: 'CO₂', deviceClass: 'carbon_dioxide', unit: 'ppm', stateClass: 'measurement', value: val('actual_co2') },
    { key: 'noise', component: 'sensor', name: 'Noise', deviceClass: 'sound_pressure', unit: 'dB', stateClass: 'measurement', value: val('actual_noise') },
    { key: 'wind_speed', component: 'sensor', name: 'Wind speed', deviceClass: 'wind_speed', unit: 'km/h', stateClass: 'measurement', value: val('actual_wind_strength') },
    { key: 'gust_speed', component: 'sensor', name: 'Gust speed', deviceClass: 'wind_speed', unit: 'km/h', stateClass: 'measurement', value: val('actual_gust_strength') },
    { key: 'wind_angle', component: 'sensor', name: 'Wind direction', unit: '°', icon: 'mdi:compass', stateClass: 'measurement', value: val('actual_wind_angle') },
  ],
  type_raumsensor20: [temperature()],
  type_lightsensor: [
    { key: 'illuminance', component: 'sensor', name: 'Illuminance', deviceClass: 'illuminance', unit: 'lx', stateClass: 'measurement', value: val('actual_lux') },
    temperature(),
    { key: 'humidity', component: 'sensor', name: 'Humidity', deviceClass: 'humidity', unit: '%', stateClass: 'measurement', value: val('actual_humidity') },
  ],
  type_switch: [RELAY, RELAY_STATE, RELAY_TIME],
  type_pswitch: [RELAY, RELAY_STATE, RELAY_TIME],
  type_switch_power: [
    RELAY,
    RELAY_STATE,
    RELAY_TIME,
    { key: 'power', component: 'sensor', name: 'Power', deviceClass: 'power', unit: 'W', stateClass: 'measurement', value: val('power') },
    { key: 'energy', component: 'sensor', name: 'Energy', deviceClass: 'energy', unit: 'kWh', stateClass: 'total_increasing', value: val('powertotal') },
  ],
  type_electric_meter: [
    { key: 'power', component: 'sensor', name: 'Power', deviceClass: 'power', unit: 'W', stateClass: 'measurement', value: val('power') },
    { key: 'energy', component: 'sensor', name: 'Energy', deviceClass: 'energy', unit: 'kWh', stateClass: 'total_increasing', value: val('powertotal') },
  ],
  type_dimmer: [
    DIMMER,
    LIGHT_TIME,
    { key: 'switch', component: 'binary_sensor', name: 'State', deviceClass: 'power', hiddenBy: 'light', value: val('status_ex') },
    { key: 'level', component: 'sensor', name: 'Brightness', unit: '%', icon: 'mdi:brightness-6', stateClass: 'measurement', hiddenBy: 'light', value: val('level') },
  ],
  type_hue: [
    HUE,
    LIGHT_TIME,
    { key: 'switch', component: 'binary_sensor', name: 'State', deviceClass: 'power', hiddenBy: 'light', value: val('status_ex') },
    { key: 'level', component: 'sensor', name: 'Brightness', unit: '%', icon: 'mdi:brightness-6', stateClass: 'measurement', hiddenBy: 'light', value: val('level') },
  ],
  type_shutter: [
    COVER,
    { key: 'level', component: 'sensor', name: 'Position', unit: '%', icon: 'mdi:window-shutter', stateClass: 'measurement', value: val('level') },
  ],
  type_thermostat: [
    CLIMATE,
    THERMO_OFFSET,
    temperature(),
    { key: 'setpoint', component: 'sensor', name: 'Target temperature', deviceClass: 'temperature', unit: '°C', stateClass: 'measurement', value: val('set_temperature') },
    { key: 'valve', component: 'sensor', name: 'Valve position', unit: '%', icon: 'mdi:valve', stateClass: 'measurement', value: val('valve') },
    {
      key: 'mode', component: 'sensor', name: 'Mode', deviceClass: 'enum', icon: 'mdi:thermostat', options: MODE_NAMES,
      value: d => (d.values.off === true ? 'off' : typeof d.values.mode === 'number' ? MODE_NAMES[d.values.mode] : undefined),
    },
  ],
  type_nuki: [
    LOCK,
    OPEN_DOOR,
    {
      key: 'lock', component: 'sensor', name: 'Lock state', deviceClass: 'enum', icon: 'mdi:door-closed-lock', hiddenBy: 'lock',
      options: ['open', 'locked', 'unlocked'],
      value: d => (typeof d.values.nuki_state === 'number' ? NUKI_STATES[d.values.nuki_state] : undefined),
    },
  ],
};

/** One button per named button of an IR appliance. Nothing is fixed: a new name in the panel is a new button. */
function irButtons(device: Device): EntitySpec[] {
  return Object.entries(device.values)
    .map(([k, label]) => ({ n: /^mode_(\d+)$/.exec(k)?.[1], label }))
    .filter((b): b is { n: string; label: string } => b.n !== undefined && typeof b.label === 'string')
    .sort((a, b) => Number(a.n) - Number(b.n))
    .map(({ n, label }) => ({
      key: `mode_${n}`, component: 'button' as const, control: 'remote' as const, name: label, icon: 'mdi:remote', always: true, value: () => undefined,
      discovery: (t: CmdTopics) => ({ command_topic: t.cmd('ir'), payload_press: n }),
    }));
}

/**
 * All entities this device produces. An entity appears with its first value. `keep` names the entities
 * that were announced before: they stay even while their value is missing (Home Assistant shows them as
 * unknown), because taking an entity out means announcing the whole device anew.
 */
export function specsFor(device: Device, exposeDiagnostics: boolean, controls: ReadonlySet<Control> = new Set(), keep?: ReadonlySet<string>): EntitySpec[] {
  if (device.family === 'type_ir_appliance') return visible(irButtons(device), device, controls, keep);
  const family = FAMILY[device.family] ?? [];
  const all = exposeDiagnostics ? [...family, ...DIAGNOSTICS] : family.filter(s => s.category !== 'diagnostic');
  return visible(all, device, controls, keep);
}

function visible(specs: EntitySpec[], device: Device, controls: ReadonlySet<Control>, keep?: ReadonlySet<string>): EntitySpec[] {
  return specs.filter(
    s =>
      (!s.control || controls.has(s.control)) &&
      (!s.hiddenBy || !controls.has(s.hiddenBy)) &&
      (s.always || keep?.has(s.key) || s.value(device) !== undefined),
  );
}

// ---- Control panel ------------------------------------------------------------------------

const MODES = ['disarmed', 'armed', 'home1', 'home2', 'home3'];
const mode = (area: 1 | 2) => (d: Device): Scalar | undefined => {
  const m = d.values[`mode${area}`];
  return typeof m === 'number' ? MODES[m] : undefined;
};

/** Home Assistant alarm panel state for one area. */
const armState = (area: 1 | 2) => (d: Device): Scalar | undefined => {
  if (d.values[`alarm${area}`] === true) return 'triggered';
  const m = d.values[`mode${area}`];
  return typeof m === 'number' ? ['disarmed', 'armed_away', 'armed_home', 'armed_night', 'armed_custom_bypass'][m] : undefined;
};

const arm = (area: 1 | 2): EntitySpec => ({
  key: `arm${area}`, component: 'alarm_control_panel', control: 'alarm', name: `Area ${area}`, value: armState(area),
  discovery: t => ({
    command_topic: t.cmd(`arm${area}`),
    // With a code every change asks for it. The daemon checks it (REMOTE_CODE), so it is not part of the discovery message.
    ...(t.alarmPin
      ? { code: t.alarmPin, code_arm_required: true, code_disarm_required: true, command_template: '{{ {"action": action, "code": code} | tojson }}' }
      : { code_arm_required: false, code_disarm_required: false }),
    supported_features: ['arm_away', 'arm_home', 'arm_night', 'arm_custom_bypass'],
  }),
});

const PANEL: EntitySpec[] = [
  arm(1),
  arm(2),
  { key: 'mode1', component: 'sensor', name: 'Area 1 mode', deviceClass: 'enum', icon: 'mdi:shield-home', options: MODES, value: mode(1) },
  { key: 'mode2', component: 'sensor', name: 'Area 2 mode', deviceClass: 'enum', icon: 'mdi:shield-home', options: MODES, value: mode(2) },
  { key: 'alarm1', component: 'binary_sensor', name: 'Alarm area 1', deviceClass: 'safety', value: val('alarm1') },
  { key: 'alarm2', component: 'binary_sensor', name: 'Alarm area 2', deviceClass: 'safety', value: val('alarm2') },
  { key: 'doors_open', component: 'binary_sensor', name: 'Door contacts open', deviceClass: 'opening', value: val('doors_open') },
  { key: 'battery', component: 'binary_sensor', name: 'Battery', deviceClass: 'battery', category: 'diagnostic', value: d => inv(d.values.battery_ok) },
  { key: 'tamper', component: 'binary_sensor', name: 'Tamper', deviceClass: 'tamper', category: 'diagnostic', value: d => inv(d.values.tamper_ok) },
  { key: 'interference', component: 'binary_sensor', name: 'Radio interference', deviceClass: 'problem', category: 'diagnostic', value: d => inv(d.values.interference_ok) },
  { key: 'mains', component: 'binary_sensor', name: 'Mains power failure', deviceClass: 'problem', category: 'diagnostic', value: d => inv(d.values.ac_ok) },
  { key: 'gsm', component: 'binary_sensor', name: 'GSM problem', deviceClass: 'problem', category: 'diagnostic', value: d => inv(d.values.gsm_ok) },
  { key: 'signal', component: 'sensor', name: 'Signal strength', icon: 'mdi:signal', stateClass: 'measurement', category: 'diagnostic', enabledByDefault: false, value: val('rssi') },
];

export const PANEL_ID = 'panel';

/** Represent the control panel as a device so that it goes through the same publishing path. */
export function panelAsDevice(p: Panel): Device {
  const v: Device['values'] = {};
  const set = (k: string, x: Scalar | undefined) => { if (x !== undefined) v[k] = x; };
  set('mode1', p.modes[1]);
  set('mode2', p.modes[2]);
  if (p.alarmEx !== undefined) {
    v.alarm1 = p.alarmEx === 1;
    v.alarm2 = p.alarmEx === 2;
  }
  if (p.doorContactsClosed !== undefined) v.doors_open = !p.doorContactsClosed;
  set('battery_ok', p.batteryOk);
  set('tamper_ok', p.tamperOk);
  set('interference_ok', p.interferenceOk);
  set('ac_ok', p.acOk);
  set('gsm_ok', p.gsmOk);
  set('rssi', p.rssi);
  return { id: PANEL_ID, panelId: PANEL_ID, type: -1, typeName: 'Control panel', family: 'panel', name: 'Lupusec panel', values: v };
}

export function panelSpecs(device: Device, exposeDiagnostics: boolean, controls: ReadonlySet<Control> = new Set(), keep?: ReadonlySet<string>): EntitySpec[] {
  return visible(PANEL.filter(s => exposeDiagnostics || !s.category), device, controls, keep);
}
