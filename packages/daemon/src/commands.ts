import { timingSafeEqual } from 'node:crypto';
import { runCommand, type Command, type Device, type LupusecClient, type RunOptions, type Snapshot } from '@lupusec2ha/core';
import { parseCmdTopic, safeId, type TopicConfig } from './discovery.js';
import { log } from './log.js';
import { expectedBy, lockResult, type Expected, type Expectations } from './expectations.js';
import type { Control } from './mapping.js';

const ARM_MODES: Record<string, 0 | 1 | 2 | 3 | 4> = { DISARM: 0, ARM_AWAY: 1, ARM_HOME: 2, ARM_NIGHT: 3, ARM_CUSTOM_BYPASS: 4 };
const SHUTTER: Record<string, 'up' | 'down' | 'stop'> = { OPEN: 'up', CLOSE: 'down', STOP: 'stop' };
const LOCK: Record<string, 'lock' | 'unlock' | 'open'> = { LOCK: 'lock', UNLOCK: 'unlock', OPEN: 'open' };
const THERMO: Record<string, 'off' | 'manual' | 'auto'> = { off: 'off', heat: 'manual', auto: 'auto' };

/** Commands that already switch a light on. */
const LIGHT_VALUE = new Set(['brightness', 'color', 'colortemp']);

/** Commands that change continuously (sliders) and ON/OFF: while one is under way only the newest value is kept. */
const COALESCED = new Set(['brightness', 'color', 'colortemp', 'setpoint', 'offset', 'power']);

/** Devices that can be switched on for a time (`pd` of the panel). */
const TIMED = new Set(['type_switch', 'type_pswitch', 'type_switch_power', 'type_dimmer', 'type_hue']);

/** How long an expected value is shown after the command is done, in ms, if the panel does not confirm it earlier. */
const HOLD_MS: Partial<Record<Command['kind'], number>> = {
  // The panel shows a new brightness only about 5 s after the command, "on" through the dimmer after about 7 s.
  brightness: 15_000,
  color: 15_000,
  colorTemp: 15_000,
  // ... and a new lock state later still.
  lock: 45_000,
};

interface Job {
  device: Device | undefined;
  command: Command;
  topic: string;
  expected: Expected[];
}

/** Switch-on time in minutes by device id (0 or none: stay on). The panel does not store it, the daemon does. */
export class SwitchOnTimes {
  private minutes = new Map<string, number>();

  get(safeDeviceId: string): number {
    return this.minutes.get(safeDeviceId) ?? 0;
  }

  set(safeDeviceId: string, minutes: number): void {
    if (minutes > 0) this.minutes.set(safeDeviceId, minutes);
    else this.minutes.delete(safeDeviceId);
  }

  /** Take over a value from an earlier run (retained state), unless one was set since the start. */
  restore(safeDeviceId: string, minutes: number): void {
    if (!this.minutes.has(safeDeviceId) && minutes > 0 && minutes <= 180) this.minutes.set(safeDeviceId, minutes);
  }

  /** A view of the snapshot in which every device that can be timed carries its switch-on time as `pd`. */
  apply(snapshot: Snapshot): Snapshot {
    const devices = new Map(snapshot.devices);
    for (const [id, d] of devices) {
      if (TIMED.has(d.family)) devices.set(id, { ...d, values: { ...d.values, pd: this.get(safeId(d.id)) } });
    }
    return { ...snapshot, devices };
  }
}

export interface HandlerOptions {
  controls: ReadonlySet<Control>;
  /** If set, every change of the alarm mode needs this code (sent by Home Assistant with the command). */
  alarmCode?: string;
  /** Values a command should produce are shown until the panel confirms them. */
  expectations?: Expectations;
  /** Switch-on times set in Home Assistant. */
  switchOnTimes?: SwitchOnTimes;
  /** Called as soon as a command is accepted or its expected state changes, so that it can be published at once. */
  onAccepted?: () => void;
  /** Called after a command was sent, to read back the new state. */
  afterCommand: (command: Command) => void;
  /** Timing of the commands (tests). */
  run?: RunOptions;
}

/** Turns MQTT command messages into panel commands. Knows MQTT topics but nothing about Home Assistant entities. */
export class CommandHandler {
  /** Commands under way, and the newest value that arrived meanwhile (by device and command). */
  private running = new Set<string>();
  private pending = new Map<string, Job>();

  constructor(
    private readonly client: LupusecClient,
    private readonly topics: TopicConfig,
    private readonly snapshot: () => Snapshot | undefined,
    private readonly opts: HandlerOptions,
  ) {}

  /** Handle one message; resolves when the command was sent (or dropped). */
  async handle(topic: string, payload: string): Promise<void> {
    const t = parseCmdTopic(this.topics, topic);
    if (!t) return;
    const device = [...(this.snapshot()?.devices.values() ?? [])].find(d => safeId(d.id) === t.safeId);
    if (t.name === 'pd') {
      this.setSwitchOnTime(topic, t.safeId, payload.trim(), device);
      return;
    }
    let parsed: { command: Command; control: Control } | undefined;
    try {
      parsed = this.parse(t.name, payload.trim(), device, t.safeId);
    } catch (e) {
      log.warn(`Ignoring command ${topic}: ${(e as Error).message}`);
      return;
    }
    if (!parsed) {
      // The payload of an alarm command can contain the alarm code, so it is never logged.
      const shown = t.name === 'arm1' || t.name === 'arm2' ? '(payload not logged)' : `= "${payload}"`;
      log.warn(`Ignoring unknown command ${topic} ${shown}`);
      return;
    }
    if (!this.opts.controls.has(parsed.control)) {
      log.warn(`Control "${parsed.control}" is not enabled, ignoring ${topic}`);
      return;
    }
    const lightOn = t.name === 'power' && parsed.control === 'light' && parsed.command.kind === 'power' && parsed.command.on;
    if (device) {
      // HA sends the brightness first and "on" right after it. If a brightness or colour that switches the light on
      // is still waiting or under way, the "on" is not needed (saves a slow round trip, no waiting involved).
      if (lightOn && this.sliderBusy(t.safeId)) {
        log.debug(`Skipping "on" of ${t.safeId}: a brightness or colour command switches it on already`);
        return;
      }
      // "off" makes waiting slider values of this device obsolete (they would switch the light on again afterwards).
      if (parsed.command.kind === 'power' && !parsed.command.on) this.dropWaitingSliders(t.safeId);
    }
    const expected = expectedBy(device, parsed.command);
    this.opts.expectations?.expect(expected);
    this.opts.onAccepted?.();
    const job: Job = { device, command: parsed.command, topic, expected };
    if (COALESCED.has(t.name)) await this.coalesce(`${t.safeId}:${t.name}`, job);
    else await this.send(job);
  }

  stop(): void {
    this.pending.clear();
  }

  /** The switch-on time is kept in the daemon and sent with the next "on". */
  private setSwitchOnTime(topic: string, safeDeviceId: string, payload: string, device: Device | undefined): void {
    const control: Control = device?.family === 'type_dimmer' || device?.family === 'type_hue' ? 'light' : 'switch';
    const minutes = Number(payload);
    if (!device || !TIMED.has(device.family) || payload === '' || !Number.isFinite(minutes) || minutes < 0 || minutes > 180) {
      log.warn(`Ignoring command ${topic} = "${payload}"`);
      return;
    }
    if (!this.opts.controls.has(control)) {
      log.warn(`Control "${control}" is not enabled, ignoring ${topic}`);
      return;
    }
    this.opts.switchOnTimes?.set(safeDeviceId, Math.round(minutes));
    log.info(`Switch-on time of ${safeDeviceId}: ${Math.round(minutes)} min`);
    this.opts.onAccepted?.();
  }

  /** A brightness, colour or colour temperature command of this device is waiting or under way. */
  private sliderBusy(safeDeviceId: string): boolean {
    for (const name of LIGHT_VALUE) {
      const key = `${safeDeviceId}:${name}`;
      if (this.running.has(key) || this.pending.has(key)) return true;
    }
    return false;
  }

  /** Forget slider values of a device that are still waiting; they are overtaken by a switch-off. */
  private dropWaitingSliders(safeDeviceId: string): void {
    for (const name of LIGHT_VALUE) {
      const key = `${safeDeviceId}:${name}`;
      const job = this.pending.get(key);
      if (!job) continue;
      this.pending.delete(key);
      this.opts.expectations?.cancel(job.expected);
    }
  }

  /** Send at once; while this command is under way keep only the newest value and send it right afterwards. */
  private async coalesce(key: string, job: Job): Promise<void> {
    if (this.running.has(key)) {
      if (this.pending.has(key)) log.debug(`Replacing a waiting value of ${key}`);
      this.pending.set(key, job);
      return;
    }
    this.running.add(key);
    try {
      let next: Job | undefined = job;
      let last: Job | undefined;
      while (next) {
        await this.send(next);
        last = next;
        next = this.pending.get(key);
        this.pending.delete(key);
        if (next && JSON.stringify(next.command) === JSON.stringify(last.command)) {
          // the waiting value is the one that was just sent (for example on, off, on): nothing left to do
          this.opts.expectations?.release(next.expected, HOLD_MS[next.command.kind]);
          next = undefined;
        }
      }
    } finally {
      this.running.delete(key);
    }
  }

  private async send(job: Job): Promise<void> {
    const { device, command, topic, expected } = job;
    const started = Date.now();
    try {
      log.info(`Command ${topic}: ${JSON.stringify(command)}`);
      const ok = await runCommand(this.client, device, command, this.opts.run);
      log.info(`Command ${topic} took ${Date.now() - started} ms`);
      if (!ok) {
        log.warn(`The device did not confirm the command ${topic}`);
        this.opts.expectations?.cancel(expected);
      } else if (command.kind === 'lock') {
        // The lock has finished moving: show the result until the panel reports it (it does so with some delay).
        // If a newer lock command is already shown as moving, its state stays.
        const current = this.opts.expectations?.holds(expected) ?? false;
        this.opts.expectations?.cancel(expected);
        if (current) {
          const result = lockResult(device, command.action);
          this.opts.expectations?.expect(result);
          this.opts.expectations?.release(result, HOLD_MS.lock);
        }
      } else {
        this.opts.expectations?.release(expected, HOLD_MS[command.kind]);
      }
    } catch (e) {
      log.error(`Command ${topic} failed`, (e as Error).message);
      this.opts.expectations?.cancel(expected);
    } finally {
      if (command.kind === 'lock') this.opts.onAccepted?.();
      this.opts.afterCommand(command);
    }
  }

  /** Wrong codes since the last right one; after five of them the alarm commands are blocked for five minutes. */
  private wrongCodes = 0;
  private blockedUntil = 0;

  private checkCode(code: string | undefined): void {
    const now = Date.now();
    if (now < this.blockedUntil) {
      throw new Error(`too many wrong codes, the alarm panel is blocked for another ${Math.ceil((this.blockedUntil - now) / 1000)} s`);
    }
    // No code at all is a mistake of the sender (for example an automation), not a guess: it does not count.
    if (code === undefined || code === '') throw new Error('alarm code missing');
    const want = Buffer.from(this.opts.alarmCode ?? '');
    const got = Buffer.from(code);
    if (want.length === got.length && timingSafeEqual(want, got)) {
      this.wrongCodes = 0;
      return;
    }
    if (++this.wrongCodes >= 5) {
      this.wrongCodes = 0;
      this.blockedUntil = now + 5 * 60_000;
      log.warn('Five wrong alarm codes: the alarm panel is blocked for five minutes');
    }
    throw new Error('wrong alarm code');
  }

  private parse(name: string, p: string, device: Device | undefined, safeDeviceId: string): { command: Command; control: Control } | undefined {
    const num = (): number => {
      const n = Number(p);
      if (p === '' || Number.isNaN(n)) throw new Error(`"${p}" is not a number`);
      return n;
    };
    // The switch-on time goes with every command that switches the device on.
    const minutes = this.opts.switchOnTimes?.get(safeDeviceId) || undefined;
    switch (name) {
      case 'power': {
        if (!['ON', 'OFF'].includes(p.toUpperCase())) return undefined;
        const control: Control = device?.family === 'type_dimmer' || device?.family === 'type_hue' ? 'light' : 'switch';
        const on = p.toUpperCase() === 'ON';
        return { control, command: on && minutes ? { kind: 'power', on, minutes } : { kind: 'power', on } };
      }
      case 'brightness':
        return { control: 'light', command: { kind: 'brightness', percent: num() } };
      case 'color': {
        const [h, s] = p.split(',').map(Number);
        if (h === undefined || s === undefined || Number.isNaN(h) || Number.isNaN(s)) throw new Error(`"${p}" is not "hue,saturation"`);
        return { control: 'light', command: minutes ? { kind: 'color', hue: h, sat: s, minutes } : { kind: 'color', hue: h, sat: s } };
      }
      case 'colortemp':
        return { control: 'light', command: minutes ? { kind: 'colorTemp', kelvin: num(), minutes } : { kind: 'colorTemp', kelvin: num() } };
      case 'shutter':
        return SHUTTER[p.toUpperCase()] ? { control: 'cover', command: { kind: 'shutter', action: SHUTTER[p.toUpperCase()]! } } : undefined;
      case 'setpoint':
        return { control: 'climate', command: { kind: 'setpoint', celsius: num() } };
      case 'offset':
        return { control: 'climate', command: { kind: 'thermoOffset', celsius: num() } };
      case 'thermomode':
        return Object.hasOwn(THERMO, p) ? { control: 'climate', command: { kind: 'thermoMode', mode: THERMO[p]! } } : undefined;
      case 'lock':
        return LOCK[p.toUpperCase()] ? { control: 'lock', command: { kind: 'lock', action: LOCK[p.toUpperCase()]! } } : undefined;
      case 'ir':
        return { control: 'remote', command: { kind: 'ir', mode: num() } };
      case 'arm1':
      case 'arm2': {
        const { action, code } = armPayload(p);
        const mode = ARM_MODES[action];
        if (mode === undefined) return undefined;
        // With a code every change of the mode needs it: arming, disarming and the change from one armed mode to another.
        if (this.opts.alarmCode) this.checkCode(code);
        return { control: 'alarm', command: { kind: 'arm', area: name === 'arm1' ? 1 : 2, mode } };
      }
      default:
        return undefined;
    }
  }
}

/** The payload is either the plain action (`DISARM`) or JSON with action and code (`{"action":"DISARM","code":"1234"}`). */
function armPayload(p: string): { action: string; code?: string } {
  if (p.startsWith('{')) {
    try {
      const o = JSON.parse(p) as { action?: unknown; code?: unknown };
      // Only a string or a number is a code (a number loses leading zeros, so Home Assistant sends a string for them).
      const code = typeof o.code === 'string' ? o.code : typeof o.code === 'number' && Number.isFinite(o.code) ? String(o.code) : undefined;
      return { action: String(o.action ?? '').toUpperCase(), code };
    } catch {
      return { action: '' };
    }
  }
  return { action: p.toUpperCase() };
}
