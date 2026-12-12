import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as f from './fixtures.js';

export interface FakePanel {
  port: number;
  requests: { method: string; path: string; token?: string; auth?: string; body: string }[];
  maxConcurrent: number;
  failing: boolean;
  /** Number of Nuki commands that are answered with result 0 before one succeeds. */
  nukiFailures: number;
  /** The next N requests (except the token request) are answered with HTTP 401. */
  unauthorized: number;
  close(): Promise<void>;
}

/** Tiny stand-in for the Lupusec web interface. */
export async function startFakePanel(): Promise<FakePanel> {
  let active = 0;
  const state: FakePanel = { port: 0, requests: [], maxConcurrent: 0, failing: false, nukiFailures: 0, unauthorized: 0, close: async () => {} };
  const server = http.createServer((req, res) => {
    active++;
    state.maxConcurrent = Math.max(state.maxConcurrent, active);
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      state.requests.push({ method: req.method!, path: req.url!, token: req.headers['x-token'] as string, auth: req.headers.authorization, body });
      setTimeout(() => {
        active--;
        if (state.failing) {
          res.statusCode = 500;
          res.end('boom');
          return;
        }
        if (state.unauthorized > 0 && req.url !== '/action/tokenGet') {
          state.unauthorized--;
          res.statusCode = 401;
          res.end('no');
          return;
        }
        const json = (o: unknown) => res.end(JSON.stringify(o, null, '\t').replace(/\n/g, '\r\n'));
        switch (req.url) {
          case '/action/tokenGet': return json({ result: 1, message: 'TOKEN123' });
          case '/action/panelCondGet': return json(f.panelCond);
          case '/action/deviceListGet': return json({ senrows: [f.contactOpen, f.roomSensor, f.nukiUnlocked, f.unknownType] });
          case '/action/deviceListPSSGet': return json({ pssrows: [{ id: f.powerMeter.id, type: 48, name: f.powerMeter.name, status: f.powerMeter.status, level: -1 }] });
          case '/action/deviceListUPICGet': return json({ upicrows: [] });
          case '/action/deviceEditGet': return json({ forms: { ssform: { id: new URLSearchParams(body).get('id'), bypass: 1 } } });
          case '/action/nukiCmd': return json({ result: state.nukiFailures-- > 0 ? 0 : 1 });
          case '/action/haExecutePost':
          case '/action/deviceSwitchDimmerPost':
          case '/action/deviceEditThermoPost':
          case '/action/panelCondPost': return json({ result: 1 });
          default: res.statusCode = 404; return res.end('not found');
        }
      }, 5);
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  state.port = (server.address() as AddressInfo).port;
  state.close = () => new Promise(r => { server.closeAllConnections(); server.close(() => r()); });
  return state;
}
