import { describe, expect, it } from 'vitest';
import { formatAgo, formatCount, formatDuration, formatRate, formatSpan, localTimes, statsLabel, windowMs } from './format';
import { NOW, ago } from './fixtures';
import { describeObservation, mergeRecent, nextBackoff, visibleRange } from './stream';
import { observation } from './fixtures';

const H = 3_600_000;

describe('format', () => {
  it('counts', () => {
    expect([0, 7, 999, 1000, 1234, 15_400, 999_999, 2_500_000].map(formatCount)).toEqual(['0', '7', '999', '1k', '1.2k', '15k', '1M', '2.5M']);
  });

  it('rates are averages over the window and never extrapolate a handful of calls', () => {
    expect(formatRate(128, H)).toBe('128/h');
    expect(formatRate(32, H / 4)).toBe('128/h');
    expect(formatRate(2, H / 4)).toBe('2×');
    expect(formatRate(30, 24 * H)).toBe('1.3/h');
    expect(formatRate(6, 24 * H)).toBe('6/d');
    expect(formatRate(3, 168 * H)).toBe('3×');
    expect(formatRate(0, H)).toBe('0×');
    expect(formatRate(4, 0)).toBe('4×');
  });

  it('durations', () => {
    expect([0.4, 340, 999.6, 1250, 12_400, 59_960, 120_000, 900_000].map(formatDuration)).toEqual(['<1ms', '340ms', '1s', '1.3s', '12s', '1m', '2m', '15m']);
  });

  it('ages against the passed clock', () => {
    expect(formatAgo(ago(2), NOW)).toBe('just now');
    expect(formatAgo(ago(-30), NOW)).toBe('just now'); // clock skew
    expect(formatAgo(ago(42), NOW)).toBe('42s ago');
    expect(formatAgo(ago(180), NOW)).toBe('3m ago');
    expect(formatAgo(ago(7300), NOW)).toBe('2h ago');
    expect(formatAgo(ago(200_000), NOW)).toBe('2d ago');
    expect(formatAgo(undefined, NOW)).toBe('');
    expect(formatAgo('not a date', NOW)).toBe('');
  });

  it('windows and labels', () => {
    expect(windowMs({ from: ago(3600), to: ago(0) })).toBe(H);
    expect(windowMs({ from: 'x', to: 'y' })).toBe(0);
    expect([900_000, H, 24 * H, 168 * H, 5400_000].map(formatSpan)).toEqual(['15m', '1h', '24h', '7d', '1.5h']);
    expect(statsLabel({ count: 0, errors: 0 }, H, NOW)).toBe('');
    expect(statsLabel({ count: 5, errors: 0 }, H, NOW)).toBe('5/h');
  });
});

describe('feed helpers', () => {
  it('merges the refetch and the stream without doubling, keeping real duplicates', () => {
    const a = observation({ ts: ago(10) });
    const b = observation({ ts: ago(5) });
    const first = mergeRecent([], [a, a, b]);
    expect(first).toEqual([b, a, a]);
    expect(mergeRecent(first, [a, b])).toBe(first);
    const c = observation({ ts: ago(1) });
    expect(mergeRecent(first, [c, b])).toEqual([c, b, a, a]);
    expect(mergeRecent([], [a, b, c], 2)).toEqual([c, b]);
  });

  it('computes the visible rows', () => {
    expect(visibleRange(0, 100, 20, 0)).toEqual({ start: 0, end: 0, offset: 0, height: 0 });
    expect(visibleRange(0, 100, 20, 1000, 2)).toEqual({ start: 0, end: 7, offset: 0, height: 20000 });
    expect(visibleRange(2000, 100, 20, 1000, 2)).toEqual({ start: 98, end: 107, offset: 1960, height: 20000 });
    // scrolled past the end (the list shrank): the last rows are still rendered
    expect(visibleRange(999_999, 100, 20, 50, 2)).toEqual({ start: 43, end: 50, offset: 860, height: 1000 });
  });

  it('backs off up to 15s', () => {
    let ms = 0;
    const seen: number[] = [];
    for (let i = 0; i < 7; i++) seen.push((ms = nextBackoff(ms)));
    expect(seen).toEqual([1000, 1800, 3240, 5832, 10498, 15000, 15000]);
  });

  it('puts the times in a sentence of lay into the time of this computer', () => {
    const at = new Date(2026, 6, 24, 9, 5, 7);
    expect(localTimes(`3 calls, last at ${at.toISOString()}`)).toBe('3 calls, last at 2026-07-24 09:05:07');
    expect(localTimes('3 calls in 1h')).toBe('3 calls in 1h');
  });

  it('describes each kind of observation', () => {
    expect(describeObservation(observation())).toBe('POST api.stripe.com/v1/charges');
    expect(describeObservation(observation({ kind: 'http-in', route: '/s/intake/:id' }))).toBe('POST /s/intake/:id');
    expect(describeObservation(observation({ kind: 'function-run', attrs: { function: 'sync', trigger: 'cron' } }))).toBe('sync (cron)');
    expect(describeObservation(observation({ kind: 'navigation', route: '/settings', attrs: { from: '/' } }))).toBe('/ → /settings');
    expect(describeObservation(observation({ kind: 'connect', port: 443 }))).toBe('api.stripe.com:443');
    expect(describeObservation(observation({ kind: 'data-write', attrs: { object: 'person', app: 'crm' } }))).toBe('person by crm');
  });
});
