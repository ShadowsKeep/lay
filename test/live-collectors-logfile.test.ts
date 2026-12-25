/** Access-log source: the three formats, idempotent import, rotation, following, privacy. */
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { importLogFile, logfileSource, parseLogLine } from '../src/live/sources/logfile.js';
import { openLiveStore } from '../src/live/store.js';
import type { CoverageClaim, LiveSource, LiveStore, LogFormat, WireObservation } from '../src/live/types.js';

const fixture = (name: string): string => fileURLToPath(new URL(`./fixtures/live-logs/${name}`, import.meta.url));
const NOW = '2026-12-12T12:00:00.000Z';
const now = (): Date => new Date(NOW);
const WINDOW = { from: '2026-12-12T00:00:00.000Z', to: NOW, spec: '24h' } as never;
/** Everything in the fixtures that must not survive parsing. */
const PRIVATE = /SECRET|jane@|8f14e45f|12345|203\.0\.113\.9|10\.0\.0\.5|ref\.example|\?|Mozilla|Stripe\/|curl\//;

const linesOf = (name: string): string[] => readFileSync(fixture(name), 'utf8').split(/\r?\n/).filter(Boolean);
const parse = (name: string, format: LogFormat, service?: string): WireObservation[] =>
  linesOf(name)
    .map((line) => parseLogLine(line, format, { now: NOW, ...(service ? { service } : {}) }))
    .filter((o): o is WireObservation => o !== null);

let dir: string;
let stores: LiveStore[];
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'lay-logfile-'));
  stores = [];
});
afterEach(async () => {
  for (const store of stores) await store.close();
  rmSync(dir, { recursive: true, force: true });
});

async function open(): Promise<LiveStore> {
  const store = await openLiveStore({ dir: path.join(dir, 'live'), now });
  stores.push(store);
  return store;
}
const total = (store: LiveStore): number => store.snapshot(WINDOW).buckets.reduce((n, b) => n + b.count, 0);
const storedText = (root: string): string =>
  readdirSync(root)
    .map((name) => path.join(root, name))
    .map((p) => (statSync(p).isDirectory() ? storedText(p) : readFileSync(p, 'utf8')))
    .join('\n');
const nginxLine = (time: string, p: string): string => `203.0.113.9 - - [12/Dec/2026:${time} +0000] "GET ${p} HTTP/1.1" 200 1 "-" "-"`;

describe('parseLogLine', () => {
  it('reads Traefik JSON', () => {
    const [first, second, third, ...rest] = parse('traefik.log', 'traefik');
    expect(rest).toEqual([]);
    expect(first).toEqual({
      ts: '2026-12-12T10:00:00.123Z',
      source: { collector: 'log', service: 'crm-server', runtime: 'server' },
      kind: 'http-in',
      method: 'GET',
      scheme: 'https',
      host: 'crm.example.com',
      path: '/rest/people/:id',
      status: 200,
      durationMs: 15.23,
      ok: true,
      attrs: { caller: 'stripe' },
      count: 1,
    });
    // StartUTC missing: the start is the log time minus the duration. The dashboard's line is skipped.
    expect(second).toMatchObject({ ts: '2026-12-12T10:04:59.998Z', method: 'POST', host: 'crm.example.com', path: '/webhooks/stripe', status: 502, ok: false, durationMs: 2 });
    // No router matched: the request is kept under "traefik".
    expect(third).toMatchObject({ source: { service: 'traefik' }, status: 404, ok: true, host: '203.0.113.200' });
  });

  it('reads nginx/Apache combined lines', () => {
    const parsed = parse('nginx.log', 'nginx', 'wordpress');
    expect(parsed.map((o) => [o.ts, o.method, o.path, o.status, o.ok, o.attrs?.caller])).toEqual([
      ['2026-12-12T10:05:33.000Z', 'GET', '/wp-json/wp/v2/users/:id', 200, true, 'browser'],
      ['2026-12-12T10:10:00.000Z', 'POST', '/wp-cron.php', 500, false, 'cli'],
      ['2026-12-12T10:11:00.000Z', 'GET', '/cart', 304, true, undefined],
    ]);
    expect(parsed[2]).toMatchObject({ host: 'shop.example.com', scheme: 'http' });
    expect(parsed.every((o) => o.source.service === 'wordpress')).toBe(true);
  });

  it('cannot attribute a combined line without a service', () => {
    expect(parse('nginx.log', 'nginx')).toEqual([]);
  });

  it('reads Caddy JSON access logs only', () => {
    const parsed = parse('caddy.log', 'caddy');
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      ts: '2026-12-12T10:00:00.488Z',
      source: { service: 'shop' },
      method: 'GET',
      scheme: 'https',
      host: 'shop.example.com',
      path: '/orders/:id',
      status: 200,
      durationMs: 12,
      attrs: { caller: 'github' },
    });
    expect(parsed[1]).toMatchObject({ ts: '2026-12-12T10:19:59.500Z', source: { service: 'caddy' }, scheme: 'http', host: 'blog.example.com', method: 'PUT', status: 503, ok: false });
  });

  it('lets --service name the process', () => {
    expect(new Set(parse('traefik.log', 'traefik', 'edge').map((o) => o.source.service))).toEqual(new Set(['edge']));
  });

  it('returns nothing for junk and keeps nothing private', () => {
    for (const format of ['traefik', 'nginx', 'caddy'] as const) {
      for (const junk of ['', '   ', 'hello', '{', '[1]', '{"a":1}', 'null']) expect(parseLogLine(junk, format, { now: NOW, service: 's' })).toBeNull();
    }
    const all = [...parse('traefik.log', 'traefik'), ...parse('nginx.log', 'nginx', 'wp'), ...parse('caddy.log', 'caddy')];
    expect(JSON.stringify(all)).not.toMatch(PRIVATE);
  });
});

describe('importLogFile', () => {
  it('imports a Traefik log once, with exact external-only claims, storing nothing private', async () => {
    const store = await open();
    const result = await importLogFile(fixture('traefik.log'), 'traefik', store, { now });
    expect(result).toEqual({ lines: 6, accepted: 3, skipped: 3, read: 3, from: '2026-12-12T10:00:00.123Z', to: '2026-12-12T10:07:00.000Z' });
    const claims = store.snapshot(WINDOW).claims;
    // "traefik" (no router) names no process, so it vouches for none.
    expect(claims).toEqual([
      { collector: 'log', service: 'crm-server', runtime: 'server', sees: ['http-in'], completeness: 'exact', externalOnly: true, from: '2026-12-12T10:00:00.123Z', to: '2026-12-12T10:07:00.000Z' },
    ]);
    expect(total(store)).toBe(3);

    expect(await importLogFile(fixture('traefik.log'), 'traefik', store, { now })).toEqual({ lines: 0, accepted: 0, skipped: 0, read: 0, known: true });
    expect(total(store)).toBe(3);
    await store.flush();
    expect(storedText(path.join(dir, 'live'))).not.toMatch(/SECRET|jane@|8f14e45f|203\.0\.113\.9|10\.0\.0\.5/);
  });

  it('remembers the offset across processes', async () => {
    const first = await open();
    await importLogFile(fixture('caddy.log'), 'caddy', first, { now });
    await first.close();
    stores = [];
    const second = await open();
    expect((await importLogFile(fixture('caddy.log'), 'caddy', second, { now })).lines).toBe(0);
    expect(total(second)).toBe(2);
  });

  it('reads only what was appended, waits for a half-written line, and starts over after rotation', async () => {
    const store = await open();
    const file = path.join(dir, 'access.log');
    const run = (): ReturnType<typeof importLogFile> => importLogFile(file, 'nginx', store, { now, service: 'wp' });
    writeFileSync(file, `${nginxLine('10:00:00', '/a')}\n`);
    expect((await run()).accepted).toBe(1);

    const next = nginxLine('10:30:00', '/b');
    appendFileSync(file, next.slice(0, 40));
    expect(await run()).toMatchObject({ lines: 0, accepted: 0 });
    appendFileSync(file, `${next.slice(40)}\n`);
    expect((await run()).accepted).toBe(1);
    // The second claim joins the first: nothing in between is unaccounted for.
    expect(store.snapshot(WINDOW).claims).toMatchObject([{ service: 'wp', from: '2026-12-12T10:00:00.000Z', to: '2026-12-12T10:30:00.000Z' }]);

    renameSync(file, `${file}.1`);
    writeFileSync(file, `${nginxLine('11:00:00', '/c')}\n`);
    expect((await run()).accepted).toBe(1);
    expect(total(store)).toBe(3);
  });

  it('takes a last line without a newline, once', async () => {
    const store = await open();
    const file = path.join(dir, 'access.log');
    writeFileSync(file, nginxLine('10:00:00', '/a'));
    expect((await importLogFile(file, 'nginx', store, { now, service: 'wp' })).accepted).toBe(1);
    appendFileSync(file, `\n${nginxLine('10:00:01', '/b')}\n`);
    expect((await importLogFile(file, 'nginx', store, { now, service: 'wp' })).accepted).toBe(1);
    expect(total(store)).toBe(2);
  });

  it('handles a file larger than one read chunk', async () => {
    const store = await open();
    const file = path.join(dir, 'big.log');
    writeFileSync(file, Array.from({ length: 15_000 }, (_, i) => nginxLine('10:00:00', `/page/${i % 7}`)).join('\n') + '\n');
    expect(statSync(file).size).toBeGreaterThan(1_048_576);
    expect(await importLogFile(file, 'nginx', store, { now, service: 'wp' })).toMatchObject({ lines: 15_000, accepted: 15_000, skipped: 0 });
    expect(total(store)).toBe(15_000);
  });

  it('asks for a service for combined logs, or takes it from live.services', async () => {
    const store = await open();
    await expect(importLogFile(fixture('nginx.log'), 'nginx', store, { now })).rejects.toThrow(/--service/);
    const config = { services: { 'nginx.log': { node: 'service:wp' } } };
    expect((await importLogFile(fixture('nginx.log'), 'nginx', store, { now, config })).accepted).toBe(3);
    await expect(importLogFile(fixture('nginx.log'), 'xml' as LogFormat, store, { now, service: 'x' })).rejects.toThrow(/unknown log format/);
    await expect(importLogFile(path.join(dir, 'missing.log'), 'caddy', store, { now })).rejects.toThrow(/ENOENT/);
  });

  it('follows a file until aborted', async () => {
    const store = await open();
    const file = path.join(dir, 'access.log');
    writeFileSync(file, `${nginxLine('10:00:00', '/a')}\n`);
    const stop = new AbortController();
    const following = importLogFile(file, 'nginx', store, { now, service: 'wp', follow: true, signal: stop.signal });
    await expect.poll(() => total(store), { timeout: 10_000 }).toBe(1);
    appendFileSync(file, `${nginxLine('10:00:01', '/b')}\n${nginxLine('10:00:02', '/c')}\n`);
    await expect.poll(() => total(store), { timeout: 10_000 }).toBe(3);
    stop.abort();
    expect(await following).toMatchObject({ lines: 3, accepted: 3, skipped: 0 });
  });
});

describe('logfileSource', () => {
  const context = (options: Record<string, unknown>, state: Map<string, string>, log: string[] = []): Parameters<NonNullable<LiveSource['start']>>[0] =>
    ({
      root: dir,
      config: {},
      options,
      env: () => undefined,
      log: (m: string) => log.push(m),
      now,
      getState: (k: string) => state.get(k),
      setState: (k: string, v: string) => void state.set(k, v),
    }) as never;

  it('feeds a sink while following, and resumes where it stopped', async () => {
    const seen: WireObservation[] = [];
    const claims: CoverageClaim[] = [];
    const sink = { observe: (o: WireObservation[]) => void seen.push(...o), claim: (c: CoverageClaim) => void claims.push(c) };
    const state = new Map<string, string>();
    const log: string[] = [];
    const options = { file: 'logs.txt', format: 'nginx', service: 'wp', pollMs: 50 };

    // The file does not exist yet.
    let stop = await logfileSource.start!(context(options, state, log), sink);
    expect(log.join()).toContain('waiting for logs.txt');
    writeFileSync(path.join(dir, 'logs.txt'), `${nginxLine('10:00:00', '/a')}\n`);
    await expect.poll(() => seen.length, { timeout: 10_000 }).toBe(1);
    await stop();
    expect(claims[0]).toMatchObject({ collector: 'log', service: 'wp', externalOnly: true });

    appendFileSync(path.join(dir, 'logs.txt'), `${nginxLine('10:00:05', '/b')}\n`);
    stop = await logfileSource.start!(context(options, state), sink);
    await expect.poll(() => seen.length, { timeout: 10_000 }).toBe(2);
    await stop();
    expect(seen.map((o) => o.path)).toEqual(['/a', '/b']);
  });

  it('says what it needs', async () => {
    const sink = { observe: () => {}, claim: () => {} };
    await expect(logfileSource.start!(context({}, new Map()), sink)).rejects.toThrow(/options\.file/);
  });
});
