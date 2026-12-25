import { readFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLiveHandler, startLiveListener } from '../src/live/http.js';
import { openLiveStore } from '../src/live/store.js';
import { LIVE_LIMITS, type LiveHandlerOptions, type LiveStore, type OtlpDecoder } from '../src/live/types.js';
import type { SystemModel } from '../src/system/types.js';

const system = JSON.parse(readFileSync(new URL('./fixtures/live/system.json', import.meta.url), 'utf8')) as SystemModel;
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
  json: any;
}
function call(port: number, method: string, path: string, options: { headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: options.headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        let json: unknown;
        try {
          json = JSON.parse(body);
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode!, headers: res.headers, body, json });
      });
    });
    req.on('error', reject);
    req.end(options.body);
  });
}
const postJson = (port: number, path: string, value: unknown, headers: Record<string, string> = {}) =>
  call(port, 'POST', path, { headers: { 'content-type': 'application/json', ...headers }, body: typeof value === 'string' ? value : JSON.stringify(value) });

async function start(extra: Partial<LiveHandlerOptions> = {}): Promise<{ port: number; store: LiveStore; logs: string[] }> {
  const store = await openLiveStore();
  const logs: string[] = [];
  const server = await startLiveListener({
    store,
    getSystem: () => system,
    listener: { host: '127.0.0.1', port: 0, ingestOnly: false },
    log: (line) => logs.push(line),
    ...extra,
  });
  cleanups.push(async () => {
    await server.close();
    await store.close();
  });
  return { port: server.port, store, logs };
}

const envelope = (events: unknown[] = [event()]) => ({ v: 1, events });
function event(extra: Record<string, unknown> = {}) {
  return {
    ts: new Date().toISOString(),
    source: { collector: 'node', service: 'web', runtime: 'server' },
    kind: 'http-out',
    method: 'POST',
    scheme: 'http',
    host: 'api',
    path: '/orders',
    status: 201,
    ...extra,
  };
}

describe('live HTTP API', () => {
  it('ingests, then serves the overlay, recent events, sources and the test report', async () => {
    const { port } = await start();
    const reporter = { collector: 'node', service: 'web', runtime: 'server', sees: ['http-out'], completeness: 'exact', intervalMs: 5000, startedAt: new Date(Date.now() - 60_000).toISOString() };
    const posted = await postJson(port, '/api/live/ingest', { ...envelope(), sentAt: new Date().toISOString(), reporter });
    expect(posted.json).toMatchObject({ ok: true, accepted: 1, duplicates: 0, rejected: 0 });

    const overlay = await call(port, 'GET', '/api/live/overlay?window=15m');
    expect(overlay.status).toBe(200);
    expect(overlay.json.links['http|compose:service:web|http:endpoint:api:POST /orders'].count).toBe(1);
    expect((await call(port, 'GET', '/api/live/recent?limit=5')).json).toMatchObject({ total: 1, events: [{ kind: 'http-out' }] });
    expect((await call(port, 'GET', '/api/live/sources')).json).toMatchObject({
      listener: { ingestOnly: false },
      tokenRequired: false,
      reporters: [{ service: 'web', collector: 'node', completeness: 'exact', nodeId: 'compose:service:web' }],
    });
    const report = await call(port, 'GET', '/api/live/test');
    expect(report.json).toMatchObject({ version: 1, ok: true });
    expect((await call(port, 'GET', '/api/live/overlay?window=2y')).status).toBe(400);
    expect((await call(port, 'GET', '/api/live/test?window=2y')).status).toBe(400);
    expect((await call(port, 'GET', '/api/live/recent?limit=x')).status).toBe(400);
    expect((await call(port, 'GET', '/api/live/nothing')).status).toBe(404);
  });

  it('says where on the map a call belongs, or why nowhere', async () => {
    const { port } = await start();
    const where = async (o: unknown) => (await call(port, 'GET', `/api/live/where?call=${encodeURIComponent(JSON.stringify(o))}`)).json;
    const source = { collector: 'node', service: 'web' };
    expect(await where({ kind: 'http-out', source, method: 'POST', host: 'api', port: 3000, path: '/orders' })).toEqual({ id: 'http|compose:service:web|http:endpoint:api:POST /orders' });
    expect(await where({ kind: 'function-run', source, attrs: { function: 'nobody-knows' } })).toEqual({ reason: 'unknown-function' });
    for (const bad of ['', '?call=', '?call=%7B', '?call=%5B%5D', '?call=%7B%22kind%22%3A1%7D']) expect((await call(port, 'GET', `/api/live/where${bad}`)).status, bad).toBe(400);
  });

  it('accepts gzip and never stores query strings or ids', async () => {
    const { port, store } = await start();
    const body = gzipSync(JSON.stringify(envelope([event({ method: 'GET', path: '/orders/12345?token=hunter2' })])));
    const reply = await call(port, 'POST', '/api/live/ingest', { headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }, body });
    expect(reply.json).toMatchObject({ accepted: 1 });
    expect(store.recent(1)[0]!.path).toBe('/orders/:id');
    expect(JSON.stringify(store.recent(5))).not.toContain('hunter2');
  });

  it('refuses bad requests without storing anything', async () => {
    const { port, store } = await start();
    expect((await postJson(port, '/api/live/ingest', '{not json')).status).toBe(400);
    expect((await postJson(port, '/api/live/ingest', { v: 99, events: [] })).status).toBe(400);
    expect((await call(port, 'POST', '/api/live/ingest', { headers: { 'content-type': 'text/plain' }, body: '{}' })).status).toBe(415);
    expect((await postJson(port, '/api/live/ingest', '{}', { 'content-encoding': 'br' })).status).toBe(415);
    expect((await postJson(port, '/api/live/ingest', '{}', { 'content-encoding': 'gzip' })).status).toBe(400);
    expect((await postJson(port, '/api/live/ingest', envelope(new Array(LIVE_LIMITS.maxEventsPerRequest + 1).fill(1)))).status).toBe(413);
    expect((await call(port, 'GET', '/api/live/ingest')).status).toBe(405);
    expect((await postJson(port, '/api/live/overlay', {})).status).toBe(405);
    expect(store.recent(10)).toEqual([]);
  });

  it('refuses oversized bodies, compressed or not', async () => {
    const { port } = await start();
    const huge = `{"v":1,"events":[],"pad":"${'x'.repeat(LIVE_LIMITS.maxBodyBytes)}"}`;
    expect((await postJson(port, '/api/live/ingest', huge)).status).toBe(413);
    const bomb = gzipSync(Buffer.alloc(LIVE_LIMITS.maxDecodedBytes + 1, 32));
    const reply = await call(port, 'POST', '/api/live/ingest', { headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }, body: bomb });
    expect(reply.status).toBe(413);
  });

  it('requires the token for posts when one is configured, not for loopback reads', async () => {
    const { port } = await start({ token: 'test-token-1' });
    expect((await postJson(port, '/api/live/ingest', envelope())).status).toBe(401);
    expect((await postJson(port, '/api/live/ingest', envelope(), { 'x-lay-token': 'wrong' })).status).toBe(401);
    expect((await postJson(port, '/api/live/ingest', envelope(), { 'x-lay-token': 'test-token-1' })).status).toBe(200);
    expect((await call(port, 'GET', '/api/live/recent')).status).toBe(200);
  });

  it('guards Host and Origin', async () => {
    const { port } = await start({ config: { origins: ['https://app.example.test'], allowedHosts: ['dev.box'] } });
    const get = (headers: Record<string, string>) => call(port, 'GET', '/api/live/recent', { headers });
    expect((await get({ host: 'evil.example.com' })).status).toBe(403);
    expect((await get({ host: `dev.box:${port}` })).status).toBe(200);
    expect((await get({ host: '10.0.2.2' })).status).toBe(200);
    expect((await get({ origin: 'https://evil.example.com' })).status).toBe(403);
    expect((await get({ origin: 'null' })).status).toBe(403);
    const local = await get({ origin: 'http://localhost:5173' });
    expect(local.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const preflight = await call(port, 'OPTIONS', '/api/live/ingest', { headers: { origin: 'https://app.example.test', 'access-control-request-method': 'POST' } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-headers']).toContain('x-lay-token');
    expect((await call(port, 'OPTIONS', '/api/live/ingest', { headers: { origin: 'https://evil.example.com' } })).status).toBe(403);
  });

  it('limits the rate of posts', async () => {
    const { port } = await start();
    // One frozen rate window, however slow the machine is.
    const clock = vi.spyOn(performance, 'now').mockReturnValue(5000);
    cleanups.push(() => clock.mockRestore());
    // In batches: hundreds of simultaneous connects overflow the accept queue on Windows.
    const statuses: Reply[] = [];
    while (statuses.length < LIVE_LIMITS.maxRequestsPerSecond + 40) {
      statuses.push(...(await Promise.all(Array.from({ length: 40 }, () => postJson(port, '/api/live/ingest', { v: 1, events: [] })))));
    }
    expect(statuses.filter((r) => r.status === 200)).toHaveLength(LIVE_LIMITS.maxRequestsPerSecond);
    expect(statuses.filter((r) => r.status === 429)).toHaveLength(statuses.length - LIVE_LIMITS.maxRequestsPerSecond);
  });

  it('serves ingest only on an ingest-only listener, and needs a token off loopback', async () => {
    const { port } = await start({ listener: { host: '127.0.0.1', port: 0, ingestOnly: true } });
    for (const path of ['/api/live/overlay', '/api/live/sources', '/api/live/stream', '/v1/traces', '/']) {
      expect((await call(port, 'GET', path)).status, path).toBe(404);
    }
    expect((await postJson(port, '/api/live/ingest', envelope())).status).toBe(200);
    const store = await openLiveStore();
    cleanups.push(() => store.close());
    await expect(startLiveListener({ store, getSystem: () => system, listener: { host: '0.0.0.0', port: 0, ingestOnly: false } })).rejects.toThrow(/token/);
  });

  it('answers 503 without a System model', async () => {
    const { port } = await start({ getSystem: () => undefined });
    expect((await call(port, 'GET', '/api/live/overlay')).status).toBe(503);
    expect((await postJson(port, '/api/live/ingest', envelope())).status).toBe(200);
  });

  it('takes OTLP traces through the decoder, and discards metrics and logs', async () => {
    const otlp: OtlpDecoder = {
      parseTraces: () => ({ observations: [event({ source: { collector: 'otlp', service: 'web' } }) as never], claims: [], rejected: 0 }),
      decodeProtobuf: (bytes) => {
        if (bytes[0] !== 10) throw new Error('bad');
        return {};
      },
    };
    const { port, store } = await start({ otlp });
    expect((await postJson(port, '/v1/traces', {})).body).toBe('{}');
    const protobuf = (body: Buffer) => call(port, 'POST', '/v1/traces', { headers: { 'content-type': 'application/x-protobuf' }, body });
    const ok = await protobuf(Buffer.from([10, 0]));
    expect([ok.status, ok.body, ok.headers['content-type']]).toEqual([200, '', 'application/x-protobuf']);
    expect((await protobuf(Buffer.from([1]))).status).toBe(400);
    expect((await postJson(port, '/v1/metrics', { resourceMetrics: [] })).status).toBe(200);
    expect((await postJson(port, '/v1/logs', { resourceLogs: [] })).status).toBe(200);
    expect(store.recent(10)).toHaveLength(2);
  });

  it('keeps a declared literal segment in OTLP paths', async () => {
    // before: the parser got no path rules, so "/users/password" (declared by the model) became "/users/:id"
    const { port, store } = await start();
    const nano = String(BigInt(Date.now()) * 1_000_000n);
    const attr = (key: string, value: string) => ({ key, value: { stringValue: value } });
    const span = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'POST', kind: 2, startTimeUnixNano: nano, endTimeUnixNano: nano, attributes: [attr('http.request.method', 'POST'), attr('url.path', '/users/password')] };
    const body = { resourceSpans: [{ resource: { attributes: [attr('service.name', 'api')] }, scopeSpans: [{ spans: [span] }] }] };
    expect((await postJson(port, '/v1/traces', body)).status).toBe(200);
    expect(store.recent(5).map((o) => o.path)).toEqual(['/users/password']);
  });

  it('streams what arrives over SSE', async () => {
    const { port } = await start();
    let text = '';
    const stream = request({ host: '127.0.0.1', port, path: '/api/live/stream', agent: false });
    cleanups.push(() => void stream.destroy());
    const seen = new Promise<void>((resolve, reject) => {
      stream.on('response', (res) => {
        expect(res.headers['content-type']).toBe('text/event-stream');
        res.on('data', (chunk) => {
          text += String(chunk);
          if (text.includes('event: recent')) resolve();
        });
        res.on('error', () => undefined);
        void postJson(port, '/api/live/ingest', envelope()).catch(reject);
      });
      stream.on('error', () => undefined);
    });
    stream.end();
    await seen;
    expect(text).toContain('event: live');
    expect(text).toContain('"accepted":1');
    expect(text).toContain('"services":["web"]');
  });

  it('leaves other routes to the server it is mounted in', async () => {
    const store = await openLiveStore();
    const handler = createLiveHandler({ store, getSystem: () => system, listener: { host: '127.0.0.1', port: 0, ingestOnly: false } });
    const server: Server = createServer((req, res) => {
      void handler.handle(req, res).then((handled) => {
        if (!handled) res.end('workbench');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      await handler.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await store.close();
    });
    const { port } = server.address() as { port: number };
    expect((await call(port, 'GET', '/api/graph')).body).toBe('workbench');
    expect((await call(port, 'POST', '/anything')).body).toBe('workbench');
    expect((await call(port, 'GET', '/api/live/recent')).status).toBe(200);
  });
});
