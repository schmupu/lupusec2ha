import type { Snapshot } from '@lupusec2ha/core';
import { buildDiscovery, buildState, configTopic, statusTopic, stateTopic, type TopicConfig } from './discovery.js';
import { log } from './log.js';
import { PANEL_ID, panelAsDevice, panelSpecs, specsFor, type Control } from './mapping.js';

/** The small part of an MQTT client the publisher needs (eases testing). */
export interface MqttLike {
  publish(topic: string, payload: string, opts: { retain: boolean; qos: 0 | 1 }): Promise<unknown> | unknown;
}

/**
 * A device that is missing from the panel's lists is removed from Home Assistant only after this time, in ms.
 * Removing it deletes its entities there with everything the user set up for them (names, area, disabled
 * entities), so a short gap in the panel's answers must never do that.
 */
const MISSING_BEFORE_REMOVAL_MS = 10 * 60_000;

export class Publisher {
  private sent = new Map<string, string>();
  /** When a device was first missing from a poll. */
  private missing = new Map<string, number>();
  private known = new Set<string>();
  /** Component keys last announced per device. */
  private components = new Map<string, Set<string>>();
  /** Component keys found in retained discovery messages of an earlier run, by config topic. */
  private learned = new Map<string, Set<string>>();
  /** State topics named in those retained messages, to clear them together with the config. */
  private learnedStates = new Map<string, string[]>();
  private last?: Snapshot;
  private online = false;

  constructor(
    private readonly mqtt: MqttLike,
    private readonly topics: TopicConfig,
    private readonly exposeDiagnostics: boolean,
    private readonly controls: ReadonlySet<Control> = new Set(),
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Remember the components of a retained discovery message from an earlier run, so that components
   * which no longer exist can be cleared (Home Assistant keeps them otherwise).
   */
  learn(topic: string, payload: string): void {
    try {
      const comps = (JSON.parse(payload) as { components?: Record<string, { state_topic?: string }> }).components;
      if (comps) {
        this.learned.set(topic, new Set(Object.keys(comps)));
        const states = new Set(Object.values(comps).map(c => c?.state_topic).filter((t): t is string => typeof t === 'string'));
        this.learnedStates.set(topic, [...states]);
      }
    } catch {
      // not ours or empty: ignore
    }
  }

  /**
   * Clear retained discovery messages from an earlier run that no device claimed (for example devices
   * announced under an old id scheme). Call it once the retained messages had time to arrive.
   */
  async pruneOrphans(): Promise<number> {
    let n = 0;
    for (const topic of [...this.learned.keys()]) {
      log.info(`Removing the old discovery message ${topic}`);
      await this.mqtt.publish(topic, '', { retain: true, qos: 1 });
      for (const state of this.learnedStates.get(topic) ?? []) await this.mqtt.publish(state, '', { retain: true, qos: 1 });
      this.learned.delete(topic);
      this.learnedStates.delete(topic);
      n++;
    }
    return n;
  }

  /** Publish bridge availability. */
  async setOnline(online: boolean): Promise<void> {
    this.online = online;
    await this.put(statusTopic(this.topics), online ? 'online' : 'offline', true);
  }

  /** Forget what was sent and publish everything again (new MQTT session, Home Assistant restart). */
  async republishAll(): Promise<void> {
    this.sent.clear();
    await this.put(statusTopic(this.topics), this.online ? 'online' : 'offline', true);
    if (this.last) await this.handle(this.last, false);
  }

  /**
   * Publish what changed. `fromPoll`: the snapshot is a fresh answer of the panel (not the same one published
   * again after a command); only then devices that are missing in it count as missing.
   */
  async handle(snapshot: Snapshot, fromPoll = true): Promise<void> {
    this.last = snapshot;
    const seen = new Set<string>();

    const panel = panelAsDevice(snapshot.panel);
    await this.publishDevice(panel, panelSpecs(panel, this.exposeDiagnostics, this.controls, this.announced(PANEL_ID)));
    seen.add(PANEL_ID);

    for (const device of snapshot.devices.values()) {
      const specs = specsFor(device, this.exposeDiagnostics, this.controls, this.announced(device.id));
      if (specs.length === 0) {
        log.debug(`No entities for ${device.id} (${device.typeName}, family ${device.family})`);
        continue;
      }
      await this.publishDevice(device, specs);
      seen.add(device.id);
    }

    for (const id of [...this.known]) {
      if (seen.has(id)) {
        this.missing.delete(id);
        continue;
      }
      if (!fromPoll) continue;
      const since = this.missing.get(id) ?? this.now();
      this.missing.set(id, since);
      if (this.now() - since >= MISSING_BEFORE_REMOVAL_MS) await this.remove(id);
    }
  }

  /** Entities of a device that were announced before, in this run or (retained) in an earlier one. */
  private announced(deviceId: string): ReadonlySet<string> | undefined {
    return this.components.get(deviceId) ?? this.learned.get(configTopic(this.topics, deviceId));
  }

  private async publishDevice(device: Parameters<typeof buildState>[0], specs: Parameters<typeof buildState>[1]): Promise<void> {
    this.known.add(device.id);
    // Home Assistant keeps components that vanish from a device discovery message. If entities were dropped,
    // clear the old message first so that they disappear.
    const keys = new Set(specs.map(s => s.key));
    const before = this.components.get(device.id) ?? this.learned.get(configTopic(this.topics, device.id));
    if (before && [...before].some(k => !keys.has(k))) {
      log.info(`Entities of ${device.id} changed, announcing the device again`);
      await this.mqtt.publish(configTopic(this.topics, device.id), '', { retain: true, qos: 1 });
      this.sent.delete(configTopic(this.topics, device.id));
    }
    this.components.set(device.id, keys);
    this.learned.delete(configTopic(this.topics, device.id));
    await this.put(configTopic(this.topics, device.id), JSON.stringify(buildDiscovery(this.topics, device, specs)), true);
    await this.put(stateTopic(this.topics, device.id), JSON.stringify(buildState(device, specs)), true);
  }

  private async remove(id: string): Promise<void> {
    log.info(`Device ${id} is gone, removing it from Home Assistant`);
    await this.mqtt.publish(configTopic(this.topics, id), '', { retain: true, qos: 1 });
    await this.mqtt.publish(stateTopic(this.topics, id), '', { retain: true, qos: 1 });
    this.sent.delete(configTopic(this.topics, id));
    this.sent.delete(stateTopic(this.topics, id));
    this.known.delete(id);
    this.components.delete(id);
    this.missing.delete(id);
  }

  /** Publish only when the payload changed since the last time. */
  private async put(topic: string, payload: string, retain: boolean): Promise<void> {
    if (this.sent.get(topic) === payload) return;
    await this.mqtt.publish(topic, payload, { retain, qos: 1 });
    this.sent.set(topic, payload);
  }
}
