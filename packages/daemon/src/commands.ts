import { timingSafeEqual } from 'node:crypto';
import { runCommand, type Command, type Device, type LupusecClient, type Snapshot } from '@lupusec2ha/core';
import { parseCmdTopic, safeId, type TopicConfig } from './discovery.js';
import { log } from './log.js';
import { expectedBy, type Expected, type Expectations } from './expectations.js';
import type { Control } from './mapping.js';

const ARM_MODES: Record<string, 0 | 1 | 2 | 3 | 4> = { DISARM: 0, ARM_AWAY: 1, ARM_HOME: 2, ARM_NIGHT: 3, ARM_CUSTOM_BYPASS: 4 };
const SHUTTER: Record<string, 'up' | 'down' | 'stop'> = { OPEN: 'up', CLOSE: 'down', STOP: 'stop' };
const LOCK: Record<string, 'lock' | 'unlock' | 'open'> = { LOCK: 'lock', UNLOCK: 'unlock', OPEN: 'open' };
const THERMO: Record<string, 'off' | 'manual' | 'auto'> = { off: 'off', heat: 'manual', auto: 'auto' };

/** Commands that already switch a light on. */
const LIGHT_VALUE = new Set(['brightness', 'color', 'colortemp']);

const DEBOUNCED = new Set(['brightness', 'color', 'colortemp', 'setpoint']);

/**
 * How commands that change continuously (sliders) are sent.
 * - `latest`: send at once; while a command is under way only the newest value is kept and sent right after it.
 *   The pace follows the panel, no fixed time is involved.
 * - `debounce`: wait `delayMs` after the last value (the behaviour of version 0.4.0 and before).
 */
export type ExecMode = 'latest' | 'debounce';

interface Job {
  device: Device | undefined;
  command: Command;
  topic: string;
  expected: Expected[];
}

export interface HandlerOptions {
  controls: ReadonlySet<Control>;
  /** Wait before a light is switched on (a brightness or colour that follows makes the "on" unnecessary), and the debounce time in `debounce` mode. */
  delayMs: number;
  /** Default `latest`. */
  mode?: ExecMode;
  /** If set, disarming needs this code (sent by Home Assistant with the command). */
  alarmCode?: string;
  /** Values a command should produce are shown until the panel confirms them. */
  expectations?: Expectations;
  /** Called as soon as a command is accepted, so that the expected state can be published at once. */
  onAccepted?: () => void;
  /** Called after a command was sent, to read back the new state. */
  afterCommand: () => void;
}

/** Turns MQTT command messages into panel commands. Knows MQTT topics but nothing about Home Assistant entities. */
export class CommandHandler {
  private timers = new Map<string, NodeJS.Timeout>();
  /** Slider commands under way, and the newest value that arrived meanwhile (by device and command). */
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
    let parsed: { command: Command; control: Control } | undefined;
    try {
      parsed = this.parse(t.name, payload.trim(), device);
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
    const mode = this.opts.mode ?? 'latest';
    const lightOn = t.name === 'power' && parsed.control === 'light' && parsed.command.kind === 'power' && parsed.command.on;
    if (mode === 'latest' && device) {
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
    const key = `${t.safeId}:${t.name}`;
    if (mode === 'latest' && (DEBOUNCED.has(t.name) || t.name === 'power')) {
      await this.coalesce(key, { device, command: parsed.command, topic, expected });
      return;
    }
    // debounce mode (behaviour up to 0.4.0): a light that is switched on together with brightness or colour is
    // switched on by those commands already, so a waiting "on" is dropped.
    if (t.name !== 'power' && LIGHT_VALUE.has(t.name)) {
      clearTimeout(this.timers.get(`${t.safeId}:power`));
      this.timers.delete(`${t.safeId}:power`);
    }
    if ((DEBOUNCED.has(t.name) || lightOn) && this.opts.delayMs > 0) {
      clearTimeout(this.timers.get(key));
      this.timers.set(key, setTimeout(() => { this.timers.delete(key); void this.send(device, parsed.command, topic, expected); }, this.opts.delayMs));
      return;
    }
    await this.send(device, parsed.command, topic, expected);
  }

  stop(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.pending.clear();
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
        await this.send(next.device, next.command, next.topic, next.expected);
        last = next;
        next = this.pending.get(key);
        this.pending.delete(key);
        if (next && JSON.stringify(next.command) === JSON.stringify(last.command)) {
          // the waiting value is the one that was just sent (for example on, off, on): nothing left to do
          this.opts.expectations?.release(next.expected);
          next = undefined;
        }
      }
    } finally {
      this.running.delete(key);
    }
  }

  private async send(device: Device | undefined, command: Command, topic: string, expected: Expected[]): Promise<void> {
    const started = Date.now();
    try {
      log.info(`Command ${topic}: ${JSON.stringify(command)}`);
      const ok = await runCommand(this.client, device, command);
      log.info(`Command ${topic} took ${Date.now() - started} ms`);
      if (ok) this.opts.expectations?.release(expected, command.kind === 'lock' ? 30_000 : undefined);
      else {
        log.warn(`The device did not confirm the command ${topic}`);
        this.opts.expectations?.cancel(expected);
      }
    } catch (e) {
      log.error(`Command ${topic} failed`, (e as Error).message);
      this.opts.expectations?.cancel(expected);
    } finally {
      this.opts.afterCommand();
    }
  }

  /** Wrong codes since the last right one; after five of them disarming is blocked for five minutes. */
  private wrongCodes = 0;
  private blockedUntil = 0;

  private checkCode(code: string | undefined): void {
    const now = Date.now();
    if (now < this.blockedUntil) {
      throw new Error(`too many wrong codes, disarming is blocked for another ${Math.ceil((this.blockedUntil - now) / 1000)} s`);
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
      log.warn('Five wrong alarm codes: disarming is blocked for five minutes');
    }
    throw new Error('wrong alarm code');
  }

  private parse(name: string, p: string, device: Device | undefined): { command: Command; control: Control } | undefined {
    const num = (): number => {
      const n = Number(p);
      if (p === '' || Number.isNaN(n)) throw new Error(`"${p}" is not a number`);
      return n;
    };
    switch (name) {
      case 'power': {
        if (!['ON', 'OFF'].includes(p.toUpperCase())) return undefined;
        const control: Control = device?.family === 'type_dimmer' || device?.family === 'type_hue' ? 'light' : 'switch';
        return { control, command: { kind: 'power', on: p.toUpperCase() === 'ON' } };
      }
      case 'brightness':
        return { control: 'light', command: { kind: 'brightness', percent: num() } };
      case 'color': {
        const [h, s] = p.split(',').map(Number);
        if (h === undefined || s === undefined || Number.isNaN(h) || Number.isNaN(s)) throw new Error(`"${p}" is not "hue,saturation"`);
        return { control: 'light', command: { kind: 'color', hue: h, sat: s } };
      }
      case 'colortemp':
        return { control: 'light', command: { kind: 'colorTemp', kelvin: num() } };
      case 'shutter':
        return SHUTTER[p.toUpperCase()] ? { control: 'cover', command: { kind: 'shutter', action: SHUTTER[p.toUpperCase()] } } : undefined;
      case 'setpoint':
        return { control: 'climate', command: { kind: 'setpoint', celsius: num() } };
      case 'thermomode':
        return Object.hasOwn(THERMO, p) ? { control: 'climate', command: { kind: 'thermoMode', mode: THERMO[p] } } : undefined;
      case 'lock':
        return LOCK[p.toUpperCase()] ? { control: 'lock', command: { kind: 'lock', action: LOCK[p.toUpperCase()] } } : undefined;
      case 'ir':
        return { control: 'remote', command: { kind: 'ir', mode: num() } };
      case 'arm1':
      case 'arm2': {
        const { action, code } = armPayload(p);
        const mode = ARM_MODES[action];
        if (mode === undefined) return undefined;
        if (mode === 0 && this.opts.alarmCode) this.checkCode(code);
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
