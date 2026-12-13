/**
 * End to end: the Node preload (packages/lay-map/runtime/register.cjs) in a real child process, talking
 * to a test ingest server on 127.0.0.1.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseEnvelope, sanitizeObservation } from '../src/live/normalize.js';
import { ingestEnvelope } from '../src/live/sources/ingest.js';
import { openLiveStore } from '../src/live/store.js';
import type { IngestEnvelope, Observation, WireObservation } from '../src/live/types.js';

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));
const forward = (file: string): string => file.replaceAll('\\', '/');
const CJS = here('../packages/lay-map/runtime/register.cjs');
const MJS = here('../packages/lay-map/runtime/register.mjs');
const APP = here('./fixtures/live-logs/e2e-app/fixture-app.mjs');

interface Received {
  url: string;
  headers: http.IncomingHttpHeaders;
  raw: string;
}

interface Collector {
  url: string;
  requests: Received[];
  envelopes(): IngestEnvelope[];
  events(): WireObservation[];
  close(): Promise<void>;
}

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: http.Server): Promise<void> {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

async function collector(reply: (res: http.ServerResponse) => void = (res) => res.end('{"ok":true}')): Promise<Collector> {
  const requests: Received[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      requests.push({ url: req.url ?? '', headers: req.headers, raw });
      reply(res);
    });
  });
  const port = await listen(server);
  const envelopes = (): IngestEnvelope[] => requests.map((r) => JSON.parse(r.raw) as IngestEnvelope);
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    envelopes,
    events: () => envelopes().flatMap((e) => e.events),
    close: () => close(server),
  };
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  ports: { apiPort: number; downstreamPort: number; deadPort: number };
}

function run(args: string[], env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const clean: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(clean)) if (key.startsWith('LAY_') || key === 'NODE_OPTIONS') delete clean[key];
    const child = spawn(process.execPath, [...args, APP], { env: { ...clean, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const kill = setTimeout(() => child.kill(), 30_000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(kill);
      const line = stdout.trim().split('\n').pop() ?? '';
      resolve({ code, stdout, stderr, ms: Date.now() - started, ports: line.startsWith('{') ? JSON.parse(line) : ({} as Run['ports']) });
    });
  });
}

const find = (events: WireObservation[], kind: string, p: string): WireObservation[] => events.filter((e) => e.kind === kind && e.path === p);
const one = (events: WireObservation[], kind: string, p: string): WireObservation => {
  const hits = find(events, kind, p);
  expect(hits, `${kind} ${p}`).toHaveLength(1);
  return hits[0]!;
};

/** Everything the fixture app sends that must never reach the collector. */
const SECRETS = /SECRET|jane@example|a@b\.com|john-smith|Bearer|8f14e45f|12345\b|curl\/|Stripe\/1/i;

describe('node preload: capture', () => {
  let ingest: Collector;
  let result: Run;
  let events: WireObservation[];

  beforeAll(async () => {
    ingest = await collector();
    result = await run(['--require', forward(CJS)], { LAY_URL: ingest.url, LAY_TOKEN: 'test-token' });
    events = ingest.events();
  });
  afterAll(() => ingest.close());

  it('leaves the app to run and exit as usual', () => {
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(result.ports.apiPort).toBeGreaterThan(0);
  });

  it('posts envelopes the collector accepts, with the reporter on every one', () => {
    expect(ingest.requests.length).toBeGreaterThan(0);
    for (const request of ingest.requests) {
      expect(request.url).toBe('/api/live/ingest');
      expect(request.headers['content-type']).toBe('application/json');
      expect(request.headers['x-lay-token']).toBe('test-token');
      const parsed = parseEnvelope(JSON.parse(request.raw));
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.envelope.batchId).toBeTruthy();
      expect(parsed.envelope.sentAt).toBeTruthy();
      expect(parsed.envelope.reporter).toMatchObject({ collector: 'node', service: 'e2e-shop-api', completeness: 'exact', intervalMs: 60000 });
      expect(parsed.envelope.reporter!.startedAt).toBeTruthy();
    }
    // Only a process that served a request vouches for inbound traffic (the worker did not).
    const sees = ingest.envelopes().map((e) => e.reporter!.sees.join(','));
    expect(sees).toContain('http-out');
    expect(sees).toContain('http-out,http-in');
  });

  it('records outbound calls with normalized paths, hosts and statuses', () => {
    const { downstreamPort, deadPort, apiPort } = result.ports;
    const people = one(events, 'http-out', '/rest/people/:id');
    expect(people).toMatchObject({ method: 'GET', scheme: 'http', host: '127.0.0.1', port: downstreamPort, status: 200, ok: true, count: 1 });
    expect(people.source).toMatchObject({ collector: 'node', service: 'e2e-shop-api', runtime: 'server' });
    expect(people.durationMs).toBeGreaterThanOrEqual(0);
    expect(one(events, 'http-out', '/users/:id')).toMatchObject({ method: 'GET', port: downstreamPort, status: 200 });
    expect(one(events, 'http-out', '/orders/:id')).toMatchObject({ method: 'POST', port: apiPort, status: 200 });
    expect(one(events, 'http-out', '/missing/:id')).toMatchObject({ status: 404, ok: false });
    expect(one(events, 'http-out', '/boom')).toMatchObject({ status: 500, ok: false });
    expect(one(events, 'http-out', '/refused')).toMatchObject({ port: deadPort, ok: false, error: 'ECONNREFUSED' });
    expect(one(events, 'http-out', '/refused-http')).toMatchObject({ port: deadPort, ok: false, error: 'ECONNREFUSED' });
    expect(one(events, 'http-out', '/refused').status).toBeUndefined();
    expect(one(events, 'http-out', '/slow')).toMatchObject({ ok: false, error: 'TimeoutError' });
    // The eval worker is covered by --require, under the same service name.
    expect(one(events, 'http-out', '/from-worker').source.service).toBe('e2e-shop-api');
  });

  it('records inbound requests with route templates and the sender', () => {
    const { apiPort } = result.ports;
    const order = one(events, 'http-in', '/orders/:id');
    expect(order).toMatchObject({ method: 'POST', host: '127.0.0.1', port: apiPort, status: 200, ok: true, route: '/orders/:orderId' });
    expect(order.attrs).toEqual({ caller: 'stripe' });
    expect(one(events, 'http-in', '/missing/:id')).toMatchObject({ status: 404, ok: true });
    expect(one(events, 'http-in', '/boom')).toMatchObject({ status: 500, ok: false });
    expect(one(events, 'http-in', '/slow')).toMatchObject({ ok: false, error: 'client-aborted' });
  });

  it('links calls made while serving a request to that request', () => {
    const order = one(events, 'http-in', '/orders/:id');
    expect(order.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(order.spanId).toMatch(/^[0-9a-f]{16}$/);
    for (const p of ['/rest/people/:id', '/users/:id']) {
      expect(one(events, 'http-out', p)).toMatchObject({ traceId: order.traceId, parentSpanId: order.spanId });
    }
    expect(one(events, 'http-out', '/boom').parentSpanId).toBeUndefined();
  });

  it('never records itself', () => {
    expect(events.filter((e) => e.path?.startsWith('/api/live'))).toEqual([]);
    const collectorPort = Number(new URL(ingest.url).port);
    expect(events.filter((e) => e.port === collectorPort)).toEqual([]);
  });

  it('sends no query strings, headers, bodies or identifiers', () => {
    for (const request of ingest.requests) {
      expect(request.raw).not.toMatch(SECRETS);
      expect(request.raw).not.toContain('?');
    }
  });

  it('is taken in whole by the real ingest, with a claim for what the process could see', async () => {
    const store = await openLiveStore({});
    try {
      const now = new Date().toISOString();
      for (const envelope of ingest.envelopes()) {
        const answer = ingestEnvelope(store, envelope, { now, live: true });
        expect(answer).toMatchObject({ ok: true, rejected: 0, duplicates: 0 });
      }
      const { claims } = store.snapshot({ from: new Date(Date.now() - 600_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString(), spec: '15m' } as never);
      expect(claims.some((c) => c.collector === 'node' && c.completeness === 'exact' && c.sees.includes('http-in') && c.sees.includes('http-out'))).toBe(true);
    } finally {
      await store.close();
    }
  });

  it('produces observations the server normalizer leaves unchanged', () => {
    const now = new Date().toISOString();
    for (const event of events) {
      const sanitized = sanitizeObservation(event, { now });
      expect(sanitized.ok).toBe(true);
      if (!sanitized.ok) continue;
      const value: Observation = sanitized.value;
      expect([value.path, value.route, value.host, value.error]).toEqual([event.path, event.route, event.host, event.error]);
    }
  });
});

describe('node preload: ways of loading and switching it', () => {
  let ingest: Collector;
  beforeAll(async () => {
    ingest = await collector();
  });
  afterAll(() => ingest.close());

  const reset = (): void => {
    ingest.requests.length = 0;
  };

  it('works from NODE_OPTIONS with a quoted path, and as --import of the ES module shim', async () => {
    reset();
    const viaOptions = await run([], { LAY_URL: ingest.url, NODE_OPTIONS: `--require "${forward(CJS)}"`, LAY_SERVICE: 'from-options' });
    expect(viaOptions.code).toBe(0);
    expect(ingest.events().some((e) => e.path === '/rest/people/:id')).toBe(true);
    expect(new Set(ingest.envelopes().map((e) => e.reporter!.service))).toEqual(new Set(['from-options']));

    reset();
    const viaImport = await run(['--import', pathToFileURL(MJS).href], { LAY_URL: ingest.url });
    expect(viaImport.code).toBe(0);
    expect(ingest.events().some((e) => e.kind === 'http-in' && e.route === '/orders/:orderId')).toBe(true);
  });

  it('records each call once when it is loaded twice', async () => {
    reset();
    const twice = await run(['--require', forward(CJS), '--import', pathToFileURL(MJS).href], { LAY_URL: ingest.url });
    expect(twice.code).toBe(0);
    expect(ingest.events().filter((e) => e.kind === 'http-out' && e.path === '/rest/people/:id')).toHaveLength(1);
  });

  it('does nothing with LAY_DISABLE=1', async () => {
    reset();
    const off = await run(['--require', forward(CJS)], { LAY_URL: ingest.url, LAY_DISABLE: '1' });
    expect(off.code).toBe(0);
    expect(ingest.requests).toEqual([]);
  });

  it('says lower-bound and records nothing at LAY_SAMPLE=0', async () => {
    reset();
    await run(['--require', forward(CJS)], { LAY_URL: ingest.url, LAY_SAMPLE: '0' });
    expect(ingest.events()).toEqual([]);
    for (const envelope of ingest.envelopes()) expect(envelope.reporter!.completeness).toBe('lower-bound');
  });

  it('appends envelopes to LAY_FILE instead of sending them', async () => {
    reset();
    const dir = mkdtempSync(path.join(os.tmpdir(), 'lay-preload-'));
    try {
      const file = path.join(dir, 'nested', 'traffic.ndjson');
      const written = await run(['--require', forward(CJS)], { LAY_URL: ingest.url, LAY_FILE: file });
      expect(written.code).toBe(0);
      expect(ingest.requests).toEqual([]);
      const text = readFileSync(file, 'utf8');
      expect(text).not.toMatch(SECRETS);
      const envelopes = text.trim().split('\n').map((line) => parseEnvelope(JSON.parse(line)));
      expect(envelopes.every((e) => e.ok && e.envelope.reporter?.startedAt)).toBe(true);
      const all = envelopes.flatMap((e) => (e.ok ? e.envelope.events : []));
      expect(all.filter((e) => e.path === '/rest/people/:id' && e.kind === 'http-out')).toHaveLength(1);
      expect(all.some((e) => e.path === '/orders/:id' && e.kind === 'http-in')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('node preload: an app that calls process.exit()', () => {
  it('still has its calls in LAY_FILE', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'lay-preload-exit-'));
    try {
      const file = path.join(dir, 'traffic.ndjson');
      const script = "fetch('http://127.0.0.1:59321/users/42?t=SECRET').catch(() => {}).then(() => process.exit(3))";
      const result = spawnSync(process.execPath, ['--require', forward(CJS), '-e', script], { env: { ...process.env, LAY_FILE: file }, encoding: 'utf8', timeout: 30_000 });
      expect(result.status).toBe(3);
      const text = readFileSync(file, 'utf8');
      expect(text).toContain('"path":"/users/:id"');
      expect(text).not.toContain('SECRET');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('node preload: a collector that is not there', () => {
  it('neither crashes nor holds up the app', async () => {
    const hanging = await collector(() => {
      /* accept the request, never answer */
    });
    const closed = http.createServer();
    const deadPort = await listen(closed);
    await close(closed);
    try {
      const baseline = await run([]);
      const refused = await run(['--require', forward(CJS)], { LAY_URL: `http://127.0.0.1:${deadPort}` });
      const hung = await run(['--require', forward(CJS)], { LAY_URL: hanging.url });
      const bad = await run(['--require', forward(CJS)], { LAY_URL: 'not a url' });
      for (const result of [refused, hung, bad]) {
        expect(result.code).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.ports.apiPort).toBeGreaterThan(0);
        // The exit flush waits 250 ms at most; the margin is for process start-up noise.
        expect(result.ms).toBeLessThan(baseline.ms + 2500);
      }
      expect(hanging.requests.length).toBeGreaterThan(0);
    } finally {
      await hanging.close();
    }
  });
});
