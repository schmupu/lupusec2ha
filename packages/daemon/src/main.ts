import { LupusecClient, Poller, type Snapshot } from '@lupusec2ha/core';
import mqtt from 'mqtt';
import { loadConfig } from './config.js';
import { CommandHandler } from './commands.js';
import { Expectations } from './expectations.js';
import { cmdSubscription, statusTopic, type TopicConfig } from './discovery.js';
import { log, redactUrl, setLogLevel } from './log.js';
import { Publisher } from './publisher.js';

const VERSION = '0.4.5';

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
  log.info(`lupusec2ha ${VERSION} starting, panel ${cfg.lupusec.host}:${cfg.lupusec.port}, instance "${cfg.instance}"`);

  const topics: TopicConfig = {
    baseTopic: cfg.mqtt.baseTopic,
    discoveryPrefix: cfg.mqtt.discoveryPrefix,
    instance: cfg.instance,
    version: VERSION,
    alarmPin: cfg.alarmCode ? (/^\d+$/.test(cfg.alarmCode) ? 'REMOTE_CODE' : 'REMOTE_CODE_TEXT') : undefined,
  };

  const client = new LupusecClient({ ...cfg.lupusec });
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
  let readBack: NodeJS.Timeout[] = [];
  const afterCommand = (): void => {
    // The panel needs a moment to apply a command, so read back twice, counted from the last command.
    // Without this every command of a slider drag would queue two full reads at the panel.
    for (const t of readBack) clearTimeout(t);
    readBack = [setTimeout(() => void poller.refresh(), 1000), setTimeout(() => void poller.refresh(), 4000)];
    for (const t of readBack) t.unref();
  };
  // Show the expected state in Home Assistant right away instead of after the next poll.
  const onAccepted = (): void => {
    if (latest) publisher.handle(expectations.apply(latest)).catch(e => log.error('publish failed', e));
  };
  const handler = new CommandHandler(client, topics, () => latest, { controls, delayMs: cfg.execDelayMs, mode: cfg.execMode, alarmCode: cfg.alarmCode, afterCommand, expectations, onAccepted });

  mq.on('connect', () => {
    log.info(`MQTT connected to ${redactUrl(cfg.mqtt.url)}`);
    void mq.subscribeAsync(`${cfg.mqtt.discoveryPrefix}/status`);
    if (controls.size) void mq.subscribeAsync(cmdSubscription(topics));
    // Retained discovery of an earlier run: lets the publisher clear entities that no longer exist.
    mq.subscribeAsync(`${cfg.mqtt.discoveryPrefix}/device/+/config`).catch(e => log.warn('Could not read retained discovery', (e as Error).message));
    void publisher.republishAll().catch(e => log.error('republish failed', e));
  });
  mq.on('error', e => log.error('MQTT error', e.message));
  mq.on('message', (topic, payload, packet) => {
    if (topic.startsWith(configPrefix)) {
      publisher.learn(topic, payload.toString());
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
      setTimeout(() => void publisher.pruneOrphans().catch(e => log.error('cleanup failed', e)), 10_000).unref();
    }
    // `latest` stays the panel's own view (commands are planned from it); Home Assistant sees the expected values.
    publisher.handle(expectations.apply(s)).catch(e => log.error('publish failed', e));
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

const main = process.argv[2] === 'dump' ? dump : run;
main().catch(err => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
