import { EventEmitter } from 'node:events';
import type { LupusecClient } from './client.js';
import { applyNukiDoorLink, irApplianceDevices, normalizeDevice, normalizePanel, rekeyDevices } from './parse.js';
import type { Device, RawRow, Snapshot } from './types.js';

export interface PollerOptions {
  /** Interval of the fast loop (panel + device lists) in ms. */
  fastMs?: number;
  /** Interval of the slow loop (per-device edit forms) in ms. */
  slowMs?: number;
  /** Nuki id -> door contact id. */
  nukiDoorLinks?: Record<string, string>;
  /** After this many failed cycles in a row the panel is reported offline. */
  offlineAfterFailures?: number;
}

/** Device types whose edit form carries configuration/run-time data that is merged into the device. */
const EDIT_TYPES = new Set([4, 7, 17, 37, 46, 50, 54, 76, 79, 81]);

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

  private async fastLoop(): Promise<void> {
    if (!this.running) return;
    await this.fastCycle();
    if (this.running) this.fastTimer = setTimeout(() => void this.fastLoop(), this.opts.fastMs ?? 2000);
  }

  private async slowLoop(): Promise<void> {
    if (!this.running) return;
    if (this.online) await this.slowCycle();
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
      const [panelRaw, deviceRows] = await Promise.all([this.client.panelCond(), this.client.deviceRows()]);
      this.rows.clear();
      for (const row of deviceRows) {
        const id = String(row.id ?? row.sid ?? '');
        // The same device can appear in several lists (e.g. sensor list and power switch list): merge them.
        if (id) this.rows.set(id, { ...this.rows.get(id), ...row });
      }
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
    for (const [id, row] of this.rows) {
      if (!this.running) return;
      const type = Number(row.type ?? row.stype);
      if (!EDIT_TYPES.has(type)) continue;
      const kind = type === 79 ? 'thermo' : type === 76 ? 'shutter' : type === 50 ? 'meter' : 'ss';
      try {
        const form = await this.client.deviceEdit(id, kind);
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
      if (device) devices.set(id, device);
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
