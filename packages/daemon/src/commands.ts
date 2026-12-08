import { runCommand, type Command, type Device, type LupusecClient, type Snapshot } from '@lupusec2ha/core';
import { parseCmdTopic, safeId, type TopicConfig } from './discovery.js';
import { log } from './log.js';
import { expectedBy, type Expected, type Expectations } from './expectations.js';
import type { Control } from './mapping.js';

const ARM_MODES: Record<string, 0 | 1 | 2 | 3 | 4> = { DISARM: 0, ARM_AWAY: 1, ARM_HOME: 2, ARM_NIGHT: 3, ARM_CUSTOM_BYPASS: 4 };
const SHUTTER: Record<string, 'up' | 'down' | 'stop'> = { OPEN: 'up', CLOSE: 'down', STOP: 'stop' };
const LOCK: Record<string, 'lock' | 'unlock' | 'open'> = { LOCK: 'lock', UNLOCK: 'unlock', OPEN: 'open' };
const THERMO: Record<string, 'off' | 'manual' | 'auto'> = { off: 'off', heat: 'manual', auto: 'auto' };

/** Commands that change continuously (sliders) are sent only after the value has settled. */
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
      log.warn(`Ignoring unknown command ${topic} = "${payload}"`);
      return;
    }
    if (!this.opts.controls.has(parsed.control)) {
      log.warn(`Control "${parsed.control}" is not enabled, ignoring ${topic}`);
      return;
    }
    const expected = expectedBy(device, parsed.command);
    this.opts.expectations?.expect(expected);
    this.opts.onAccepted?.();
    const key = `${t.safeId}:${t.name}`;
    // A light that is switched on together with brightness or colour is switched on by those commands already.
    // Dropping the extra "on" saves a slow round trip to the panel (about a second each).
    if (t.name !== 'power' && LIGHT_VALUE.has(t.name)) {
      clearTimeout(this.timers.get(`${t.safeId}:power`));
      this.timers.delete(`${t.safeId}:power`);
    }
    const lightOn = t.name === 'power' && parsed.control === 'light' && parsed.command.kind === 'power' && parsed.command.on;
    const mode = this.opts.mode ?? 'latest';
    if (mode === 'latest' && DEBOUNCED.has(t.name)) {
      await this.coalesce(key, { device, command: parsed.command, topic, expected });
      return;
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
      while (next) {
        await this.send(next.device, next.command, next.topic, next.expected);
        next = this.pending.get(key);
        this.pending.delete(key);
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

  private parse(name: string, p: string, device: Device | undefined): { command: Command; control: Control } | undefined {
    const num = (): number => {
      const n = Number(p);
      if (p === '' || Number.isNaN(n)) throw new Error(`"${p}" is not a number`);
      return n;
    };
    switch (name) {
      case 'power': {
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
        return THERMO[p] ? { control: 'climate', command: { kind: 'thermoMode', mode: THERMO[p] } } : undefined;
      case 'lock':
        return LOCK[p.toUpperCase()] ? { control: 'lock', command: { kind: 'lock', action: LOCK[p.toUpperCase()] } } : undefined;
      case 'ir':
        return { control: 'remote', command: { kind: 'ir', mode: num() } };
      case 'arm1':
      case 'arm2':
        return ARM_MODES[p.toUpperCase()] !== undefined
          ? { control: 'alarm', command: { kind: 'arm', area: name === 'arm1' ? 1 : 2, mode: ARM_MODES[p.toUpperCase()] } }
          : undefined;
      default:
        return undefined;
    }
  }
}
