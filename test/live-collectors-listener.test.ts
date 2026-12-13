/** The collectors against lay's real listener: preload envelopes, OTLP protobuf and JSON, the Vite path. */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startLiveListener } from '../src/live/http.js';
import { openLiveStore } from '../src/live/store.js';
import type { LiveStore } from '../src/live/types.js';

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));
const CJS = here('../packages/lay-map/runtime/register.cjs').replaceAll('\\', '/');
const APP = here('./fixtures/live-logs/e2e-app/fixture-app.mjs');

let store: LiveStore;
let listener: { url: string; port: number; close(): Promise<void> };

beforeAll(async () => {
  store = await openLiveStore({});
  listener = await startLiveListener({
    store,
    getSystem: () => undefined,
    listener: { host: '127.0.0.1', port: 0, ingestOnly: false },
    token: 'sekrit',
  });
});
afterAll(async () => {
  await listener?.close();
  await store?.close();
});

const window = (): never => ({ from: '2026-01-01T00:00:00.000Z', to: new Date(Date.now() + 60_000).toISOString(), spec: '24h' }) as never;
const claims = (collector: string): string[] =>
  store
    .snapshot(window())
    .claims.filter((c) => c.collector === collector)
    .map((c) => `${c.service} ${c.completeness} ${[...c.sees].sort().join(',')}`);

describe('collectors against the live listener', () => {
  it('takes what the Node preload sends, with its token', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, LAY_URL: listener.url, LAY_TOKEN: 'sekrit' };
    delete env.NODE_OPTIONS;
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--require', CJS, APP], { env, stdio: 'ignore' });
      child.on('error', reject);
      child.on('close', resolve);
    });
    expect(code).toBe(0);
    const paths = store.recent(100).map((o) => `${o.kind} ${o.path}`);
    expect(paths).toContain('http-in /orders/:id');
    expect(paths).toContain('http-out /rest/people/:id');
    expect(claims('node')).toContain('e2e-shop-api exact http-in,http-out');
  });

  it('takes OTLP as JSON', async () => {
    // Retention is measured from now, so the fixture's spans are moved to the present.
    const started = BigInt(Date.now() - 60_000) * 1_000_000n;
    const body = JSON.parse(readFileSync(here('./fixtures/live-logs/otlp-stable.json'), 'utf8'), (key, value) =>
      key === 'startTimeUnixNano' || key === 'endTimeUnixNano' ? String(started + (BigInt(value) % 1_000_000_000n)) : value,
    );
    const response = await fetch(`${listener.url}/v1/traces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lay-token': 'sekrit' },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    expect(store.recent(100).filter((o) => o.source.collector === 'otlp')).toHaveLength(3);
    expect(claims('otlp')).toEqual(['crm lower-bound http-in', 'storefront lower-bound http-out']);
  });

  it('takes OTLP as protobuf', async () => {
    // One resource ("pb") with one CLIENT span, written out by hand.
    const len = (field: number, body: Buffer): Buffer => Buffer.concat([Buffer.from([(field << 3) | 2, body.length]), body]);
    const str = (field: number, value: string): Buffer => len(field, Buffer.from(value));
    const attribute = (key: string, value: string): Buffer => Buffer.concat([str(1, key), len(2, str(1, value))]);
    const time = Buffer.alloc(9);
    time[0] = (7 << 3) | 1;
    time.writeBigUInt64LE(BigInt(Date.now() - 1000) * 1_000_000n, 1);
    const span = Buffer.concat([
      Buffer.from([6 << 3, 3]),
      time,
      len(9, attribute('http.request.method', 'GET')),
      len(9, attribute('url.full', 'http://pb.internal/x/42')),
    ]);
    const request = len(1, Buffer.concat([len(1, len(1, attribute('service.name', 'pb'))), len(2, len(2, span))]));
    const response = await fetch(`${listener.url}/v1/traces`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-protobuf', 'x-lay-token': 'sekrit' },
      body: new Uint8Array(request),
    });
    expect(response.status).toBe(200);
    expect(store.recent(100).find((o) => o.source.service === 'pb')).toMatchObject({ kind: 'http-out', host: 'pb.internal', path: '/x/:id' });
  });

  it('takes gzipped OTLP, as SDKs and the OpenTelemetry Collector send it', async () => {
    const before = store.recent(500).length;
    const send = (type: string, body: Buffer): Promise<Response> =>
      fetch(`${listener.url}/v1/traces`, {
        method: 'POST',
        headers: { 'content-type': type, 'content-encoding': 'gzip', 'x-lay-token': 'sekrit' },
        body: new Uint8Array(gzipSync(body)),
      });
    const nanos = String(BigInt(Date.now() - 500) * 1_000_000n);
    const span = {
      kind: 3,
      startTimeUnixNano: nanos,
      attributes: [
        { key: 'http.request.method', value: { stringValue: 'PUT' } },
        { key: 'url.full', value: { stringValue: 'http://zipped.internal/json' } },
      ],
    };
    const json = { resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] };
    expect((await send('application/json', Buffer.from(JSON.stringify(json)))).status).toBe(200);
    expect(store.recent(500).some((o) => o.host === 'zipped.internal' && o.path === '/json')).toBe(true);

    // An empty protobuf request is valid: it only has to get through decompression and decoding.
    expect((await send('application/x-protobuf', Buffer.alloc(0))).status).toBe(200);
    // One ResourceSpans with nothing in it.
    expect((await send('application/x-protobuf', Buffer.from([0x0a, 0x00]))).status).toBe(200);
    expect(store.recent(500).length).toBe(before + 1);
  });

  it('allows a browser on a loopback origin to post', async () => {
    const preflight = await fetch(`${listener.url}/api/live/ingest`, {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type, x-lay-token' },
    });
    expect(preflight.status).toBeLessThan(300);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('x-lay-token');
  });
});
