import type { Device, Panel, Scalar } from '@lupusec2ha/core';

/**
 * Declarative entity mapping: which Home Assistant entities a Lupusec device produces.
 * Technical raw values (type, zone, area, status, logmsg, ...) are intentionally not exposed.
 */
export interface EntitySpec {
  /** Unique within the device; also the key in the JSON state payload. */
  key: string;
  component: 'binary_sensor' | 'sensor';
  name: string;
  deviceClass?: string;
  unit?: string;
  stateClass?: 'measurement' | 'total_increasing' | 'total';
  icon?: string;
  category?: 'diagnostic';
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

const alarm = (name: string, deviceClass: string): EntitySpec[] => [
  { key: 'alarm', component: 'binary_sensor', name, deviceClass, value: val('alarm_status_ex') },
];

const MODE_NAMES = ['manual', 'auto', 'off'];

const temperature = (key = 'temperature', name = 'Temperature', source = 'actual_temperature'): EntitySpec => ({
  key, component: 'sensor', name, deviceClass: 'temperature', unit: '°C', stateClass: 'measurement', value: val(source),
});

const NUKI_STATES: Record<number, string> = { 0: 'open', 1: 'locked', 3: 'unlocked' };

const FAMILY: Record<string, EntitySpec[]> = {
  type_contact: [
    { key: 'contact', component: 'binary_sensor', name: 'Contact', deviceClass: 'opening', value: val('status_ex') },
    { key: 'alarm', component: 'binary_sensor', name: 'Alarm', deviceClass: 'safety', enabledByDefault: false, value: val('alarm_status_ex') },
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
  // Read-only for now; becomes switch/light/cover/climate/lock together with command handling (M2).
  type_switch: [{ key: 'switch', component: 'binary_sensor', name: 'State', deviceClass: 'power', value: val('status_ex') }],
  type_pswitch: [{ key: 'switch', component: 'binary_sensor', name: 'State', deviceClass: 'power', value: val('status_ex') }],
  type_switch_power: [
    { key: 'switch', component: 'binary_sensor', name: 'State', deviceClass: 'power', value: val('status_ex') },
    { key: 'power', component: 'sensor', name: 'Power', deviceClass: 'power', unit: 'W', stateClass: 'measurement', value: val('power') },
    { key: 'energy', component: 'sensor', name: 'Energy', deviceClass: 'energy', unit: 'kWh', stateClass: 'total_increasing', value: val('powertotal') },
  ],
  type_electric_meter: [
    { key: 'power', component: 'sensor', name: 'Power', deviceClass: 'power', unit: 'W', stateClass: 'measurement', value: val('power') },
    { key: 'energy', component: 'sensor', name: 'Energy', deviceClass: 'energy', unit: 'kWh', stateClass: 'total_increasing', value: val('powertotal') },
  ],
  type_dimmer: [
    { key: 'switch', component: 'binary_sensor', name: 'State', deviceClass: 'power', value: val('status_ex') },
    { key: 'level', component: 'sensor', name: 'Brightness', unit: '%', icon: 'mdi:brightness-6', stateClass: 'measurement', value: val('level') },
  ],
  type_hue: [
    { key: 'switch', component: 'binary_sensor', name: 'State', deviceClass: 'power', value: val('status_ex') },
    { key: 'level', component: 'sensor', name: 'Brightness', unit: '%', icon: 'mdi:brightness-6', stateClass: 'measurement', value: val('level') },
  ],
  type_shutter: [{ key: 'level', component: 'sensor', name: 'Position', unit: '%', icon: 'mdi:window-shutter', stateClass: 'measurement', value: val('level') }],
  type_thermostat: [
    temperature(),
    { key: 'setpoint', component: 'sensor', name: 'Target temperature', deviceClass: 'temperature', unit: '°C', stateClass: 'measurement', value: val('set_temperature') },
    { key: 'valve', component: 'sensor', name: 'Valve position', unit: '%', icon: 'mdi:valve', stateClass: 'measurement', value: val('valve') },
    {
      key: 'mode', component: 'sensor', name: 'Mode', deviceClass: 'enum', icon: 'mdi:thermostat', options: MODE_NAMES,
      value: d => (d.values.off === true ? 'off' : typeof d.values.mode === 'number' ? MODE_NAMES[d.values.mode] : undefined),
    },
  ],
  type_nuki: [
    {
      key: 'lock', component: 'sensor', name: 'Lock state', deviceClass: 'enum', icon: 'mdi:door-closed-lock',
      options: ['open', 'locked', 'unlocked'],
      value: d => (typeof d.values.nuki_state === 'number' ? NUKI_STATES[d.values.nuki_state] : undefined),
    },
  ],
};

/** All entities this device produces right now (entities without a value are omitted). */
export function specsFor(device: Device, exposeDiagnostics: boolean): EntitySpec[] {
  const family = FAMILY[device.family] ?? [];
  const all = exposeDiagnostics ? [...family, ...DIAGNOSTICS] : family;
  return all.filter(s => s.value(device) !== undefined);
}

// ---- Control panel ------------------------------------------------------------------------

const MODES = ['disarmed', 'armed', 'home1', 'home2', 'home3'];
const mode = (area: 1 | 2) => (d: Device): Scalar | undefined => {
  const m = d.values[`mode${area}`];
  return typeof m === 'number' ? MODES[m] : undefined;
};

const PANEL: EntitySpec[] = [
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
  return { id: PANEL_ID, type: -1, typeName: 'Control panel', family: 'panel', name: 'Lupusec panel', values: v };
}

export function panelSpecs(device: Device, exposeDiagnostics: boolean): EntitySpec[] {
  return PANEL.filter(s => (exposeDiagnostics || !s.category) && s.value(device) !== undefined);
}
