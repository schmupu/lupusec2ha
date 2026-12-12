import { readFileSync, existsSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { log } from './log.js';
import { ALL_CONTROLS, DEFAULT_CONTROLS, type Control } from './mapping.js';

export interface Config {
  lupusec: {
    host: string;
    port: number;
    https: boolean;
    username: string;
    password: string;
    /** Fast poll interval in seconds. */
    pollInterval: number;
  };
  mqtt: {
    url: string;
    username?: string;
    password?: string;
    baseTopic: string;
    discoveryPrefix: string;
  };
  instance: string;
  exposeDiagnostics: boolean;
  /** Entity types that may send commands. Security relevant ones (lock, alarm) are opt-in. */
  controls: Control[];
  /** How sliders (brightness, colour, setpoint) are sent: `latest` (default) or `debounce`. */
  execMode: 'latest' | 'debounce';
  /** Wait before a light is switched on, and the debounce time in `debounce` mode, in ms. */
  execDelayMs: number;
  /** Nuki device id -> door contact device id. */
  nukiDoorLinks: Record<string, string>;
  /** Optional code that Home Assistant asks for before the alarm is disarmed; empty means none. */
  alarmCode: string;
  logLevel: string;
}

type Env = Record<string, string | undefined>;

/** Load configuration from an optional YAML file and environment variables (env wins). */
export function loadConfig(env: Env = process.env): Config {
  const file = env.CONFIG_FILE ?? (existsSync('/config/config.yaml') ? '/config/config.yaml' : undefined);
  const y: any = file ? parseYaml(readFileSync(file, 'utf8'), { prettyErrors: false }) ?? {} : {};
  const l = y.lupusec ?? {};
  const m = y.mqtt ?? {};

  const mqttUrl =
    env.MQTT_URL ??
    m.url ??
    `mqtt://${env.MQTT_HOST ?? m.host ?? 'localhost'}:${env.MQTT_PORT ?? m.port ?? 1883}`;

  const config: Config = {
    lupusec: {
      host: env.LUPUSEC_HOST ?? l.host ?? '',
      port: Number(env.LUPUSEC_PORT ?? l.port ?? ((env.LUPUSEC_HTTPS ?? l.https) ? 443 : 80)),
      https: bool(env.LUPUSEC_HTTPS ?? l.https, false),
      username: env.LUPUSEC_USERNAME ?? l.username ?? 'admin',
      password: env.LUPUSEC_PASSWORD ?? l.password ?? '',
      pollInterval: Number(env.LUPUSEC_POLL_INTERVAL ?? l.poll_interval ?? 2),
    },
    mqtt: {
      url: mqttUrl,
      username: env.MQTT_USERNAME ?? m.username,
      password: env.MQTT_PASSWORD ?? m.password,
      baseTopic: env.MQTT_BASE_TOPIC ?? m.base_topic ?? 'lupusec2ha',
      discoveryPrefix: env.MQTT_DISCOVERY_PREFIX ?? m.discovery_prefix ?? 'homeassistant',
    },
    instance: env.INSTANCE ?? y.instance ?? 'lupusec',
    exposeDiagnostics: bool(env.EXPOSE_DIAGNOSTICS ?? y.expose_diagnostics, true),
    controls: parseControls(env.CONTROLS ?? y.controls),
    execMode: (env.EXEC_MODE ?? y.exec_mode ?? 'latest') === 'debounce' ? 'debounce' : 'latest',
    execDelayMs: Number(env.EXEC_DELAY_MS ?? y.exec_delay_ms ?? 300),
    nukiDoorLinks: parseLinks(env.NUKI_DOOR_LINKS) ?? y.nuki?.door_links ?? {},
    alarmCode: alarmCodeOf(env.ALARM_CODE ?? y.alarm_code),
    logLevel: env.LOG_LEVEL ?? y.log_level ?? 'info',
  };
  validate(config);
  return config;
}

/** `switch,light,cover,climate,lock,alarm`, a YAML list, or empty for read-only. */
function parseControls(value: unknown): Control[] {
  if (value === undefined || value === null) return [...DEFAULT_CONTROLS];
  const list = (Array.isArray(value) ? value : String(value).split(',')).map(s => String(s).trim().toLowerCase()).filter(Boolean);
  const unknown = list.filter(s => !(ALL_CONTROLS as string[]).includes(s));
  if (unknown.length) throw new Error(`Invalid configuration:\n - unknown control(s): ${unknown.join(', ')} (valid: ${ALL_CONTROLS.join(', ')})`);
  return list as Control[];
}

function bool(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

/** `NK:1ba3d1e4=RF:025b2510,NK:...=RF:...` */
function parseLinks(value: string | undefined): Record<string, string> | undefined {
  if (!value) return undefined;
  const out: Record<string, string> = {};
  for (const pair of value.split(',')) {
    const [nuki, door] = pair.split('=').map(s => s.trim());
    if (nuki && door) out[nuki] = door;
  }
  return out;
}

function validate(c: Config): void {
  const problems: string[] = [];
  if (!c.lupusec.host) problems.push('LUPUSEC_HOST (lupusec.host) is required');
  if (!c.lupusec.password) problems.push('LUPUSEC_PASSWORD (lupusec.password) is required');
  if (!(c.lupusec.pollInterval >= 1)) problems.push('poll interval must be >= 1 second');
  if (!/^[a-zA-Z0-9_-]+$/.test(c.instance)) problems.push('instance may only contain letters, digits, _ and -');
  if (problems.length) throw new Error(`Invalid configuration:\n - ${problems.join('\n - ')}`);
}

/** A YAML number loses its leading zeros (`0123` is 123), so the code has to be written as a string. */
function alarmCodeOf(value: unknown): string {
  if (typeof value === 'number') log.warn('alarm_code is a number in the YAML file: leading zeros are lost, put the code in quotes');
  return String(value ?? '').trim();
}
