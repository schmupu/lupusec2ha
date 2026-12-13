import type { LupusecClient } from './client.js';
import type { Device } from './types.js';
import { degreeToHue, kelvinToCtemp, percentToSat } from './util.js';

/** Neutral control commands; nothing here knows about Home Assistant or MQTT. */
export type Command =
  | { kind: 'power'; on: boolean; minutes?: number }
  | { kind: 'brightness'; percent: number }
  | { kind: 'color'; hue: number; sat: number; minutes?: number }
  | { kind: 'colorTemp'; kelvin: number; minutes?: number }
  | { kind: 'shutter'; action: 'up' | 'down' | 'stop' }
  | { kind: 'setpoint'; celsius: number }
  | { kind: 'thermoMode'; mode: 'off' | 'manual' | 'auto' }
  /** Correction of the temperature the thermostat measures, -2.5 to 2.5 °C in half degrees. */
  | { kind: 'thermoOffset'; celsius: number }
  | { kind: 'lock'; action: 'lock' | 'unlock' | 'open' }
  | { kind: 'arm'; area: 1 | 2; mode: 0 | 1 | 2 | 3 | 4 }
  /** Press a button of an IR appliance; `mode` is the button number of the panel (17..24, 33..40, ...). */
  | { kind: 'ir'; mode: number };

export interface Action {
  path: string;
  form: Record<string, string | number>;
}

const SWITCHES = new Set(['type_switch', 'type_pswitch', 'type_switch_power', 'type_dimmer', 'type_hue']);

function need(device: Device | undefined, families: Set<string> | string[], cmd: string): Device {
  const set = families instanceof Set ? families : new Set(families);
  if (!device || !set.has(device.family)) throw new Error(`Command "${cmd}" is not supported for ${device?.id ?? 'this target'}`);
  return device;
}

function exec(device: Device, extra: string): Action {
  if (device.area === undefined || device.zone === undefined) throw new Error(`Device ${device.id} has no area/zone`);
  return { path: '/action/haExecutePost', form: { exec: `a=${device.area}&z=${device.zone}&${extra}` } };
}

const pd = (minutes?: number): string => (minutes ? `:${Math.round(minutes * 60)}` : '');

/** Translate a command into the panel requests that carry it out (pure, no I/O). */
export function planCommand(device: Device | undefined, cmd: Command): Action[] {
  switch (cmd.kind) {
    case 'power': {
      const d = need(device, SWITCHES, cmd.kind);
      return [exec(d, `sw=${cmd.on ? 'on' : 'off'}&pd=${pd(cmd.minutes)}`)];
    }
    case 'brightness': {
      const d = need(device, ['type_dimmer', 'type_hue'], cmd.kind);
      const level = Math.min(100, Math.max(0, Math.round(cmd.percent)));
      return [{ path: '/action/deviceSwitchDimmerPost', form: { id: d.panelId, level } }];
    }
    case 'color': {
      const d = need(device, ['type_hue'], cmd.kind);
      return [exec(d, `dimmer=on&hue=${degreeToHue(cmd.hue)},${percentToSat(cmd.sat)},-1,-1,-1&pd=${pd(cmd.minutes)}`)];
    }
    case 'colorTemp': {
      const d = need(device, ['type_hue'], cmd.kind);
      return [exec(d, `dimmer=on&hue=-1,-1,${kelvinToCtemp(cmd.kelvin)},-1,-1&pd=${pd(cmd.minutes)}`)];
    }
    case 'shutter': {
      const d = need(device, ['type_shutter'], cmd.kind);
      const v = { up: 'on', down: 'off', stop: 'stop' }[cmd.action];
      return [exec(d, `shutter=${v}`)];
    }
    case 'setpoint': {
      const d = need(device, ['type_thermostat'], cmd.kind);
      const t = Math.min(30, Math.max(4.5, cmd.celsius));
      // 21 °C -> 2100, 21.5 -> 2150 (half-degree steps)
      return [thermo(d, 't_setpoint', { thermo_setpoint: Math.trunc((100 * Math.round(2 * t)) / 2) })];
    }
    case 'thermoMode': {
      const d = need(device, ['type_thermostat'], cmd.kind);
      if (cmd.mode === 'off') return [thermo(d, 't_mode', { thermo_mode: 0 })];
      const actions: Action[] = [];
      if (d.values.off === true) actions.push(thermo(d, 't_mode', { thermo_mode: 4 }));
      actions.push(thermo(d, 't_schd_setting', { thermo_schd_setting: cmd.mode === 'auto' ? 1 : 0 }));
      return actions;
    }
    case 'thermoOffset': {
      const d = need(device, ['type_thermostat'], cmd.kind);
      const c = Math.min(2.5, Math.max(-2.5, Math.round(2 * cmd.celsius) / 2));
      // -1.5 °C -> -15
      return [thermo(d, 't_offset', { thermo_offset: Math.round(c * 10) })];
    }
    case 'lock': {
      const d = need(device, ['type_nuki'], cmd.kind);
      const action = { unlock: 1, lock: 2, open: 3 }[cmd.action];
      return [{ path: '/action/nukiCmd', form: { id: d.panelId, action } }];
    }
    case 'ir': {
      const d = need(device, ['type_ir_appliance'], cmd.kind);
      if (!(`mode_${cmd.mode}` in d.values)) throw new Error(`${d.id} has no button ${cmd.mode}`);
      return [{ path: '/action/deviceDoUPICPost', form: { id: d.panelId, mode: cmd.mode } }];
    }
    case 'arm':
      return [{ path: '/action/panelCondPost', form: { area: cmd.area, mode: cmd.mode } }];
  }
}

const thermo = (d: Device, act: string, extra: Record<string, number>): Action => ({
  path: '/action/deviceEditThermoPost',
  form: { id: d.panelId, act, ...extra },
});

export interface RunOptions {
  /** Pause between Nuki retries in ms. */
  nukiRetryMs?: number;
  nukiRetries?: number;
  /** A Nuki command is not repeated once this much time has passed since the first try, in ms. */
  nukiBudgetMs?: number;
  /** Timeout of one Nuki request in ms. The panel answers only when the lock has finished moving (10 to 14 s were measured). */
  nukiTimeoutMs?: number;
  /** A command that could not be started within this time is dropped (default 10 s; a Nuki command 20 s, because it may have to wait for the one before it). */
  maxWaitMs?: number;
}

/**
 * Send a command to the panel. Commands of one device run one after the other, commands of different
 * devices next to each other. A command that had to wait too long is dropped (`ExpiredError`): a door
 * that opens or an alarm that is switched off long after the request would be worse than no reaction.
 * A Nuki command is repeated while the bridge does not confirm it (result 1).
 */
export async function runCommand(client: LupusecClient, device: Device | undefined, cmd: Command, opts: RunOptions = {}): Promise<boolean> {
  const actions = planCommand(device, cmd);
  const key = device?.panelId ?? 'panel';
  const maxWaitMs = opts.maxWaitMs ?? (cmd.kind === 'lock' ? 20_000 : 10_000);
  for (const a of actions) {
    if (cmd.kind !== 'lock') {
      await client.post(a.path, a.form, { priority: true, key, maxWaitMs });
      continue;
    }
    const tries = opts.nukiRetries ?? 10;
    const until = Date.now() + (opts.nukiBudgetMs ?? 30_000);
    let ok = false;
    for (let i = 0; i < tries && !ok; i++) {
      const res = await client.post(a.path, a.form, { priority: true, key, maxWaitMs, timeoutMs: opts.nukiTimeoutMs ?? 30_000 });
      ok = (res.data as { result?: number } | undefined)?.result === 1;
      if (ok || i === tries - 1) break;
      const pause = opts.nukiRetryMs ?? 1000;
      if (Date.now() + pause > until) break;
      await new Promise(r => setTimeout(r, pause));
    }
    if (!ok) return false;
  }
  return true;
}
