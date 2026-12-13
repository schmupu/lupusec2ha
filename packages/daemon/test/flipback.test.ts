// Since 0.5.0 status polls run next to commands. A poll that arrives while "on" is still under way and "off" is
// already waiting reports the state from before "on", which is "off": 0.5.0 took that for the confirmation of
// "off", dropped the expectation, and the next poll showed "on" (the result of the first command) until "off"
// was through. Seen in Home Assistant and Apple Home as a tile that jumps back.
import { afterEach, describe, expect, it } from 'vitest';
import { LupusecClient, normalizeDevice, normalizePanel, type Snapshot } from '@lupusec2ha/core';
import { CommandHandler } from '../src/commands.js';
import { Expectations, expectedBy } from '../src/expectations.js';
import { startFakePanel, type FakePanel } from '../../core/test/fakepanel.js';
import * as f from '../../core/test/fixtures.js';

const topics = { baseTopic: 'lupusec2ha', discoveryPrefix: 'homeassistant', instance: 'lupusec', version: 'x' };
const plug = (on: boolean) => normalizeDevice({ id: 'RF:aa11', type: 24, name: 'P', area: 1, zone: 12, status: on ? '{WEB_MSG_PSS_ON}' : '{WEB_MSG_PSS_OFF}' })!;
const snap = (on: boolean): Snapshot => ({ panel: normalizePanel(f.panelCond), devices: new Map([['RF:aa11', plug(on)]]), timestamp: 0 });
const shown = (s: Snapshot): boolean => s.devices.get('RF:aa11')!.values.status_ex as boolean;
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

describe('Expectations while a command is under way', () => {
  it('does not take the state from before the command for its confirmation', () => {
    let t = 0;
    const ex = new Expectations(10_000, () => t);
    const on = expectedBy(plug(false), { kind: 'power', on: true });
    const off = expectedBy(plug(false), { kind: 'power', on: false });
    ex.expect(on); // "on" is sent
    ex.expect(off); // "off" arrives and waits
    // a poll during "on": the panel still reports off, which is not the confirmation of the waiting "off"
    expect(shown(ex.apply(snap(false)))).toBe(false);
    expect(ex.size).toBe(1);
    ex.release(on); // "on" is through (the newer expectation stays as it is)
    expect(shown(ex.apply(snap(true)))).toBe(false); // the panel reports the result of "on": not shown
    ex.release(off); // "off" is through
    expect(shown(ex.apply(snap(true)))).toBe(false); // a poll from before the end of "off"
    expect(shown(ex.apply(snap(false)))).toBe(false);
    expect(ex.size).toBe(0); // confirmed now
  });

  it('drops an expectation whose command never reported back', () => {
    let t = 0;
    const ex = new Expectations(10_000, () => t);
    ex.expect(expectedBy(plug(false), { kind: 'power', on: true }));
    t = 119_000;
    expect(shown(ex.apply(snap(false)))).toBe(true);
    t = 121_000;
    expect(shown(ex.apply(snap(false)))).toBe(false);
    expect(ex.size).toBe(0);
  });
});

describe('quick switching with polls next to the commands', () => {
  let panel: FakePanel;
  let client: LupusecClient;
  afterEach(async () => {
    client.close();
    await panel.close();
  });

  /** Sends the payloads `gapMs` apart and returns what Home Assistant would have been shown, sampled every 10 ms. */
  const run = async (payloads: string[], gapMs: number): Promise<{ seen: boolean[]; real: boolean; requested: boolean[] }> => {
    panel = await startFakePanel();
    panel.delays['/action/haExecutePost'] = 120;
    client = new LupusecClient({ host: '127.0.0.1', port: panel.port, username: 'a', password: 'b' });
    const expectations = new Expectations();
    // what the panel reports: the result of the last command it has finished
    const real = (): boolean => {
      const done = panel.requests.filter(r => r.path === '/action/haExecutePost' && r.done !== undefined);
      return done.length ? /sw%3Don/.test(done.at(-1)!.body) : false;
    };
    const handler = new CommandHandler(client, topics, () => snap(real()), { controls: new Set(['switch']), expectations, afterCommand: () => {} });
    const seen: boolean[] = [];
    const requested: boolean[] = [];
    let wanted: boolean | undefined;
    const violations: string[] = [];
    const timer = setInterval(() => {
      const now = shown(expectations.apply(snap(real())));
      if (seen.at(-1) !== now) seen.push(now);
      if (wanted !== undefined && now !== wanted) violations.push(`shown ${now} while ${wanted} was requested last`);
    }, 10);
    const all: Promise<void>[] = [];
    for (const p of payloads) {
      wanted = p === 'ON';
      requested.push(wanted);
      all.push(handler.handle('lupusec2ha/lupusec/RF_aa11/cmd/power', p));
      await sleep(gapMs);
    }
    await Promise.all(all);
    await sleep(60);
    clearInterval(timer);
    expect(violations).toEqual([]);
    return { seen, real: real(), requested };
  };

  it('on, then off while "on" is still under way: never jumps back to on', async () => {
    const { seen, real } = await run(['ON', 'OFF'], 40);
    expect(seen).toEqual([true, false]);
    expect(real).toBe(false);
  });

  it('eight quick toggles: always shows what was requested last, and ends in that state', async () => {
    const { seen, real, requested } = await run(['ON', 'OFF', 'ON', 'OFF', 'ON', 'OFF', 'ON', 'OFF'], 50);
    expect(seen).toEqual(requested);
    expect(real).toBe(false);
  });

  it('toggles slower than the panel: the same', async () => {
    const { seen, real, requested } = await run(['ON', 'OFF', 'ON'], 170);
    expect(seen).toEqual(requested);
    expect(real).toBe(true);
  });
});
