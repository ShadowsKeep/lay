import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SecurityAnswer } from '../../../src/security/types';
import { ApiRequestError } from '../api';
import { POLL_MS, createSecurityData } from './data';

const answer = (change: Partial<SecurityAnswer> = {}): SecurityAnswer => ({
  v: 1,
  ran: true,
  first: ['one'],
  services: [],
  sources: [],
  groups: [],
  snoozed: { title: 'SNOOZED', rows: [] },
  gone: { title: 'GONE', rows: [] },
  notChecked: [],
  missing: { title: 'NOT CHECKED', groups: [] },
  totals: { installed: 0, asked: 0, rows: 0, packages: 0 },
  notes: [],
  canChange: true,
  canCheck: true,
  online: 'on',
  daily: false,
  days: { first: '2026-12-26', last: '2027-12-25' },
  ...change,
});

/** A server whose answers come when the test gives them. */
function setup() {
  const asked: Array<{ path: string; body?: unknown; ok: (a: SecurityAnswer) => void; fail: (e: unknown) => void }> = [];
  const data = createSecurityData((path, body) => new Promise((ok, fail) => asked.push({ path, body, ok, fail })));
  return { data, asked, paths: () => asked.map((a) => a.path) };
}
const settled = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('what the page knows about the security check', () => {
  it('is asked for once, by whoever needs it first, and again only after that', async () => {
    const { data, asked, paths } = setup();
    data.refresh();
    expect(paths()).toEqual([]);
    data.need();
    data.need();
    expect(paths()).toEqual(['']);
    asked[0].ok(answer());
    await settled();
    expect(data.get()).toMatchObject({ loading: false, answer: { first: ['one'] } });
    data.refresh();
    expect(paths()).toEqual(['', '']);
  });

  it('is asked for every two seconds while a check runs and somebody looks', async () => {
    const { data, asked } = setup();
    const off = data.subscribe(() => undefined);
    data.need();
    asked[0].ok(answer({ busy: true }));
    await settled();
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(asked).toHaveLength(2);
    // not again before that one has its answer
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(asked).toHaveLength(2);
    asked[1].ok(answer({ busy: true }));
    await settled();
    off();
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(asked).toHaveLength(2);
    // whoever looks again goes on with it
    data.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(asked).toHaveLength(3);
    asked[2].ok(answer());
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(asked).toHaveLength(3);
  });

  it('keeps what was there when it cannot be read again, says why, and tries on while a check runs', async () => {
    const { data, asked } = setup();
    data.subscribe(() => undefined);
    data.need();
    asked[0].ok(answer({ busy: true }));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    asked[1].fail(new ApiRequestError(500, 'broken'));
    await settled();
    expect(data.get()).toMatchObject({ error: 'broken', loading: false, answer: { first: ['one'] } });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    asked[2].ok(answer({ first: ['two'] }));
    await settled();
    expect(data.get().error).toBeUndefined();
    expect(data.get().answer?.first).toEqual(['two']);
  });
});

describe('a button', () => {
  it('sends what it is for, waits, and shows the answer to it', async () => {
    const { data, asked } = setup();
    data.need();
    asked[0].ok(answer());
    await settled();
    const done = data.press('snooze', { row: 'npm/a@1.0.0', mark: 'm', until: '2027-01-01', reason: 'why' });
    expect(asked[1]).toMatchObject({ path: '/snooze', body: { row: 'npm/a@1.0.0', mark: 'm', until: '2027-01-01', reason: 'why' } });
    expect(data.get().waits).toBe('snooze');
    asked[1].ok(answer({ first: ['two'] }));
    expect(await done).toBe(true);
    expect(data.get()).toMatchObject({ answer: { first: ['two'] } });
    expect(data.get().waits).toBeUndefined();
  });

  it('is not pressed twice', async () => {
    const { data, asked } = setup();
    void data.press('check', {});
    expect(await data.press('check', {})).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it('that was refused says why and asks what is true now', async () => {
    const { data, asked } = setup();
    data.need();
    asked[0].ok(answer());
    await settled();
    const done = data.press('check', { yes: 'old' });
    asked[1].fail(new ApiRequestError(409, 'the question has changed'));
    expect(await done).toBe(false);
    expect(data.get().refused).toEqual({ button: 'check', why: 'the question has changed' });
    expect(data.get().refused).not.toHaveProperty('row');
    expect(asked[2]).toMatchObject({ path: '' });
    asked[2].ok(answer({ first: ['new'] }));
    await settled();
    // the reason stays until the next button
    expect(data.get()).toMatchObject({ refused: { button: 'check' }, answer: { first: ['new'] } });
    const again = data.press('check', { yes: 'new' });
    expect(data.get().refused).toBeUndefined();
    asked[3].ok(answer({ busy: true }));
    expect(await again).toBe(true);
  });

  it('that was refused for one package names it, and is forgotten when the page is left', async () => {
    const { data, asked } = setup();
    data.need();
    asked[0].ok(answer());
    await settled();
    const done = data.press('snooze', { row: 'npm/a@1.0.0', mark: 'old', until: '2027-01-01', reason: 'why' });
    asked[1].fail(new ApiRequestError(409, 'read it again'));
    await done;
    expect(data.get().refused).toEqual({ button: 'snooze', row: 'npm/a@1.0.0', why: 'read it again' });
    let drawn = 0;
    data.subscribe(() => void drawn++);
    data.forget();
    expect(data.get()).not.toHaveProperty('refused');
    expect(data.get().answer).toBeDefined();
    data.forget();
    expect(drawn).toBe(1);
  });

  it('wins over an answer that was on its way, and what changed meanwhile is asked for after it', async () => {
    const { data, asked, paths } = setup();
    data.need();
    const done = data.press('settings', { daily: true });
    asked[0].ok(answer({ first: ['before the button'] }));
    await settled();
    expect(data.get().answer).toBeUndefined();
    data.refresh();
    expect(paths()).toEqual(['', '/settings']);
    asked[1].ok(answer({ daily: true }));
    await done;
    expect(data.get().answer?.daily).toBe(true);
    expect(paths()).toEqual(['', '/settings', '']);
  });
});
