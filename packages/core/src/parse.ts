import { deviceTypeInfo } from './devicetypes.js';
import type { Device, Panel, RawRow, Scalar } from './types.js';
import { ctempToKelvin, hueToDegree, msgNumber, round, satToPercent, toBool, toNumber } from './util.js';

/**
 * Normalise one raw device row (list rows merged with edit-form fields).
 * Ported from device_mapping_all() of iobroker.lupusec v2.0.8, without any
 * dependency on the ioBroker state store.
 */
export function normalizeDevice(raw: RawRow): Device | undefined {
  const id = str(raw.id ?? raw.sid);
  const type = toNumber(raw.type ?? raw.stype);
  if (!id || type === undefined) return undefined;
  const info = deviceTypeInfo(type);
  const status = typeof raw.status === 'string' ? raw.status : undefined;
  const v: Record<string, Scalar | undefined> = {};

  // Signal strength: "{WEB_MSG_...}9" -> 9. A device is reachable if the value is > 0.
  const rssi = parseRssi(raw.rssi);
  if (rssi !== undefined) {
    v.rssi = rssi;
    v.reachable = rssi > 0;
  }

  v.battery_ok = toBool(raw.battery_ok);
  v.tamper_ok = toBool(raw.tamper_ok);
  v.cond_ok = toBool(raw.cond_ok);
  v.status_ex = toBool(raw.status_ex);
  if (raw.alarm_status !== undefined) v.alarm_status_ex = Boolean(raw.alarm_status);
  // What kind of alarm it is, e.g. "doorbell" for a motion detector that only rings, "none" while there is none.
  if (typeof raw.alarm_status === 'string') v.alarm_type = alarmType(raw.alarm_status);
  v.bypass = toBool(raw.bypass);

  // Human readable status: "{WEB_MSG_DC_CLOSE}" -> "CLOSE"
  if (status !== undefined) {
    const m = /\{WEB_MSG_(?:DC|DL)_(.+?)\}/.exec(status);
    v.status = m ? m[1] : status;
  }

  switch (info.family) {
    case 'type_raumsensor20':
    case 'type_raumsensor54':
    case 'type_lightsensor': {
      v.actual_temperature = msgNumber(status, 'TS_DEGREE');
      const hum = msgNumber(status, 'RH_HUMIDITY');
      if (hum !== undefined) v.actual_humidity = Math.min(100, Math.max(0, hum));
      v.actual_lux = msgNumber(status, 'LM_LUX');
      v.actual_wind_angle = msgNumber(status, 'WIND_ANGLE');
      v.actual_wind_strength = msgNumber(status, 'WIND_STRENGTH');
      v.actual_gust_strength = msgNumber(status, 'GUST_STRENGTH');
      v.actual_air_pressure = msgNumber(status, 'PRESSURE');
      v.actual_noise = msgNumber(status, 'NOISE');
      v.actual_co2 = msgNumber(status, 'CO2');
      break;
    }
    case 'type_switch':
    case 'type_pswitch':
    case 'type_switch_power':
    case 'type_electric_meter': {
      // Real panels report the switch state only as token in the status text: {WEB_MSG_PSS_ON} / {WEB_MSG_PSS_OFF}.
      const sw = /\{WEB_MSG_PSS_(ON|OFF)\}/.exec(status ?? '');
      if (sw) v.status_ex = sw[1] === 'ON';
      v.power = msgNumber(status, 'PSM_POWER');
      v.powertotal = msgNumber(status, 'POWER_METER_ENERGY');
      break;
    }
    case 'type_dimmer':
    case 'type_hue': {
      const m = /\{WEB_MSG_DIMMER_(ON|OFF)\}/.exec(status ?? '');
      if (m) v.status_ex = m[1] === 'ON';
      const level = dimLevel(raw.level, status);
      if (level !== undefined) v.level = level;
      const hue = toNumber(raw.hue);
      if (hue !== undefined) v.hue = hueToDegree(hue);
      const sat = toNumber(raw.sat);
      if (sat !== undefined) v.sat = satToPercent(sat);
      // ZCL colour mode: 0 = hue/saturation, 2 = colour temperature
      const cmode = toNumber(raw.hue_cmode);
      if (cmode !== undefined) v.hue_cmode = cmode;
      const ctemp = toNumber(raw.ctemp);
      if (ctemp !== undefined) {
        v.ctemp = ctemp;
        v.ctempk = ctempToKelvin(ctemp);
      }
      break;
    }
    case 'type_shutter': {
      // -1 means "unknown" (also reported for devices that are not paired).
      const level = toNumber(raw.level);
      if (level !== undefined && level >= 0) v.level = level;
      break;
    }
    case 'type_thermostat': {
      v.actual_temperature = msgNumber(status, 'TS_DEGREE');
      v.valve = msgNumber(status, 'TRV_VALVE');
      v.set_temperature = msgNumber(status, 'TRV_SETPOINT');
      v.off = /\{WEB_MSG_TRV_OFF\}/.test(status ?? '');
      const mode = /\{WEB_MSG_TRV_(AUTO|MANUAL)\}/.exec(status ?? '');
      if (mode) v.mode = mode[1] === 'AUTO' ? 1 : 0;
      const off = toNumber(raw.thermo_offset);
      if (off !== undefined) v.thermo_offset = round(off / 10, 0.5);
      break;
    }
    case 'type_nuki': {
      // Raw lock state: 1 locked, 3 unlocked (0 "open" is derived from a linked door contact).
      v.nuki_state = toNumber(raw.nuki);
      // The panel reports no radio signal for the Nuki; it is a bridge device. Whether the bridge answers
      // is found out by the poller (see LupusecClient.nukiBridgeReachable).
      delete v.rssi;
      delete v.reachable;
      break;
    }
    default:
      break;
  }

  // Drop undefined entries so that consumers can use `in`.
  for (const k of Object.keys(v)) if (v[k] === undefined) delete v[k];

  return {
    id,
    panelId: id,
    type,
    typeName: info.name,
    family: info.family,
    name: str(raw.name ?? raw.sname) ?? id,
    area: toNumber(raw.area ?? raw.sarea),
    zone: toNumber(raw.zone ?? raw.szone),
    values: v,
  };
}

const pad = (n: number, width: number): string => String(n).padStart(width, '0');

/** `<area>-<zone>-<type>`, e.g. `1-046-74`. Without area and zone the panel id is used. */
export function stableId(d: Pick<Device, 'panelId' | 'area' | 'zone' | 'type'>): string {
  if (d.area === undefined || d.zone === undefined) return d.panelId;
  return `${d.area}-${pad(d.zone, 3)}-${pad(d.type, 2)}`;
}

/**
 * Key the devices by their stable id. Should two devices end up with the same id (a configuration problem),
 * the later one by panel id gets a numbered suffix so that none of them is lost.
 */
export function rekeyDevices(byPanelId: Map<string, Device>, onClash?: (id: string, panelId: string) => void): Map<string, Device> {
  const out = new Map<string, Device>();
  for (const panelId of [...byPanelId.keys()].sort()) {
    const d = byPanelId.get(panelId)!;
    let id = stableId(d);
    for (let n = 2; out.has(id); n++) {
      onClash?.(id, panelId);
      id = `${stableId(d)}-${n}`;
    }
    out.set(id, { ...d, id });
  }
  return out;
}

/**
 * A universal IR remote holds up to 5 appliances with 8 buttons each. Every appliance becomes a device of its own
 * (`<remote id>-a<N>`). The buttons are not fixed: every button that has a name in the panel is a value `mode_<n>`
 * (the number the panel expects when the button is pressed). Appliances without any named button are left out.
 */
export function irApplianceDevices(raw: RawRow, remote: Device): Device[] {
  const out: Device[] = [];
  for (let a = 1; a <= 5; a++) {
    const values: Record<string, Scalar | undefined> = {};
    for (let b = 1; b <= 8; b++) {
      const n = 16 * a + b;
      const label = str(raw[`mode_name_${n}`])?.trim();
      if (label && label !== '-') values[`mode_${n}`] = label;
    }
    if (Object.keys(values).length === 0) continue;
    const name = str(raw[`appliance_${a}`])?.trim() || `Appliance ${a}`;
    out.push({
      id: `${remote.id}-a${a}`,
      panelId: remote.panelId,
      type: remote.type,
      typeName: 'IR appliance',
      family: 'type_ir_appliance',
      name: `${remote.name} ${name}`,
      area: remote.area,
      zone: remote.zone,
      parentId: remote.id,
      values,
    });
  }
  return out;
}

/** Brightness in percent. -1 means unknown; the status text ("{WEB_MSG_DIMMER_ON} 80") is the fallback. */
function dimLevel(raw: unknown, status: string | undefined): number | undefined {
  const level = toNumber(raw);
  if (level !== undefined && level >= 0) return level;
  const m = /\{WEB_MSG_DIMMER_(?:ON|OFF)\}\s*(\d+)/.exec(status ?? '');
  return m ? Number(m[1]) : undefined;
}

/** `{WEB_MSG_DOORBELL}` or `DOORBELL` -> `doorbell`; an empty text -> `none`. */
function alarmType(text: string): string {
  const m = /\{(?:WEB_MSG_)?(.+?)\}/.exec(text);
  return (m ? m[1]! : text).trim().toLowerCase().replace(/\s+/g, '_') || 'none';
}

function parseRssi(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number') return value;
  const m = /\{WEB_MSG_(.+?)\}(.*)/.exec(String(value));
  if (m) {
    const n = Number((m[2] ?? '').trim());
    return Number.isNaN(n) ? 0 : n;
  }
  const n = Number(value);
  return Number.isNaN(n) ? 0 : n;
}

function str(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  const s = String(v);
  return s === '' ? undefined : s;
}

/** Normalise the response of /action/panelCondGet. */
export function normalizePanel(data: unknown): Panel {
  const d = (data ?? {}) as { updates?: RawRow; forms?: { pcondform1?: RawRow; pcondform2?: RawRow } };
  const u = d.updates ?? {};
  const rssi = toNumber(u.rssi);
  return {
    modes: {
      1: toNumber(d.forms?.pcondform1?.mode),
      2: toNumber(d.forms?.pcondform2?.mode),
    },
    alarmEx: toNumber(u.alarm_ex),
    doorContactsClosed: toBool(u.dc_ex),
    batteryOk: toBool(u.battery_ok),
    tamperOk: toBool(u.tamper_ok),
    interferenceOk: toBool(u.interference_ok),
    acOk: toBool(u.ac_activation_ok),
    gsmOk: toBool(u.sig_gsm_ok),
    rssi,
    reachable: rssi === undefined ? undefined : rssi > 0,
  };
}

/**
 * Nuki door link: if the lock is "unlocked" (3) and the linked door contact is open,
 * report state 0 ("open"), exactly like iobroker.lupusec does.
 */
export function applyNukiDoorLink(devices: Map<string, Device>, links: Record<string, string>): void {
  // The ids may be the panel ids (`NK:1ba3d1e4`) or the serial numbers Home Assistant shows (`1-036-57`).
  const find = (key: string): Device | undefined => devices.get(key) ?? [...devices.values()].find(d => stableId(d) === key);
  for (const [nukiId, doorId] of Object.entries(links)) {
    const nuki = find(nukiId);
    const door = find(doorId);
    if (!nuki || nuki.values.nuki_state === undefined) continue;
    if (nuki.values.nuki_state === 3 && door?.values.status_ex === true) {
      nuki.values.nuki_state = 0;
    }
  }
}
