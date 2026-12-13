/**
 * Adversarial security tests for the live layer: who may post and read, what hostile input does, and
 * whether the capture side can hurt or leak from the app it runs in. Secrets carry the marker "cnry".
 * "before:" notes record what the audit found. Only 127.0.0.1 is used.
 */
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createServer as createVite } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runLive } from '../src/live/cli.js';
import { createLiveHandler, startLiveListener } from '../src/live/http.js';
import { proxySource } from '../src/live/sources/proxy.js';
import { openLiveStore } from '../src/live/store.js';
import { LIVE_LIMITS, type LiveHandlerOptions, type LiveStore, type WireObservation } from '../src/live/types.js';
import type { SystemModel } from '../src/system/types.js';
// @ts-ignore -- plain JavaScript with its own .d.ts
import { layVite } from '../packages/lay-map/runtime/vite.mjs';

const system = JSON.parse(readFileSync(new URL('./fixtures/live/system.json', import.meta.url), 'utf8')) as SystemModel;
const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(server: http.Server | net.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(async () => {
    if ('closeAllConnections' in server) server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return (server.address() as AddressInfo).port;
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'lay-security-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}
function call(port: number, method: string, url: string, options: { headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: options.headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(options.body);
  });
}
const JSON_TYPE = { 'content-type': 'application/json' };
const event = (extra: Record<string, unknown> = {}) => ({
  ts: new Date().toISOString(),
  source: { collector: 'node', service: 'web' },
  kind: 'http-out',
  method: 'GET',
  host: 'api',
  path: '/orders',
  status: 200,
  ...extra,
});
const body = (events: unknown[] = [event()]) => JSON.stringify({ v: 1, events });

async function start(extra: Partial<LiveHandlerOptions> = {}) {
  const store: LiveStore = await openLiveStore();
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

const POSTS = ['/api/live/ingest', '/v1/traces', '/v1/metrics', '/v1/logs'];

describe('who may post and read', () => {
  it('wants the token on every POST route once one is set', async () => {
    const { port, store } = await start({ token: 'right-token' });
    for (const url of POSTS) {
      const content = url === '/v1/traces' ? '{"resourceSpans":[]}' : body();
      for (const headers of [{}, { 'x-lay-token': '' }, { 'x-lay-token': 'wrong' }, { 'x-lay-token': 'right-token-and-more' }, { authorization: 'Bearer right-token' }]) {
        expect((await call(port, 'POST', url, { headers: { ...JSON_TYPE, ...headers }, body: content })).status).toBe(401);
      }
      expect((await call(port, 'POST', `${url}?token=right-token`, { headers: JSON_TYPE, body: content })).status).toBe(401);
    }
    expect(store.recent(5)).toHaveLength(0);
    expect((await call(port, 'POST', '/api/live/ingest', { headers: { ...JSON_TYPE, 'x-lay-token': 'right-token' }, body: body() })).status).toBe(200);
    expect(store.recent(5)).toHaveLength(1);
  });

  it('will not listen beyond loopback without a token', async () => {
    const store = await openLiveStore();
    cleanups.push(() => store.close());
    for (const host of ['0.0.0.0', '::', '192.168.1.20', 'example.com', '']) {
      await expect(startLiveListener({ store, getSystem: () => system, listener: { host, port: 0, ingestOnly: false } })).rejects.toThrow(/token/i);
    }
  });

  it('accepts data only on a non-loopback listener', async () => {
    const store = await openLiveStore();
    // The handler as that listener would run it; served on 127.0.0.1 so the test opens no outside port.
    const handler = createLiveHandler({ store, getSystem: () => system, listener: { host: '0.0.0.0', port: 0, ingestOnly: false }, token: 'right-token' });
    cleanups.push(async () => {
      await handler.close();
      await store.close();
    });
    const port = await listen(http.createServer((req, res) => void handler.handle(req, res)));
    for (const url of ['/api/live/recent', '/api/live/overlay', '/api/live/sources', '/api/live/stream', '/api/live/test']) {
      expect((await call(port, 'GET', url, { headers: { 'x-lay-token': 'right-token' } })).status).toBe(404);
      expect((await call(port, 'HEAD', url)).status).toBe(404);
    }
    expect((await call(port, 'POST', '/api/live/ingest', { headers: JSON_TYPE, body: body() })).status).toBe(401);
  });

  it.each(['null', 'http://evil.com', 'http://localhost.evil.com', 'http://127.0.0.1.evil.com', 'http://localhost@evil.com', 'file://', 'ftp://localhost', 'x'])(
    'refuses the web origin %s',
    async (origin) => {
      const { port, store } = await start();
      for (const [method, url] of [['POST', '/api/live/ingest'], ['GET', '/api/live/recent'], ['GET', '/api/live/stream'], ['OPTIONS', '/api/live/ingest']] as const) {
        const reply = await call(port, method, url, { headers: { ...JSON_TYPE, origin }, ...(method === 'POST' ? { body: body() } : {}) });
        expect(reply.status).toBe(403);
        expect(reply.headers['access-control-allow-origin']).toBeUndefined();
      }
      expect(store.recent(5)).toHaveLength(0);
    },
  );

  it('refuses a rebound Host name on every route', async () => {
    const { port, store } = await start();
    for (const host of ['evil.com', 'evil.com:80', 'localhost.evil.com', '127.0.0.1.nip.io', 'attacker@localhost']) {
      for (const [method, url] of [['POST', '/api/live/ingest'], ['GET', '/api/live/recent'], ['GET', '/api/live/stream']] as const) {
        const reply = await call(port, method, url, { headers: { ...JSON_TYPE, host }, ...(method === 'POST' ? { body: body() } : {}) });
        expect(reply.status, `${method} ${url} host=${host}`).toBe(403);
      }
    }
    expect(store.recent(5)).toHaveLength(0);
  });

  it('lets the Android emulator alias send, but not read', async () => {
    // before: a page served from 10.0.2.2 (an ordinary address on many 10.x networks) could read recent
    // traffic cross-origin.
    const { port } = await start();
    const origin = 'http://10.0.2.2:8081';
    const sent = await call(port, 'POST', '/api/live/ingest', { headers: { ...JSON_TYPE, origin }, body: body() });
    expect(sent.status).toBe(200);
    expect(sent.headers['access-control-allow-origin']).toBe(origin);
    expect((await call(port, 'OPTIONS', '/api/live/ingest', { headers: { origin } })).status).toBe(204);
    for (const url of ['/api/live/recent', '/api/live/overlay', '/api/live/stream']) {
      const reply = await call(port, 'GET', url, { headers: { origin } });
      expect(reply.status).toBe(403);
      expect(reply.headers['access-control-allow-origin']).toBeUndefined();
    }
    const local = await call(port, 'GET', '/api/live/recent', { headers: { origin: 'http://localhost:5173' } });
    expect(local.status).toBe(200);
    expect(local.headers['access-control-allow-credentials']).toBeUndefined();
  });
});

describe('hostile input', () => {
  it('refuses oversized, compressed-bomb, broken and deeply nested bodies, and keeps serving', async () => {
    const { port, store, logs } = await start();
    const send = (content: string | Buffer, headers: Record<string, string> = {}) => call(port, 'POST', '/api/live/ingest', { headers: { ...JSON_TYPE, ...headers }, body: content });
    const gzip = { 'content-encoding': 'gzip' };
    expect((await send('x'.repeat(LIVE_LIMITS.maxBodyBytes + 1))).status).toBe(413);
    expect((await send(gzipSync(Buffer.alloc(LIVE_LIMITS.maxDecodedBytes + 1, 0x20)), gzip)).status).toBe(413);
    expect((await send(Buffer.from('not gzip cnry'), gzip)).status).toBe(400);
    expect((await send(gzipSync(body()).subarray(0, 20), gzip)).status).toBe(400);
    expect((await send(body(), { 'content-encoding': 'br' })).status).toBe(415);
    expect((await send(`${'['.repeat(200_000)}${']'.repeat(200_000)}`)).status).toBe(400);
    expect((await send(`{"v":1,"events":[${'{"a":'.repeat(50_000)}1${'}'.repeat(50_000)}]}`)).status).toBeLessThan(500);
    expect((await send(body(Array.from({ length: LIVE_LIMITS.maxEventsPerRequest + 1 }, () => 1)))).status).toBe(413);
    const broken = await send('{"v":1, cnry');
    expect(broken.status).toBe(400);
    expect(broken.body).not.toContain('cnry');
    expect(store.recent(5)).toHaveLength(0);
    expect((await send(body())).status).toBe(200);
    expect(logs.join('\n')).not.toContain('cnry');
  });

  it('survives names that are also object members, and broken trace requests', async () => {
    const { port } = await start({ config: { services: { web: 'compose:service:web' } } });
    const names = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'];
    const events = names.flatMap((name) => [
      event({ source: { collector: 'node', service: name, instance: name, runtime: 'server' }, host: name, path: `/${name}` }),
      event({ kind: 'function-run', source: { collector: 'node', service: 'web' }, attrs: { function: name, functionId: name, app: name, object: name, event: name, peer: name } }),
      event({ kind: 'data-write', source: { collector: name === '__proto__' ? 'node' : name.toLowerCase(), service: name }, attrs: { object: name, app: name } }),
      event({ kind: 'navigation', source: { collector: 'web', service: name, runtime: 'browser' }, route: `/${name}`, attrs: { from: `/${name}` } }),
    ]);
    const reporter = { collector: 'node', service: 'constructor', instance: '__proto__', sees: ['http-out'], completeness: 'exact', intervalMs: 5000, startedAt: new Date(Date.now() - 60_000).toISOString() };
    const posted = await call(port, 'POST', '/api/live/ingest', { headers: JSON_TYPE, body: JSON.stringify({ v: 1, events, reporter, batchId: '__proto__' }) });
    expect(JSON.parse(posted.body)).toMatchObject({ accepted: events.length });
    for (const url of ['/api/live/overlay', '/api/live/sources', '/api/live/recent', '/api/live/test']) expect((await call(port, 'GET', url)).status, url).toBe(200);
    const protobuf = { 'content-type': 'application/x-protobuf' };
    for (let seed = 1; seed <= 25; seed++) {
      const junk = Buffer.from(Array.from({ length: 512 }, (_, i) => (seed * 31 + i * i * 7 + i) & 0xff));
      expect((await call(port, 'POST', '/v1/traces', { headers: protobuf, body: junk })).status).toBeLessThan(500);
    }
    for (const shape of ['null', '[]', '{"resourceSpans":"x"}', '{"resourceSpans":[null,{"scopeSpans":[{"spans":[null,1,"x",{}]}]}]}']) {
      expect((await call(port, 'POST', '/v1/traces', { headers: JSON_TYPE, body: shape })).status).toBeLessThan(500);
    }
  });

  it('counts an error called like an object member as a number', async () => {
    // before: merging "constructor" into a bucket that had no code gave the string "function Object()...1".
    const { port, store } = await start();
    const names = ['constructor', 'toString', 'hasOwnProperty', 'valueOf', '__proto__'];
    const events = [event({ status: undefined, ok: false }), ...names.map((error) => event({ status: undefined, ok: false, error }))];
    await call(port, 'POST', '/api/live/ingest', { headers: JSON_TYPE, body: body(events) });
    const { buckets } = store.snapshot({ from: new Date(Date.now() - 3_600_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString(), label: '1h' });
    const counted = buckets.flatMap((b) => Object.values(b.statuses));
    expect(counted.every((n) => typeof n === 'number')).toBe(true);
    expect(counted.reduce((a, n) => a + n, 0)).toBe(names.length);
    expect((await call(port, 'GET', '/api/live/overlay')).body).not.toContain('native code');
  });

  it('keeps reading, and keeps the total, after a flood of made-up reporters', async () => {
    const dir = await tempDir();
    const first = await openLiveStore({ dir: path.join(dir, 'live') });
    const { port } = await start({ store: first });
    const total = LIVE_LIMITS.maxKeysPerMinute * 4;
    const ts = new Date().toISOString();
    for (let from = 0; from < total; from += 2000) {
      const events = Array.from({ length: 2000 }, (_, i) => ({ ts, source: { collector: `c${from + i}`, service: `s${from + i}` }, kind: `k${from + i}`, path: '/p', ok: true }));
      expect(JSON.parse((await call(port, 'POST', '/api/live/ingest', { headers: JSON_TYPE, body: body(events) })).body)).toMatchObject({ accepted: 2000 });
    }
    for (const url of ['/api/live/overlay', '/api/live/sources', '/api/live/test']) expect((await call(port, 'GET', url)).status, url).toBe(200);
    const window = { from: new Date(Date.now() - 3_600_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString(), label: '1h' };
    await first.flush();
    const again = await openLiveStore({ dir: path.join(dir, 'live') });
    cleanups.push(async () => {
      await again.close();
      await first.close();
    });
    const { buckets } = again.snapshot(window);
    expect(buckets.length).toBeLessThanOrEqual(LIVE_LIMITS.maxKeysPerMinute * 3 + 8);
    expect(buckets.reduce((n, b) => n + b.count, 0)).toBe(total);
  });

  it('does not put a failure message into the log or the reply', async () => {
    const { port, logs } = await start({
      getSystem: () => {
        throw new Error('cnry failure with /users/cnry-john');
      },
    });
    const reply = await call(port, 'GET', '/api/live/overlay');
    expect(reply.status).toBe(503);
    expect(reply.body + logs.join('\n')).not.toContain('cnry');
  });

  it('never turns a reported name into a file path', async () => {
    const dir = await tempDir();
    const store = await openLiveStore({ dir: path.join(dir, 'live') });
    cleanups.push(() => store.close());
    const { port } = await start({ store });
    const events = [event({ source: { collector: 'node', service: '../../escape' } }), event({ source: { collector: 'node', service: 'C:\\escape' } })];
    await call(port, 'POST', '/api/live/ingest', { headers: JSON_TYPE, body: body(events) });
    await store.flush();
    expect(readdirSync(dir)).toEqual(['live']);
    for (const name of await readdir(path.join(dir, 'live'))) expect(name).toMatch(/^(\d{4}-\d{2}-\d{2}\.ndjson|recent\.ndjson|state\.json)$/);
  });

  it('holds only so many event streams', async () => {
    // before: every connection was kept, without limit.
    const { port } = await start();
    const open = () =>
      new Promise<{ status: number; close: () => void }>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/api/live/stream', agent: false }, (res) => {
          res.on('error', () => undefined);
          res.resume();
          resolve({ status: res.statusCode!, close: () => req.destroy() });
        });
        req.on('error', reject);
        cleanups.push(() => void req.destroy());
        req.end();
      });
    const streams = [];
    for (let i = 0; i < 40; i++) streams.push(await open());
    const statuses = streams.map((s) => s.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(32);
    expect(statuses.filter((s) => s === 503)).toHaveLength(8);
    streams[0]!.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await open()).status).toBe(200);
  });

  it('bounds what one minute can hold, whatever the sender calls itself', async () => {
    // before: past the per-minute budget, a new service or collector name still made a new bucket.
    const store = await openLiveStore();
    cleanups.push(() => store.close());
    const ts = new Date().toISOString();
    const total = LIVE_LIMITS.maxKeysPerMinute * 6;
    store.add(
      Array.from({ length: total }, (_, i) => ({ ts, source: { collector: `c${i}`, service: `s${i}` }, kind: `k${i}`, path: `/p${i}`, ok: true, count: 1 })),
    );
    const { buckets } = store.snapshot({ from: new Date(Date.now() - 3_600_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString(), label: '1h' });
    expect(buckets.length).toBeLessThanOrEqual(LIVE_LIMITS.maxKeysPerMinute * 3 + 8);
    expect(buckets.reduce((n, b) => n + b.count, 0)).toBe(total);
  });
});

describe('proxy source', () => {
  it('records host and port only, and repeats nothing it carried', async () => {
    const seen: string[] = [];
    const upstream = await listen(http.createServer((req, res) => void (seen.push(req.url ?? ''), res.end('cnry response'))));
    const observed: WireObservation[] = [];
    const logs: string[] = [];
    const stop = await proxySource.start!(
      {
        root: tmpdir(),
        config: {},
        options: { service: 'web', listen: '127.0.0.1:0' },
        env: () => undefined,
        log: (line) => logs.push(line),
        now: () => new Date(),
        claim: () => {},
        getState: () => undefined,
        setState: () => {},
        getSystem: async () => undefined,
      },
      { observe: (o) => void observed.push(...o), claim: () => {} },
    );
    cleanups.push(() => stop());
    const port = Number(/:(\d+) /.exec(logs.join('\n'))![1]);
    const reply = await call(port, 'GET', `http://cnryuser:cnrypass@127.0.0.1:${upstream}/reset/cnry?token=cnry`, {
      headers: { authorization: 'Bearer cnry', cookie: 'sid=cnry' },
    });
    expect(reply.body).toBe('cnry response');
    expect(seen).toEqual(['/reset/cnry?token=cnry']);
    expect(observed).toMatchObject([{ kind: 'connect', host: '127.0.0.1', port: upstream }]);
    expect(JSON.stringify([observed, logs])).not.toContain('cnry');
  });

  it('will not serve other machines without the token', async () => {
    const context = { root: tmpdir(), config: {}, env: () => undefined, log: () => {}, now: () => new Date(), claim: () => {}, getState: () => undefined, setState: () => {}, getSystem: async () => undefined };
    for (const listen of ['0.0.0.0:0', '[::]:0', 'example.com:0']) {
      await expect(proxySource.start!({ ...context, options: { service: 'web', listen } }, { observe: () => {}, claim: () => {} })).rejects.toThrow(/LAY_TOKEN/);
    }
  });
});

// --- the preload inside someone else's process ------------------------------------------------------

const PRELOAD = fileURLToPath(new URL('../packages/lay-map/runtime/register.cjs', import.meta.url)).replace(/\\/g, '/');

const APP = `
const http = require('node:http');
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
(async () => {
  const down = http.createServer((req, res) => { req.resume(); res.end('cnry downstream body'); });
  const downPort = await listen(down);
  const app = http.createServer(async (req, res) => {
    req.resume();
    const base = 'http://127.0.0.1:' + downPort;
    await fetch(base + '/users/cnry-john-smith?key=cnry', { method: 'POST', headers: { authorization: 'Bearer cnry' }, body: 'cnry body' });
    await fetch(base + '/reset-password/cnry123def456gh');
    await fetch('http://127.0.0.1:1/x/api_key=cnryvalue').catch(() => {});
    await new Promise((done) => http.get('http://cnryuser:cnrypass@127.0.0.1:' + downPort + '/cnry@example.com', (r) => { r.resume(); r.on('end', done); }));
    res.end('cnry reply');
  });
  const port = await listen(app);
  await fetch('http://127.0.0.1:' + port + '/webhooks/in/cnry9f8e7d6c5b4a?sig=cnry', { headers: { cookie: 'sid=cnry', 'x-forwarded-for': 'cnry', 'user-agent': 'cnry-agent' }, method: 'POST', body: 'cnry' });
  app.close(); down.close(); app.closeAllConnections(); down.closeAllConnections();
  console.log('done');
})();
`;

async function runApp(env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const dir = await tempDir();
  const file = path.join(dir, 'app.cjs');
  await writeFile(file, APP);
  const clean: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(clean)) if (key.startsWith('LAY_') || key === 'NODE_OPTIONS') delete clean[key];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--require', PRELOAD, file], { env: { ...clean, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const kill = setTimeout(() => child.kill(), 30_000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(kill);
      resolve({ code, stdout, stderr });
    });
  });
}

describe('node preload', () => {
  it('sends no secret to the collector, prints none when debugging, and does not record its own posts', async () => {
    const posts: string[] = [];
    const collector = await listen(
      http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => void (posts.push(raw), res.end('{"ok":true}')));
      }),
    );
    const result = await runApp({ LAY_URL: `http://127.0.0.1:${collector}`, LAY_TOKEN: 'cnry-token', LAY_DEBUG: '1' });
    expect(result).toMatchObject({ code: 0, stdout: 'done\n' });
    const sent = posts.join('\n');
    expect(sent).toContain('/users/:id');
    expect(sent).toContain('/reset-password/:id');
    expect(sent).not.toContain('cnry');
    expect(sent).not.toContain('/api/live/ingest');
    expect(result.stderr).not.toContain('cnry');
  }, 60_000);

  it.each(['not a url cnry', 'ftp://cnryuser:cnrypass@example.com', 'http://cnryuser:cnrypass@127.0.0.1:1', 'http://[cnry'])(
    'leaves the app alone when LAY_URL is %s',
    async (url) => {
      const result = await runApp({ LAY_URL: url, LAY_TOKEN: 'cnry-token', LAY_DEBUG: '1' });
      expect(result).toMatchObject({ code: 0, stdout: 'done\n' });
      expect(result.stderr).not.toContain('cnry');
    },
    60_000,
  );

  it('leaves the app alone when the collector answers with garbage', async () => {
    const collector = await listen(net.createServer((socket) => socket.on('error', () => {}).resume().end('garbage\r\n\r\n')));
    const result = await runApp({ LAY_URL: `http://127.0.0.1:${collector}` });
    expect(result).toMatchObject({ code: 0, stdout: 'done\n', stderr: '' });
  }, 60_000);
});

describe('the dev-server relay and the workbench', () => {
  it('does not relay for a rebound host name', async () => {
    const received: string[] = [];
    const collector = await listen(http.createServer((req, res) => void (received.push(req.url ?? ''), res.end('{}'))));
    const root = await tempDir();
    await writeFile(path.join(root, 'index.html'), '<!DOCTYPE html><html><head></head><body></body></html>');
    const vite = await createVite({
      configFile: false,
      root,
      logLevel: 'silent',
      optimizeDeps: { noDiscovery: true },
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      plugins: [layVite({ service: 'site', url: `http://127.0.0.1:${collector}`, token: 'sekrit' })],
    });
    cleanups.push(() => vite.close());
    await vite.listen();
    const port = (vite.httpServer!.address() as AddressInfo).port;
    const reply = await call(port, 'POST', '/__lay/ingest', { headers: { ...JSON_TYPE, host: 'evil.example.com', origin: 'http://evil.example.com' }, body: body() });
    expect(reply.status).toBe(403);
    expect(received).toEqual([]);
  });

  it('does not print the token in the lines it gives the shell', async () => {
    vi.stubEnv('LAY_TOKEN', 'cnry-token');
    cleanups.push(() => void vi.unstubAllEnvs());
    const out: string[] = [];
    const io = { cwd: fileURLToPath(new URL('..', import.meta.url)), stdout: (s: string) => void out.push(s), stderr: (s: string) => void out.push(s) };
    for (const shell of ['bash', 'powershell', 'cmd']) expect(await runLive(['env', '--shell', shell], io, {} as never)).toBe(0);
    expect(out.join('')).toContain('NODE_OPTIONS');
    expect(out.join('')).not.toContain('cnry');
  });

  it('shows traffic as text only', () => {
    // Observation strings (service, path, names) come from whoever can post: no markup or link sinks.
    const dir = fileURLToPath(new URL('../ui/src/live/', import.meta.url));
    const sources = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'));
    expect(sources.length).toBeGreaterThan(3);
    for (const file of sources) {
      expect(readFileSync(path.join(dir, file), 'utf8'), file).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML|insertAdjacentHTML|\beval\(|new Function\(|window\.open|\bhref=\{/);
    }
  });
});
