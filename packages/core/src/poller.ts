import { EventEmitter } from 'node:events';
import type { LupusecClient } from './client.js';
import { applyNukiDoorLink, irApplianceDevices, normalizeDevice, normalizePanel, rekeyDevices } from './parse.js';
import type { Device, RawRow, Snapshot } from './types.js';

export interface PollerOptions {
  /** Interval of the fast loop (panel + device lists) in ms. */
  fastMs?: number;
  /** Interval of the slow loop (edit forms of thermostats, Nuki bridge) in ms. */
  slowMs?: number;
  /** Nuki id -> door contact id. */
  nukiDoorLinks?: Record<string, string>;
  /** After this many failed cycles in a row the panel is reported offline. */
  offlineAfterFailures?: number;
  /** Longest pause between two tries while the panel does not answer, in ms. */
  maxBackoffMs?: number;
}

/**
 * Device types whose edit form carries data that is used: the thermostat's temperature offset.
 * (iobroker.lupusec also read the forms of contacts, keypads and others for their writable configuration;
 * that configuration stays in the Lupus app.)
 */
const EDIT_TYPES = new Set([79]);
const NUKI_TYPE = 57;

export interface PollerEvents {
  snapshot: [Snapshot];
  online: [boolean];
  error: [Error];
}

export class Poller extends EventEmitter<PollerEvents> {
  private fastTimer?: NodeJS.Timeout;
  private slowTimer?: NodeJS.Timeout;
  private running = false;
  private failures = 0;
  private online = false;
  private rows = new Map<string, RawRow>();
  private edits = new Map<string, RawRow>();
  private nukiReachable?: boolean;
  private lastSnapshot?: Snapshot;

  constructor(
    private readonly client: LupusecClient,
    private readonly opts: PollerOptions = {},
  ) {
    super();
  }

  get isOnline(): boolean {
    return this.online;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.fastLoop();
    void this.slowLoop();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.fastTimer);
    clearTimeout(this.slowTimer);
  }

  /**
   * Poll the fast data once, right now (e.g. after a command). A read that is under way may have started before the
   * command took effect, so it does not count: one more read follows it (several callers share that one).
   */
  async refresh(): Promise<void> {
    if (!this.cycle) {
      await this.fastCycle();
      return;
    }
    this.followUp ??= this.cycle.then(() => {
      this.followUp = undefined;
      return this.fastCycle();
    });
    await this.followUp;
  }

  /** Read the edit forms once, right now (after a command that changes a value kept there), then the fast data. */
  async refreshEdits(): Promise<void> {
    await this.readEdits();
    await this.refresh();
  }

  private async fastLoop(): Promise<void> {
    if (!this.running) return;
    await this.fastCycle();
    if (!this.running) return;
    // While the panel does not answer the pause grows, so a dead panel is not hammered.
    const fast = this.opts.fastMs ?? 1000;
    const pause = this.failures === 0 ? fast : Math.min(fast * 2 ** Math.min(this.failures, 10), Math.max(fast, this.opts.maxBackoffMs ?? 30_000));
    this.fastTimer = setTimeout(() => void this.fastLoop(), pause);
  }

  private async slowLoop(): Promise<void> {
    if (!this.running) return;
    // Wait for the first device list, then read the forms at once instead of one interval later.
    if (!this.online || this.rows.size === 0) {
      this.slowTimer = setTimeout(() => void this.slowLoop(), 100);
      return;
    }
    await this.slowCycle();
    if (this.running) this.slowTimer = setTimeout(() => void this.slowLoop(), this.opts.slowMs ?? 60_000);
  }

  private cycle?: Promise<void>;
  private followUp?: Promise<void>;

  /** Only one read of the fast data runs at a time; a caller during a read waits for that one. */
  private fastCycle(): Promise<void> {
    this.cycle ??= this.readFast().finally(() => {
      this.cycle = undefined;
    });
    return this.cycle;
  }

  private async readFast(): Promise<void> {
    try {
      // One after the other: the first request that fails ends the cycle, the others are not tried.
      const panelRaw = await this.client.panelCond();
      const deviceRows = await this.client.deviceRows();
      const rows = new Map<string, RawRow>();
      for (const row of deviceRows) {
        const id = String(row.id ?? row.sid ?? '');
        // The same device can appear in several lists (e.g. sensor list and power switch list): merge them.
        if (id) rows.set(id, { ...rows.get(id), ...row });
      }
      this.rows = rows;
      this.failures = 0;
      this.setOnline(true);
      this.lastSnapshot = this.buildSnapshot(normalizePanel(panelRaw));
      this.emit('snapshot', this.lastSnapshot);
    } catch (err) {
      if (!this.running) return; // shutting down: in-flight requests are cancelled
      this.failures++;
      this.emitError(err as Error);
      if (this.failures >= (this.opts.offlineAfterFailures ?? 3)) this.setOnline(false);
    }
  }

  private async slowCycle(): Promise<void> {
    await this.readEdits();
    if (!this.running) return;
    if (![...this.rows.values()].some(row => Number(row.type ?? row.stype) === NUKI_TYPE)) return;
    try {
      this.nukiReachable = await this.client.nukiBridgeReachable();
    } catch (err) {
      if (this.running) this.emitError(err as Error);
    }
  }

  private async readEdits(): Promise<void> {
    // A copy: the fast loop replaces the list while this loop waits for the panel.
    for (const [id, row] of [...this.rows]) {
      if (!this.running) return;
      const type = Number(row.type ?? row.stype);
      if (!EDIT_TYPES.has(type)) continue;
      try {
        const form = await this.client.deviceEdit(id, 'thermo');
        if (form) this.edits.set(id, { ...this.edits.get(id), ...form });
      } catch (err) {
        if (this.running) this.emitError(err as Error);
      }
    }
  }

  /** `error` events must never crash the process when nobody listens. */
  private emitError(err: Error): void {
    if (this.listenerCount('error') > 0) this.emit('error', err);
  }

  private buildSnapshot(panel: Snapshot['panel']): Snapshot {
    const devices = new Map<string, Device>();
    for (const [id, row] of this.rows) {
      const device = normalizeDevice({ ...this.edits.get(id), ...row });
      if (!device) continue;
      if (device.type === NUKI_TYPE && this.nukiReachable !== undefined) device.values.reachable = this.nukiReachable;
      devices.set(id, device);
    }
    if (this.opts.nukiDoorLinks) applyNukiDoorLink(devices, this.opts.nukiDoorLinks);
    const keyed = rekeyDevices(devices);
    for (const d of [...keyed.values()]) {
      if (d.family !== 'type_ir_remotecontrol') continue;
      const raw = { ...this.edits.get(d.panelId), ...this.rows.get(d.panelId) };
      for (const child of irApplianceDevices(raw, d)) keyed.set(child.id, child);
    }
    return { panel, devices: keyed, timestamp: Date.now() };
  }

  private setOnline(value: boolean): void {
    if (this.online !== value) {
      this.online = value;
      this.emit('online', value);
    }
  }
}
