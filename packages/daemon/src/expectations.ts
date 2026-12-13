import type { Command, Device, Scalar, Snapshot } from '@lupusec2ha/core';
import { PANEL_ID } from './mapping.js';

/**
 * The panel reports a changed value only some time after a command, and a poll that was already under
 * way when the command was sent can return the old value. Without countermeasures an entity would jump
 * back to the old value and forward again. So a command registers the values it should produce; they are
 * shown until the panel confirms them or the hold time is over (then the panel's value wins again).
 */
export interface Expected {
  id: string;
  key: string;
  value: Scalar;
  /** Values this close to the expected one count as confirmed (colour and temperature are converted lossy). */
  tolerance?: number;
  /** Other values of the panel that confirm the expectation as well (an unlocked door that is open reads "open"). */
  also?: Scalar[];
}

interface Item extends Expected {
  /** `Infinity` while the command is under way, afterwards the end of the hold time. */
  until: number;
  since: number;
}

/** An expectation whose command never reported back is dropped after this time, in ms (a safety net). */
const MAX_IN_FLIGHT_MS = 120_000;

export class Expectations {
  private items = new Map<string, Item>();

  constructor(
    private readonly holdMs = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Expect values; they are held without a time limit until `release` (the command is in flight). */
  expect(list: Expected[]): void {
    for (const e of list) this.items.set(`${e.id}|${e.key}`, { ...e, until: Infinity, since: this.now() });
  }

  /**
   * The command is done: keep the values for the hold time, then let the panel decide.
   * An expectation that a newer command has replaced meanwhile is left alone.
   */
  release(list: Expected[], holdMs = this.holdMs): void {
    for (const e of list) {
      const item = this.items.get(`${e.id}|${e.key}`);
      if (item && item.value === e.value) item.until = this.now() + holdMs;
    }
  }

  /** The command failed or is obsolete: forget its expectations (not those of a newer command). */
  cancel(list: Expected[]): void {
    for (const e of list) {
      const k = `${e.id}|${e.key}`;
      if (this.items.get(k)?.value === e.value) this.items.delete(k);
    }
  }

  /** All these expectations are still the current ones (no newer command has replaced them). */
  holds(list: Expected[]): boolean {
    return list.every(e => this.items.get(`${e.id}|${e.key}`)?.value === e.value);
  }

  get size(): number {
    return this.items.size;
  }

  /** A view of the snapshot with the expected values applied. The input is not modified. */
  apply(snapshot: Snapshot): Snapshot {
    if (this.items.size === 0) return snapshot;
    const devices = new Map(snapshot.devices);
    const panel = { ...snapshot.panel, modes: { ...snapshot.panel.modes } };
    for (const [k, item] of this.items) {
      const real = item.id === PANEL_ID ? panel.modes[item.key === 'mode2' ? 2 : 1] : devices.get(item.id)?.values[item.key];
      // While the command is under way the panel cannot confirm anything. What it reports then is the state from
      // before the command, and with "on" still running and "off" already waiting that state equals the expected
      // "off" by chance: taking it as confirmation would let the result of "on" show through afterwards.
      const inFlight = item.until === Infinity;
      if (inFlight && this.now() - item.since > MAX_IN_FLIGHT_MS) {
        this.items.delete(k);
        continue;
      }
      if (!inFlight && real !== undefined && (close(real, item.value, item.tolerance) || item.also?.includes(real))) {
        this.items.delete(k); // confirmed
        continue;
      }
      if (this.now() > item.until) {
        this.items.delete(k); // not confirmed in time: the panel's value is the truth
        continue;
      }
      if (item.id === PANEL_ID) {
        panel.modes[item.key === 'mode2' ? 2 : 1] = item.value as number;
        continue;
      }
      const d = devices.get(item.id);
      if (d) devices.set(item.id, { ...d, values: { ...d.values, [item.key]: item.value } } as Device);
    }
    return { ...snapshot, devices, panel };
  }
}

function close(a: Scalar, b: Scalar, tolerance = 0): boolean {
  return typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= tolerance : a === b;
}

/**
 * Stand-ins for the raw lock state while a command is under way (the panel itself knows 0, 1 and 3).
 * Opening the door shows "unlocking" as well: Home Assistant's HomeKit bridge knows locking and unlocking,
 * but turns "opening" and "open" into "unknown" in Apple Home.
 */
export const NUKI_MOVING = { lock: 101, open: 103, unlock: 103 } as const;

/** The lock state the panel reports once a lock command is done; `open` leaves the state to the panel. */
export function lockResult(device: Device | undefined, action: 'lock' | 'unlock' | 'open'): Expected[] {
  if (!device || action === 'open') return [];
  return action === 'lock' ? [{ id: device.id, key: 'nuki_state', value: 1 }] : [{ id: device.id, key: 'nuki_state', value: 3, also: [0] }];
}

/** Values a command should produce (what the panel reports once it is done). */
export function expectedBy(device: Device | undefined, cmd: Command): Expected[] {
  const id = device?.id;
  switch (cmd.kind) {
    case 'power':
      return id ? [{ id, key: 'status_ex', value: cmd.on }] : [];
    case 'brightness': {
      const level = Math.min(100, Math.max(0, Math.round(cmd.percent)));
      return id ? [{ id, key: 'level', value: level }, { id, key: 'status_ex', value: level > 0 }] : [];
    }
    case 'color':
      return id ? [{ id, key: 'status_ex', value: true }, { id, key: 'hue', value: cmd.hue, tolerance: 3 }, { id, key: 'sat', value: cmd.sat, tolerance: 3 }, { id, key: 'hue_cmode', value: 0 }] : [];
    case 'colorTemp':
      return id ? [{ id, key: 'status_ex', value: true }, { id, key: 'ctempk', value: cmd.kelvin, tolerance: 60 }, { id, key: 'hue_cmode', value: 2 }] : [];
    case 'setpoint':
      return id ? [{ id, key: 'set_temperature', value: Math.round(2 * Math.min(30, Math.max(4.5, cmd.celsius))) / 2 }] : [];
    case 'thermoMode':
      if (!id) return [];
      return cmd.mode === 'off'
        ? [{ id, key: 'off', value: true }]
        : [{ id, key: 'off', value: false }, { id, key: 'mode', value: cmd.mode === 'auto' ? 1 : 0 }];
    case 'thermoOffset':
      return id ? [{ id, key: 'thermo_offset', value: Math.min(2.5, Math.max(-2.5, Math.round(2 * cmd.celsius) / 2)) }] : [];
    case 'lock':
      // While the lock moves (the panel answers only when it has finished) the entity shows locking or unlocking.
      return id ? [{ id, key: 'nuki_state', value: NUKI_MOVING[cmd.action] }] : [];
    case 'arm':
      return [{ id: PANEL_ID, key: `mode${cmd.area}`, value: cmd.mode }];
    default:
      return [];
  }
}
