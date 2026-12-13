import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import type { RawRow } from './types.js';
import { parseLupusecJson } from './util.js';

export interface ClientOptions {
  host: string;
  port?: number;
  https?: boolean;
  username: string;
  password: string;
  /** Timeout of a command request in ms (a Nuki command sets its own, longer one). */
  timeoutMs?: number;
  /** Timeout of a status request in ms. They answer within a fraction of a second, so a short time finds a dead panel sooner. */
  pollTimeoutMs?: number;
  /** Token lifetime in ms before a new token is requested (panel default: 60 s). */
  tokenTtlMs?: number;
  /** Commands that may run at the same time, each on a connection of its own (default 4). */
  commandConnections?: number;
}

/** An HTTP error answer of the panel; `status` tells 401/403 (token no longer valid) from the rest. */
export class HttpError extends Error {
  constructor(readonly status: number, path: string) {
    super(`Lupusec: HTTP ${status} for ${path}`);
  }
}

/** A command that waited too long for its turn and was dropped instead of being carried out late. */
export class ExpiredError extends Error {
  constructor(path: string, waitedMs: number) {
    super(`Lupusec: ${path} was not sent, it waited ${waitedMs} ms for its turn`);
  }
}

export interface Response<T = unknown> {
  status: number;
  data: T;
}

export interface PostOptions {
  /** A command: it runs on the command connections, next to the status requests and next to other commands. */
  priority?: boolean;
  /** Commands with the same key (the device) run one after the other, in the order they came. */
  key?: string;
  /** Drop the request if it could not be started within this time. */
  maxWaitMs?: number;
  /** Timeout of this request in ms. */
  timeoutMs?: number;
}

interface Job {
  start: () => void;
  expire: (waitedMs: number) => void;
  key?: string;
  queuedAt: number;
  timer?: NodeJS.Timeout;
}

/** Runs up to `limit` jobs at a time; jobs with the same key never overlap and keep their order. */
class Lane {
  private active = 0;
  private readonly waiting: Job[] = [];
  private readonly busyKeys = new Set<string>();

  constructor(private readonly limit: number) {}

  run<T>(fn: () => Promise<T>, path: string, opts: { key?: string; maxWaitMs?: number } = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        key: opts.key,
        queuedAt: Date.now(),
        start: () => {
          clearTimeout(job.timer);
          this.active++;
          if (job.key) this.busyKeys.add(job.key);
          Promise.resolve()
            .then(fn)
            .then(resolve, reject)
            .finally(() => {
              this.active--;
              if (job.key) this.busyKeys.delete(job.key);
              this.next();
            });
        },
        expire: waitedMs => reject(new ExpiredError(path, waitedMs)),
      };
      if (opts.maxWaitMs !== undefined) {
        job.timer = setTimeout(() => {
          const i = this.waiting.indexOf(job);
          if (i < 0) return; // already running
          this.waiting.splice(i, 1);
          job.expire(Date.now() - job.queuedAt);
        }, opts.maxWaitMs);
        job.timer.unref();
      }
      this.waiting.push(job);
      this.next();
    });
  }

  private next(): void {
    for (let i = 0; i < this.waiting.length && this.active < this.limit; ) {
      const job = this.waiting[i]!;
      if (job.key && this.busyKeys.has(job.key)) {
        i++;
        continue;
      }
      this.waiting.splice(i, 1);
      job.start();
    }
  }
}

/**
 * Minimal client for the Lupusec web interface.
 *
 * The panel serves several connections at the same time (measured on an XT2 Plus: status requests answer in
 * milliseconds while a Nuki command of 10 s is under way, and two commands sent together take as long as one).
 * So there are two lanes: status requests run strictly one after the other on one keep-alive connection, and
 * commands run next to them on a few connections of their own. A slow command no longer holds up anything else.
 */
export class LupusecClient {
  private readonly auth: string;
  private readonly pollAgent: http.Agent | https.Agent;
  private readonly commandAgent: http.Agent | https.Agent;
  private readonly polls = new Lane(1);
  private readonly commands: Lane;
  private token = '';
  private tokenTime = 0;
  private tokenRequest?: Promise<string>;

  constructor(private readonly opts: ClientOptions) {
    this.auth = 'Basic ' + Buffer.from(`${opts.username}:${opts.password}`).toString('base64');
    const n = Math.max(1, opts.commandConnections ?? 4);
    this.commands = new Lane(n);
    // The panel uses a self-signed certificate, so it cannot be verified.
    const agent = (maxSockets: number): http.Agent | https.Agent =>
      opts.https ? new https.Agent({ keepAlive: true, maxSockets, rejectUnauthorized: false }) : new http.Agent({ keepAlive: true, maxSockets });
    this.pollAgent = agent(1);
    this.commandAgent = agent(n);
  }

  /** Address of the web interface, e.g. `https://192.168.1.20` (the standard port is left out). */
  get url(): string {
    const scheme = this.opts.https ? 'https' : 'http';
    const port = this.opts.port ?? (this.opts.https ? 443 : 80);
    const standard = this.opts.https ? 443 : 80;
    return `${scheme}://${this.opts.host}${port === standard ? '' : `:${port}`}`;
  }

  close(): void {
    this.pollAgent.destroy();
    this.commandAgent.destroy();
  }

  get(path: string): Promise<Response> {
    const timeout = this.opts.pollTimeoutMs ?? 5000;
    return this.polls.run(() => this.withToken(this.pollAgent, timeout, token => this.request('GET', path, this.pollAgent, timeout, token)), path);
  }

  post(path: string, form: Record<string, string | number | boolean>, opts: PostOptions = {}): Promise<Response> {
    const body = new URLSearchParams(Object.entries(form).map(([k, v]) => [k, String(v)])).toString();
    const command = opts.priority === true;
    const agent = command ? this.commandAgent : this.pollAgent;
    const timeout = opts.timeoutMs ?? (command ? (this.opts.timeoutMs ?? 15_000) : (this.opts.pollTimeoutMs ?? 5000));
    const lane = command ? this.commands : this.polls;
    return lane.run(() => this.withToken(agent, timeout, token => this.request('POST', path, agent, timeout, token, body)), path, { key: opts.key, maxWaitMs: opts.maxWaitMs });
  }

  /** Force a new token on the next request. */
  invalidateToken(): void {
    this.token = '';
  }

  /** The token is shared by both lanes; only one request for a new one runs at a time. */
  private currentToken(agent: http.Agent | https.Agent, timeoutMs: number): Promise<string> {
    const ttl = this.opts.tokenTtlMs ?? 60_000;
    if (this.token && Date.now() - this.tokenTime <= ttl) return Promise.resolve(this.token);
    // The panel now and then answers the token request itself with 401 (seen while a second client was logged in);
    // the next try works, so it is repeated once.
    const fetch = (): Promise<Response> => this.request('GET', '/action/tokenGet', agent, timeoutMs, undefined);
    this.tokenRequest ??= fetch()
      .catch(err => {
        if (err instanceof HttpError && (err.status === 401 || err.status === 403)) return fetch();
        throw err;
      })
      .then(res => {
        const message = (res.data as { message?: string } | undefined)?.message;
        if (!message) throw new Error(`Lupusec: no token in response (HTTP ${res.status})`);
        this.token = message;
        this.tokenTime = Date.now();
        return message;
      })
      .finally(() => {
        this.tokenRequest = undefined;
      });
    return this.tokenRequest;
  }

  private async withToken<T>(agent: http.Agent | https.Agent, timeoutMs: number, fn: (token: string) => Promise<T>, retried = false): Promise<T> {
    const token = await this.currentToken(agent, timeoutMs);
    try {
      return await fn(token);
    } catch (err) {
      // The token can become invalid before its time (for example another login at the web interface).
      // Fetch a new one and try the request once more.
      if (err instanceof HttpError && (err.status === 401 || err.status === 403) && !retried) {
        if (this.token === token) this.invalidateToken();
        return this.withToken(agent, timeoutMs, fn, true);
      }
      throw err;
    }
  }

  private request(method: 'GET' | 'POST', path: string, agent: http.Agent | https.Agent, timeoutMs: number, token?: string, body?: string, retried = false): Promise<Response> {
    const lib = this.opts.https ? https : http;
    const port = this.opts.port ?? (this.opts.https ? 443 : 80);
    const headers: Record<string, string> = {
      Authorization: this.auth,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    };
    if (token) headers['X-Token'] = token;
    if (body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(body));
    return new Promise<Response>((resolve, reject) => {
      const req = lib.request({ host: this.opts.host, port, path, method, headers, agent }, res => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          if (status >= 400) {
            reject(new HttpError(status, path));
            return;
          }
          resolve({ status, data: parseLupusecJson(Buffer.concat(chunks).toString('utf8')) });
        });
        res.on('error', reject);
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error(`Lupusec: timeout for ${path}`)));
      req.on('error', (err: NodeJS.ErrnoException) => {
        // The panel closed an idle keep-alive connection just as it was used again: the request never reached it.
        if (!retried && req.reusedSocket && (err.code === 'ECONNRESET' || err.code === 'EPIPE')) {
          this.request(method, path, agent, timeoutMs, token, body, true).then(resolve, reject);
          return;
        }
        reject(err);
      });
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  // ---- Read endpoints -------------------------------------------------------------------

  async panelCond(): Promise<unknown> {
    const data = (await this.get('/action/panelCondGet')).data;
    if (!isObject(data) || (!isObject(data.updates) && !isObject(data.forms))) throw new Error('Lupusec: panelCondGet returned no panel state');
    return data;
  }

  /**
   * Sensors, power switches and universal IR devices, each row keyed by id/sid.
   * An answer without the sensor list (an error text, a login page, a busy panel) is an error, not an empty
   * system: otherwise all devices would look removed.
   */
  async deviceRows(): Promise<RawRow[]> {
    const sen = (await this.get('/action/deviceListGet')).data;
    if (!isObject(sen) || !Array.isArray(sen.senrows)) throw new Error('Lupusec: deviceListGet returned no device list');
    const pss = (await this.get('/action/deviceListPSSGet')).data;
    const upic = (await this.get('/action/deviceListUPICGet')).data;
    return [...(sen.senrows as RawRow[]), ...rows(pss, 'pssrows'), ...rows(upic, 'upicrows')];
  }

  /** Edit form of a device (configuration and extra run-time data). */
  async deviceEdit(id: string, kind: 'ss' | 'thermo' | 'shutter' | 'meter' = 'ss'): Promise<RawRow | undefined> {
    const path = {
      ss: '/action/deviceEditGet',
      thermo: '/action/deviceEditThermoGet',
      shutter: '/action/deviceEditShutterGet',
      meter: '/action/deviceEditMeterGet',
    }[kind];
    const res = await this.post(path, { id });
    const forms = (res.data as { forms?: Record<string, RawRow> } | undefined)?.forms;
    return forms?.ssform ?? forms?.thermoform ?? forms?.shutterform ?? forms?.meterform;
  }

  /**
   * Is the Nuki bridge the panel talks to reachable? The panel reports no signal for a Nuki, so (like
   * iobroker.lupusec) the address of the bridge is read from the panel and tried with a TCP connect.
   * `undefined`: the panel has no bridge configured.
   */
  async nukiBridgeReachable(timeoutMs = 2000): Promise<boolean | undefined> {
    const form = ((await this.get('/action/nukiGet')).data as { forms?: { nukiform?: RawRow } } | undefined)?.forms?.nukiform;
    const raw = typeof form?.url1 === 'string' ? form.url1.trim() : '';
    if (!raw) return undefined;
    let target: URL;
    try {
      target = new URL(/^https?:\/\//.test(raw) ? raw : `http://${raw}`);
    } catch {
      return undefined;
    }
    const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
    return probe(target.hostname, port, timeoutMs);
  }
}

/** TCP connect test. */
export function probe(host: string, port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function rows(data: unknown, key: string): RawRow[] {
  const list = isObject(data) ? data[key] : undefined;
  return Array.isArray(list) ? (list as RawRow[]) : [];
}
