/**
 * Entry point of the Home Assistant add-on: turns the add-on options (/data/options.json) and the MQTT
 * service of the Supervisor into the environment variables of the daemon, then starts the daemon.
 */
import { readFileSync } from 'node:fs';

export interface AddonOptions {
  lupusec_host?: string;
  lupusec_port?: number;
  lupusec_https?: boolean;
  lupusec_username?: string;
  lupusec_password?: string;
  poll_interval?: number;
  controls?: string[];
  nuki_door_links?: string;
  alarm_code?: string;
  instance?: string;
  log_level?: string;
  mqtt_host?: string;
  mqtt_port?: number;
  mqtt_username?: string;
  mqtt_password?: string;
}

export interface MqttService {
  host: string;
  port: number;
  ssl?: boolean;
  username?: string;
  password?: string;
}

/** Options to environment. Own MQTT settings win over the Supervisor service. */
export function optionsToEnv(o: AddonOptions, service?: MqttService): Record<string, string> {
  const env: Record<string, string> = {};
  const set = (key: string, value: unknown): void => {
    if (value !== undefined && value !== null && value !== '') env[key] = String(value);
  };
  set('LUPUSEC_HOST', o.lupusec_host);
  // The form always carries a port (80 by default). With HTTPS switched on and the port left at 80, 443 is meant.
  set('LUPUSEC_PORT', o.lupusec_https && (o.lupusec_port === undefined || o.lupusec_port === 80) ? 443 : o.lupusec_port);
  set('LUPUSEC_HTTPS', o.lupusec_https);
  set('LUPUSEC_USERNAME', o.lupusec_username);
  set('LUPUSEC_PASSWORD', o.lupusec_password);
  set('LUPUSEC_POLL_INTERVAL', o.poll_interval);
  // an empty list means read only, so it is always passed on
  if (o.controls) env.CONTROLS = o.controls.join(',');
  set('NUKI_DOOR_LINKS', o.nuki_door_links);
  set('ALARM_CODE', o.alarm_code);
  set('INSTANCE', o.instance);
  set('LOG_LEVEL', o.log_level);

  const host = o.mqtt_host || service?.host;
  if (host) {
    const port = o.mqtt_host ? (o.mqtt_port ?? 1883) : (service?.port ?? 1883);
    env.MQTT_URL = `${!o.mqtt_host && service?.ssl ? 'mqtts' : 'mqtt'}://${host}:${port}`;
    set('MQTT_USERNAME', o.mqtt_host ? o.mqtt_username : (o.mqtt_username || service?.username));
    set('MQTT_PASSWORD', o.mqtt_host ? o.mqtt_password : (o.mqtt_password || service?.password));
  }
  return env;
}

async function supervisorMqtt(token: string): Promise<MqttService | undefined> {
  const res = await fetch('http://supervisor/services/mqtt', { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return undefined;
  return ((await res.json()) as { data?: MqttService }).data;
}

export async function start(): Promise<void> {
  const options = JSON.parse(readFileSync(process.env.OPTIONS_FILE ?? '/data/options.json', 'utf8')) as AddonOptions;
  const token = process.env.SUPERVISOR_TOKEN;
  const service = !options.mqtt_host && token ? await supervisorMqtt(token).catch(() => undefined) : undefined;
  Object.assign(process.env, optionsToEnv(options, service));
  await import('./main.js');
}

if (process.argv[1]?.endsWith('addon.js')) {
  start().catch(err => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
