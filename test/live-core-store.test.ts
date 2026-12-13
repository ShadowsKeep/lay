import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bucketKey, openLiveStore, resolveWindow } from '../src/live/store.js';
import { LIVE_LIMITS, type CoverageClaim, type LiveStore, type SanitizedObservation } from '../src/live/types.js';

const NOW = '2026-12-12T12:00:00.000Z';
const clock = () => new Date(NOW);
const dirs: string[] = [];
const stores: LiveStore[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lay-live-store-'));
  dirs.push(dir);
  return dir;
}
async function open(dir?: string, extra: { ringSize?: number; retentionDays?: number } = {}): Promise<LiveStore> {
  const store = await openLiveStore({ ...(dir ? { dir } : {}), now: clock, flushMs: 60_000, ...extra });
  stores.push(store);
  return store;
}
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function obs(ts: string, extra: Partial<SanitizedObservation> = {}): SanitizedObservation {
  return {
    ts,
    source: { collector: 'node', service: 'api' },
    kind: 'http-out',
    method: 'GET',
    host: 'api.stripe.com',
    path: '/v1/charges',
    status: 200,
    durationMs: 20,
    ok: true,
    count: 1,
    ...extra,
  };
}
const claim = (from: string, to: string, extra: Partial<CoverageClaim> = {}): CoverageClaim => ({
  collector: 'node',
  service: 'api',
  sees: ['http-out'],
  completeness: 'exact',
  from,
  to,
  ...extra,
});

describe('resolveWindow', () => {
  it('resolves presets and explicit ranges', () => {
    expect(resolveWindow(undefined, NOW)).toEqual({ from: '2026-12-12T11:00:00.000Z', to: NOW, label: '1h' });
    expect(resolveWindow('7d', NOW).from).toBe('2026-12-05T12:00:00.000Z');
    expect(resolveWindow('2026-12-12T10:00:00Z..2026-12-12T10:30:00+00:00', NOW)).toMatchObject({
      from: '2026-12-12T10:00:00.000Z',
      to: '2026-12-12T10:30:00.000Z',
    });
  });
  it('throws on anything else', () => {
    for (const bad of ['2h', 'toString', '2026-12-12..2026-12-13', '2026-12-12T11:00:00Z..2026-12-12T10:00:00Z', 'a..b..c']) {
      expect(() => resolveWindow(bad, NOW), bad).toThrow(/invalid window/);
    }
  });
});

describe('LiveStore', () => {
  it('aggregates per minute and keeps dimensions apart', async () => {
    const store = await open();
    store.add([
      obs('2026-12-12T11:30:01.000Z'),
      obs('2026-12-12T11:30:59.000Z', { durationMs: 7000 }),
      obs('2026-12-12T11:31:00.000Z'),
      obs('2026-12-12T11:30:05.000Z', { status: 500, ok: false }),
      obs('2026-12-12T11:30:05.000Z', { attrs: { function: 'a' } }),
    ]);
    const { buckets } = store.snapshot(resolveWindow('1h', NOW));
    expect(buckets).toHaveLength(4);
    const first = buckets.find((b) => b.minute === '2026-12-12T11:30Z' && b.statusClass === '2xx' && !b.attrs)!;
    expect(first).toMatchObject({ count: 2, errors: 0, timed: 2, sumMs: 7020, maxMs: 7000, statuses: { '200': 2 } });
    expect(first.hist[2]).toBe(1);
    expect(first.hist[10]).toBe(1);
    expect(first.firstTs).toBe('2026-12-12T11:30:01.000Z');
    expect(first.lastTs).toBe('2026-12-12T11:30:59.000Z');
    expect(buckets.map(bucketKey)).toEqual([...buckets.map(bucketKey)].sort());
  });

  it('includes buckets from floor(from) up to, not including, to', async () => {
    const store = await open();
    for (const ts of ['10:59:59.999', '11:00:00.000', '11:00:30.000', '11:59:59.999', '12:00:00.000']) store.add([obs(`2026-12-12T${ts}Z`)]);
    const window = resolveWindow('2026-12-12T11:00:30Z..2026-12-12T12:00:00Z', NOW);
    const snap = store.snapshot(window);
    expect(snap.buckets.map((b) => b.minute)).toEqual(['2026-12-12T11:00Z', '2026-12-12T11:59Z']);
    expect(snap.buckets[0]!.count).toBe(2);
    expect(snap.recent.map((o) => o.ts.slice(11, 19))).toEqual(['11:00:00', '11:00:30', '11:59:59']);
  });

  it('merges claims that differ only in time, clips and keeps the others apart', async () => {
    const store = await open();
    store.claim(claim('2026-12-12T10:00:00Z', '2026-12-12T11:10:00Z'));
    store.claim(claim('2026-12-12T11:10:00.500Z', '2026-12-12T11:20:00Z'));
    store.claim(claim('2026-12-12T11:40:00Z', '2026-12-12T11:50:00Z'));
    store.claim(claim('2026-12-12T11:00:00Z', '2026-12-12T11:05:00Z', { completeness: 'lower-bound' }));
    const snap = store.snapshot(resolveWindow('1h', NOW));
    expect(snap.claims.map((c) => [c.completeness, c.from.slice(11, 19), c.to.slice(11, 19)])).toEqual([
      ['exact', '11:00:00', '11:20:00'],
      ['exact', '11:40:00', '11:50:00'],
      ['lower-bound', '11:00:00', '11:05:00'],
    ]);
    const before = store.revision;
    store.claim(claim('2026-12-12T11:41:00Z', '2026-12-12T11:49:00Z'));
    expect(store.revision).toBe(before);
  });

  it('skips seen dedupe keys and notifies subscribers', async () => {
    const store = await open();
    const events: number[] = [];
    const off = store.subscribe((e) => events.push(e.accepted));
    expect(store.add([obs(NOW, { dedupeKey: 'k1' }), obs(NOW, { dedupeKey: 'k1' })])).toEqual({ accepted: 1, duplicates: 1 });
    expect(store.add([obs(NOW, { dedupeKey: 'k1' })])).toEqual({ accepted: 0, duplicates: 1 });
    expect(store.recent(10)).toHaveLength(1);
    expect(store.recent(10)[0]).not.toHaveProperty('dedupeKey');
    off();
    store.add([obs(NOW)]);
    expect(events).toEqual([1]);
  });

  it('collapses keys past the per-minute budget into :overflow without losing counts', async () => {
    const store = await open();
    const n = LIVE_LIMITS.maxKeysPerMinute + 500;
    store.add(Array.from({ length: n }, (_, i) => obs('2026-12-12T11:30:00.000Z', { path: `/p${i}` })));
    const { buckets } = store.snapshot(resolveWindow('1h', NOW));
    expect(buckets.length).toBeLessThanOrEqual(LIVE_LIMITS.maxKeysPerMinute + 1);
    expect(buckets.find((b) => b.path === ':overflow')!.count).toBe(500);
    expect(buckets.reduce((sum, b) => sum + b.count, 0)).toBe(n);
  });

  it('persists, reloads byte-identically and hides dedupe keys on disk', async () => {
    const dir = await tempDir();
    const a = await open(dir);
    a.add([obs('2026-12-11T23:59:30.000Z'), obs('2026-12-12T11:30:00.000Z', { dedupeKey: 'raw-record-id-123' }), obs('2026-12-12T11:30:01.000Z')]);
    a.claim(claim('2026-12-12T11:00:00Z', '2026-12-12T11:59:00Z'));
    a.setState('cursor', '42');
    a.setState('batch:b1', '1');
    await a.flush();
    const window = resolveWindow('24h', NOW);
    const snapshot = a.snapshot(window);
    await a.close();

    expect((await readdir(dir)).sort()).toEqual(['2026-12-11.ndjson', '2026-12-12.ndjson', 'recent.ndjson', 'state.json']);
    expect(await readFile(path.join(dir, 'state.json'), 'utf8')).not.toContain('raw-record-id-123');

    const b = await open(dir);
    const reloaded = b.snapshot(window);
    expect(JSON.stringify({ ...reloaded, revision: 0 })).toBe(JSON.stringify({ ...snapshot, revision: 0 }));
    expect(b.getState('cursor')).toBe('42');
    expect(b.getState('batch:b1')).toBe('1');
    expect(b.getState('batch:b2')).toBeUndefined();
    expect(b.add([obs('2026-12-12T11:30:00.000Z', { dedupeKey: 'raw-record-id-123' })])).toEqual({ accepted: 0, duplicates: 1 });
  });

  it('skips torn and unreadable lines', async () => {
    const dir = await tempDir();
    const a = await open(dir);
    a.add([obs('2026-12-12T11:30:00.000Z')]);
    await a.close();
    await appendFile(path.join(dir, '2026-12-12.ndjson'), 'garbage\n{"t":"bucket","bucket":{"min');
    const b = await open(dir);
    b.add([obs('2026-12-12T11:31:00.000Z')]);
    await b.close();
    const c = await open(dir);
    expect(c.snapshot(resolveWindow('1h', NOW)).buckets.map((x) => x.count)).toEqual([1, 1]);
  });

  it('refresh picks up another process without counting its own writes twice', async () => {
    const dir = await tempDir();
    const server = await open(dir);
    const events: number[] = [];
    server.subscribe((e) => events.push(e.accepted));
    server.add([obs('2026-12-12T11:30:00.000Z')]);
    await server.flush();
    const importer = await open(dir);
    importer.add([obs('2026-12-12T11:30:00.000Z'), obs('2026-12-12T11:31:00.000Z')]);
    importer.claim(claim('2026-12-12T11:00:00Z', '2026-12-12T11:59:00Z'));
    await importer.close();
    await server.refresh();
    await server.refresh();
    const snap = server.snapshot(resolveWindow('1h', NOW));
    expect(snap.buckets.map((b) => b.count)).toEqual([2, 1]);
    expect(snap.claims).toHaveLength(1);
    expect(snap.recent).toHaveLength(3);
    expect(events).toEqual([1, 2]);
  });

  it('reloads when the data folder is erased', async () => {
    const dir = await tempDir();
    const store = await open(dir);
    store.add([obs('2026-12-12T11:30:00.000Z')]);
    await store.flush();
    await rm(dir, { recursive: true, force: true });
    await store.refresh();
    expect(store.snapshot(resolveWindow('1h', NOW)).buckets).toEqual([]);
  });

  it('deletes day files past retention only after a write, in a marked folder, and only its own records', async () => {
    const out = await tempDir();
    const dir = path.join(out, 'live');
    await mkdir(dir, { recursive: true });
    const record = '{"t":"bucket","w":"abc","bucket":{}}\n';
    await writeFile(path.join(dir, '2026-11-01.ndjson'), record);
    await writeFile(path.join(dir, '2026-11-02.ndjson'), 'my own notes\n');
    await writeFile(path.join(dir, '2026-12-11.ndjson'), record);
    // no marker: not known to be lay's folder, so nothing is deleted
    const unmarked = await open(dir, { retentionDays: 2 });
    unmarked.add([obs('2026-12-12T11:30:00.000Z')]);
    await unmarked.flush();
    await unmarked.close();
    expect(await readdir(dir)).toContain('2026-11-01.ndjson');

    await writeFile(path.join(out, '.lay-output'), '');
    const marked = await open(dir, { retentionDays: 2 });
    // opening (all a read-only command does) deletes nothing
    expect(await readdir(dir)).toContain('2026-11-01.ndjson');
    marked.add([obs('2026-12-12T11:31:00.000Z')]);
    await marked.flush();
    expect((await readdir(dir)).sort()).toEqual(['2026-11-02.ndjson', '2026-12-11.ndjson', '2026-12-12.ndjson', 'recent.ndjson']);
  });

  it('bounds the ring and rewrites recent.ndjson when it doubles', async () => {
    const dir = await tempDir();
    const store = await open(dir, { ringSize: 3 });
    for (let i = 0; i < 9; i++) {
      store.add([obs(`2026-12-12T11:30:0${i}.000Z`)]);
      await store.flush();
    }
    expect(store.recent(100).map((o) => o.ts.slice(17, 19))).toEqual(['08', '07', '06']);
    const lines = (await readFile(path.join(dir, 'recent.ndjson'), 'utf8')).trim().split('\n');
    expect(lines.length).toBeLessThanOrEqual(6);
    await store.close();
    const reopened = await open(dir, { ringSize: 3 });
    expect(reopened.recent(100).map((o) => o.ts.slice(17, 19))).toEqual(['08', '07', '06']);
  });
});
