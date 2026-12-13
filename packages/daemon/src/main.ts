import { LupusecClient, Poller, type Command, type Snapshot } from '@lupusec2ha/core';
import mqtt from 'mqtt';
import { loadConfig } from './config.js';
import { CommandHandler, SwitchOnTimes } from './commands.js';
import { Expectations } from './expectations.js';
import { cmdSubscription, stateSubscription, statusTopic, type TopicConfig } from './discovery.js';
import { log, redactUrl, setLogLevel } from './log.js';
import { Publisher } from './publisher.js';

const VERSION = '0.5.2';

async function dump(): Promise<void> {
  const cfg = loadConfig();
  const client = new LupusecClient({ ...cfg.lupusec });
  try {
    const out: Record<string, unknown> = {};
    out.panelCondGet = await client.panelCond();
    out.deviceRows = await client.deviceRows();
    // One edit form per device type, to see which extra fields exist.
    const seen = new Set<number>();
    const edits: Record<string, unknown> = {};
    for (const row of out.deviceRows as Array<Record<string, unknown>>) {
      const type = Number(row.type ?? row.stype);
      const id = String(row.id ?? row.sid);
      if (seen.has(type)) continue;
      seen.add(type);
      try {
        edits[`${type}:${id}`] = await client.deviceEdit(id, type === 79 ? 'thermo' : type === 76 ? 'shutter' : type === 50 ? 'meter' : 'ss');
      } catch (e) {
        edits[`${type}:${id}`] = `error: ${(e as Error).message}`;
      }
    }
    out.deviceEditSamples = edits;
    console.log(JSON.stringify(out, null, 2));
  } finally {
    client.close();
  }
}

async function run(): Promise<void> {
  const cfg = loadConfig();
  setLogLevel(cfg.logLevel);
  const client = new LupusecClient({ ...cfg.lupusec });
  log.info(`lupusec2ha ${VERSION} starting, panel ${client.url}, instance "${cfg.instance}"`);

  const topics: TopicConfig = {
    baseTopic: cfg.mqtt.baseTopic,
    discoveryPrefix: cfg.mqtt.discoveryPrefix,
    instance: cfg.instance,
    version: VERSION,
    alarmPin: cfg.alarmCode ? (/^\d+$/.test(cfg.alarmCode) ? 'REMOTE_CODE' : 'REMOTE_CODE_TEXT') : undefined,
    panelUrl: client.url,
  };

  const poller = new Poller(client, { fastMs: cfg.lupusec.pollInterval * 1000, nukiDoorLinks: cfg.nukiDoorLinks });

  const controls = new Set(cfg.controls);
  const configPrefix = `${cfg.mqtt.discoveryPrefix}/device/lupusec2ha_${cfg.instance}_`;
  log.info(`Controls enabled: ${cfg.controls.join(', ') || 'none (read-only)'}`);

  const mq = mqtt.connect(cfg.mqtt.url, {
    username: cfg.mqtt.username,
    password: cfg.mqtt.password,
    reconnectPeriod: 5000,
    will: { topic: statusTopic(topics), payload: Buffer.from('offline'), retain: true, qos: 1 },
  });
  const publisher = new Publisher(
    {
      // While disconnected nothing is queued: everything is published again on reconnect.
      publish: (t, p, o) => (mq.connected ? mq.publishAsync(t, p, { retain: o.retain, qos: o.qos }) : undefined),
    },
    topics,
    cfg.exposeDiagnostics,
    controls,
  );
  let latest: Snapshot | undefined;
  const expectations = new Expectations();
  const switchOnTimes = new SwitchOnTimes();
  /** What Home Assistant sees: the panel's values, the switch-on times kept here and the values commands are expected to produce. */
  const view = (s: Snapshot): Snapshot => expectations.apply(switchOnTimes.apply(s));
  let readBack: NodeJS.Timeout[] = [];
  const afterCommand = (command: Command): void => {
    // The panel needs a moment to apply a command, so read back twice, counted from the last command.
    // Without this every command of a slider drag would queue two full reads at the panel.
    for (const t of readBack) clearTimeout(t);
    // The temperature offset is part of the thermostat's edit form, which is otherwise read once a minute only.
    const read = (): void => void (command.kind === 'thermoOffset' ? poller.refreshEdits() : poller.refresh());
    readBack = [setTimeout(read, 1000), setTimeout(read, 4000)];
    for (const t of readBack) t.unref();
  };
  // Show the expected state in Home Assistant right away instead of after the next poll.
  const onAccepted = (): void => {
    if (latest) publisher.handle(view(latest), false).catch(e => log.error('publish failed', e));
  };
  const handler = new CommandHandler(client, topics, () => latest, { controls, alarmCode: cfg.alarmCode, afterCommand, expectations, switchOnTimes, onAccepted });

  mq.on('connect', () => {
    log.info(`MQTT connected to ${redactUrl(cfg.mqtt.url)}`);
    const failed = (what: string) => (e: unknown): void => log.warn(`Could not subscribe to ${what}`, (e as Error).message);
    mq.subscribeAsync(`${cfg.mqtt.discoveryPrefix}/status`).catch(failed('the Home Assistant status'));
    if (controls.size) mq.subscribeAsync(cmdSubscription(topics)).catch(failed('the command topics'));
    // Retained discovery of an earlier run: lets the publisher clear entities that no longer exist.
    mq.subscribeAsync(`${cfg.mqtt.discoveryPrefix}/device/+/config`).catch(failed('the retained discovery'));
    // Retained states of an earlier run: they carry the switch-on times, which the panel does not store.
    if (!statesRead) mq.subscribeAsync(stateSubscription(topics)).catch(failed('the retained states'));
    void publisher.republishAll().catch(e => log.error('republish failed', e));
  });
  mq.on('error', e => log.error('MQTT error', e.message));
  let statesRead = false;
  const statePrefix = `${cfg.mqtt.baseTopic}/${cfg.instance}/`;
  mq.on('message', (topic, payload, packet) => {
    if (topic.startsWith(configPrefix)) {
      publisher.learn(topic, payload.toString());
      return;
    }
    if (topic.startsWith(statePrefix) && topic.endsWith('/state')) {
      // Only the retained message of an earlier run counts, not the echo of what this run publishes.
      if (packet.retain && !statesRead) restoreSwitchOnTime(switchOnTimes, topic.slice(statePrefix.length, -'/state'.length), payload.toString());
      return;
    }
    // Retained commands are stale (e.g. from before a restart) and must never be executed.
    if (packet.retain) return;
    if (topic.startsWith(`${cfg.mqtt.baseTopic}/${cfg.instance}/`)) {
      void handler.handle(topic, payload.toString());
      return;
    }
    if (topic === `${cfg.mqtt.discoveryPrefix}/status` && payload.toString() === 'online') {
      log.info('Home Assistant is online, publishing discovery again');
      void publisher.republishAll().catch(e => log.error('republish failed', e));
    }
  });

  let errorLogged = 0;
  let pruneScheduled = false;
  poller.on('snapshot', s => {
    errorLogged = 0;
    latest = s;
    if (!pruneScheduled) {
      // Retained discovery messages of an earlier run arrive shortly after the connect; then clear what nobody claimed.
      pruneScheduled = true;
      setTimeout(() => {
        // The retained states have arrived by now; the echo of the own state messages is not needed.
        statesRead = true;
        mq.unsubscribeAsync(stateSubscription(topics)).catch(() => undefined);
        void publisher.pruneOrphans().catch(e => log.error('cleanup failed', e));
      }, 10_000).unref();
    }
    // `latest` stays the panel's own view (commands are planned from it); Home Assistant sees the expected values.
    publisher.handle(view(s)).catch(e => log.error('publish failed', e));
  });
  poller.on('online', online => {
    log.info(online ? 'Panel reachable' : 'Panel not reachable, marking entities unavailable');
    publisher.setOnline(online).catch(e => log.error('status publish failed', e));
  });
  poller.on('error', e => {
    // Avoid flooding the log while the panel is down.
    if (errorLogged++ < 3) log.warn('Poll error', e.message);
  });

  poller.start();

  const shutdown = async (): Promise<void> => {
    log.info('Shutting down');
    poller.stop();
    handler.stop();
    // Never hang on shutdown, e.g. when the broker is unreachable.
    const force = setTimeout(() => process.exit(0), 3000);
    force.unref();
    try {
      await publisher.setOnline(false);
      await mq.endAsync();
    } catch {
      // ignore, we are leaving anyway
    } finally {
      client.close();
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

/** `{"pd": 30, ...}` in the retained state of a device -> switch-on time of 30 minutes. */
function restoreSwitchOnTime(store: SwitchOnTimes, safeDeviceId: string, payload: string): void {
  try {
    const pd = (JSON.parse(payload) as { pd?: unknown }).pd;
    if (typeof pd === 'number') store.restore(safeDeviceId, pd);
  } catch {
    // empty or not JSON: nothing to take over
  }
}

const main = process.argv[2] === 'dump' ? dump : run;
main().catch(err => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
