import * as http from 'node:http';
import * as https from 'node:https';
import type { RawRow } from './types.js';
import { parseLupusecJson } from './util.js';

export interface ClientOptions {
  host: string;
  port?: number;
  https?: boolean;
  username: string;
  password: string;
  timeoutMs?: number;
  /** Token lifetime in ms before a new token is requested (panel default: 60 s). */
  tokenTtlMs?: number;
}

/** An HTTP error answer of the panel; `status` tells 401/403 (token no longer valid) from the rest. */
export class HttpError extends Error {
  constructor(readonly status: number, path: string) {
    super(`Lupusec: HTTP ${status} for ${path}`);
  }
}

export interface Response<T = unknown> {
  status: number;
  data: T;
}

/**
 * Minimal client for the Lupusec web interface.
 * The panel handles only one connection at a time, so all requests are strictly serialised
 * and use a single keep-alive socket.
 */
export class LupusecClient {
  private readonly auth: string;
  private readonly agent: http.Agent | https.Agent;
  private token = '';
  private tokenTime = 0;
  /** Requests waiting for their turn: commands (`high`) go before polls (`low`). */
  private readonly waiting: { high: Array<() => void>; low: Array<() => void> } = { high: [], low: [] };
  private busy = false;

  constructor(private readonly opts: ClientOptions) {
    this.auth = 'Basic ' + Buffer.from(`${opts.username}:${opts.password}`).toString('base64');
    this.agent = opts.https
      ? new https.Agent({ keepAlive: true, maxSockets: 1, rejectUnauthorized: false })
      : new http.Agent({ keepAlive: true, maxSockets: 1 });
  }

  close(): void {
    this.agent.destroy();
  }

  get(path: string): Promise<Response> {
    return this.enqueue(() => this.withToken(token => this.request('GET', path, token)));
  }

  /** `priority`: the request goes before waiting polls (used for commands). */
  post(path: string, form: Record<string, string | number | boolean>, opts: { priority?: boolean } = {}): Promise<Response> {
    const body = new URLSearchParams(Object.entries(form).map(([k, v]) => [k, String(v)])).toString();
    return this.enqueue(() => this.withToken(token => this.request('POST', path, token, body)), opts.priority);
  }

  /** Force a new token on the next request. */
  invalidateToken(): void {
    this.token = '';
  }

  /** One request at a time; a request with priority overtakes the waiting ones without priority. */
  private enqueue<T>(fn: () => Promise<T>, priority = false): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job = (): void => {
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            this.busy = false;
            this.next();
          });
      };
      (priority ? this.waiting.high : this.waiting.low).push(job);
      this.next();
    });
  }

  private next(): void {
    if (this.busy) return;
    const job = this.waiting.high.shift() ?? this.waiting.low.shift();
    if (!job) return;
    this.busy = true;
    job();
  }

  private async withToken<T>(fn: (token: string) => Promise<T>, retried = false): Promise<T> {
    const ttl = this.opts.tokenTtlMs ?? 60_000;
    if (!this.token || Date.now() - this.tokenTime > ttl) {
      const res = await this.request('GET', '/action/tokenGet', undefined);
      const message = (res.data as { message?: string } | undefined)?.message;
      if (!message) throw new Error(`Lupusec: no token in response (HTTP ${res.status})`);
      this.token = message;
      this.tokenTime = Date.now();
    }
    try {
      return await fn(this.token);
    } catch (err) {
      // The token can become invalid before its time (for example another login at the web interface).
      // Fetch a new one and try the request once more.
      if (err instanceof HttpError && (err.status === 401 || err.status === 403) && !retried) {
        this.invalidateToken();
        return this.withToken(fn, true);
      }
      throw err;
    }
  }

  private request(method: 'GET' | 'POST', path: string, token?: string, body?: string): Promise<Response> {
    const lib = this.opts.https ? https : http;
    const port = this.opts.port ?? (this.opts.https ? 443 : 80);
    const headers: Record<string, string> = {
      Authorization: this.auth,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    };
    if (token) headers['X-Token'] = token;
    if (body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(body));
    return new Promise<Response>((resolve, reject) => {
      const req = lib.request(
        { host: this.opts.host, port, path, method, headers, agent: this.agent },
        res => {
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
        },
      );
      req.setTimeout(this.opts.timeoutMs ?? 15_000, () => req.destroy(new Error(`Lupusec: timeout for ${path}`)));
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  // ---- Read endpoints -------------------------------------------------------------------

  async panelCond(): Promise<unknown> {
    return (await this.get('/action/panelCondGet')).data;
  }

  /** Sensors, power switches and universal IR devices, each row keyed by id/sid. */
  async deviceRows(): Promise<RawRow[]> {
    const [sen, pss, upic] = await Promise.all([
      this.get('/action/deviceListGet'),
      this.get('/action/deviceListPSSGet'),
      this.get('/action/deviceListUPICGet'),
    ]);
    return [
      ...rows(sen.data, 'senrows'),
      ...rows(pss.data, 'pssrows'),
      ...rows(upic.data, 'upicrows'),
    ];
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
}

function rows(data: unknown, key: string): RawRow[] {
  const list = (data as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(list) ? (list as RawRow[]) : [];
}
