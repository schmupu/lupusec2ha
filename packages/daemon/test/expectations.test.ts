import { describe, expect, it } from 'vitest';
import { normalizeDevice, normalizePanel, type Snapshot } from '@lupusec2ha/core';
import { Expectations, expectedBy } from '../src/expectations.js';
import * as f from '../../core/test/fixtures.js';

const plug = (on: boolean) => normalizeDevice({ id: 'RF:aa11', type: 24, name: 'P', area: 1, zone: 12, status: on ? '{WEB_MSG_PSS_ON}' : '{WEB_MSG_PSS_OFF}' })!;
const snap = (on: boolean): Snapshot => ({ panel: normalizePanel(f.panelCond), devices: new Map([['RF:aa11', plug(on)]]), timestamp: 0 });
const state = (s: Snapshot) => s.devices.get('RF:aa11')!.values.status_ex;

describe('Expectations', () => {
  it('shows the expected value while the panel still reports the old one, then releases on confirmation', () => {
    let t = 0;
    const ex = new Expectations(10_000, () => t);
    const exp = expectedBy(plug(false), { kind: 'power', on: true });
    ex.expect(exp);
    expect(state(ex.apply(snap(false)))).toBe(true); // in flight: stale poll must not flip it back
    ex.release(exp);
    t = 3000;
    const original = snap(false);
    expect(state(ex.apply(original))).toBe(true);
    expect(state(original)).toBe(false); // input untouched
    expect(state(ex.apply(snap(true)))).toBe(true); // confirmed
    expect(ex.size).toBe(0);
    expect(state(ex.apply(snap(false)))).toBe(false); // later changes are real again
  });

  it('gives up after the hold time so that a failed command shows the real state', () => {
    let t = 0;
    const ex = new Expectations(10_000, () => t);
    const exp = expectedBy(plug(false), { kind: 'power', on: true });
    ex.expect(exp);
    ex.release(exp);
    t = 10_001;
    expect(state(ex.apply(snap(false)))).toBe(false);
    expect(ex.size).toBe(0);
  });

  it('cancel removes the expectation', () => {
    const ex = new Expectations();
    const exp = expectedBy(plug(false), { kind: 'power', on: true });
    ex.expect(exp);
    ex.cancel(exp);
    expect(state(ex.apply(snap(false)))).toBe(false);
  });

  it('covers the alarm panel modes and thermostat values', () => {
    const ex = new Expectations();
    ex.expect(expectedBy(undefined, { kind: 'arm', area: 1, mode: 4 }));
    expect(ex.apply(snap(false)).panel.modes[1]).toBe(4);
    const th = normalizeDevice(f.thermostat)!;
    expect(expectedBy(th, { kind: 'setpoint', celsius: 21.3 })).toEqual([{ id: th.id, key: 'set_temperature', value: 21.5 }]);
    expect(expectedBy(th, { kind: 'thermoMode', mode: 'auto' }).map(e => [e.key, e.value])).toEqual([['off', false], ['mode', 1]]);
  });
});
