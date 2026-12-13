/** The optional forward proxy: tunnels and forwards on 127.0.0.1, records host and port only. */
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sanitizeObservation } from '../src/live/normalize.js';
import { proxySource } from '../src/live/sources/proxy.js';
import type { CoverageClaim, LiveSourceContext, WireObservation } from '../src/live/types.js';

let origin: http.Server;
let originPort: number;
let deadPort: number;
const seenByOrigin: Array<{ url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
const stops: Array<() => Promise<void>> = [];

const listen = async (server: http.Server | net.Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
};

beforeAll(async () => {
  origin = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      seenByOrigin.push({ url: req.url ?? '', headers: req.headers, body });
      res.writeHead(201, { 'x-from': 'origin' });
      res.end('hello');
    });
  });
  originPort = await listen(origin);
  const closed = net.createServer();
  deadPort = await listen(closed);
  await new Promise((resolve) => closed.close(resolve));
});
afterAll(async () => {
  origin.closeAllConnections();
  await new Promise((resolve) => origin.close(resolve));
});
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

interface Proxy {
  port: number;
  seen: WireObservation[];
  claims: CoverageClaim[];
  stop(): Promise<void>;
}

async function start(options: Record<string, unknown> = {}, env: Record<string, string> = {}, signal?: AbortSignal): Promise<Proxy> {
  const seen: WireObservation[] = [];
  const claims: CoverageClaim[] = [];
  const logs: string[] = [];
  const ctx = {
    root: '.',
    config: {},
    options: { service: 'worker', listen: '127.0.0.1:0', ...options },
    env: (name: string) => env[name],
    log: (m: string) => logs.push(m),
    now: () => new Date(),
    ...(signal ? { signal } : {}),
  } as unknown as LiveSourceContext;
  const stop = await proxySource.start!(ctx, { observe: (o) => void seen.push(...o), claim: (c) => void claims.push(c) });
  stops.push(stop);
  return { port: Number(/:(\d+) /.exec(logs.join())![1]), seen, claims, stop };
}

function through(port: number, url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: url, method: init.method ?? 'GET', headers: init.headers, agent: false }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode!, body, headers: res.headers }));
    });
    request.on('error', reject);
    request.end(init.body);
  });
}

/** CONNECT through the proxy, then speak HTTP inside the tunnel. */
function tunnel(port: number, target: string, headers: Record<string, string> = {}): Promise<{ status: number; data: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: target, headers, agent: false });
    request.on('connect', (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        return resolve({ status: response.statusCode!, data: '' });
      }
      let data = '';
      socket.on('data', (chunk) => (data += chunk));
      socket.on('end', () => resolve({ status: 200, data }));
      socket.write('GET /inside?token=SECRET HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n');
    });
    request.on('error', reject);
    request.end();
  });
}

describe('proxy source', () => {
  it('forwards absolute-URI requests unchanged and records host and port only', async () => {
    const proxy = await start();
    seenByOrigin.length = 0;
    const answer = await through(proxy.port, `http://127.0.0.1:${originPort}/users/jane?token=SECRET`, {
      method: 'POST',
      headers: { authorization: 'Bearer SECRET', 'proxy-connection': 'keep-alive', 'content-type': 'text/plain' },
      body: 'SECRET body',
    });
    expect(answer).toMatchObject({ status: 201, body: 'hello' });
    expect(answer.headers['x-from']).toBe('origin');
    expect(seenByOrigin[0]).toMatchObject({ url: '/users/jane?token=SECRET', body: 'SECRET body' });
    expect(seenByOrigin[0]!.headers.authorization).toBe('Bearer SECRET');
    expect(seenByOrigin[0]!.headers['proxy-connection']).toBeUndefined();

    expect(proxy.seen).toEqual([
      { ts: expect.any(String), source: { collector: 'proxy', service: 'worker' }, kind: 'connect', host: '127.0.0.1', port: originPort, ok: true, count: 1 },
    ]);
    expect(sanitizeObservation(proxy.seen[0], { now: new Date().toISOString() }).ok).toBe(true);
  });

  it('tunnels CONNECT without looking inside', async () => {
    const proxy = await start();
    const answer = await tunnel(proxy.port, `127.0.0.1:${originPort}`);
    expect(answer.status).toBe(200);
    expect(answer.data).toContain('201 Created');
    expect(proxy.seen.map((o) => [o.kind, o.host, o.port, o.ok, o.path, o.method])).toEqual([['connect', '127.0.0.1', originPort, true, undefined, undefined]]);
    expect(JSON.stringify(proxy.seen)).not.toContain('SECRET');
  });

  it('records a destination that cannot be reached', async () => {
    const proxy = await start();
    expect((await tunnel(proxy.port, `127.0.0.1:${deadPort}`)).status).toBe(502);
    expect((await through(proxy.port, `http://127.0.0.1:${deadPort}/x`)).status).toBe(502);
    expect(proxy.seen.map((o) => [o.ok, o.error])).toEqual([
      [false, 'ECONNREFUSED'],
      [false, 'ECONNREFUSED'],
    ]);
  });

  it('refuses plain requests to itself and loops', async () => {
    const proxy = await start();
    expect((await through(proxy.port, '/anything')).status).toBe(400);
    expect((await through(proxy.port, `http://127.0.0.1:${proxy.port}/x`)).status).toBe(400);
    expect((await tunnel(proxy.port, `localhost:${proxy.port}`)).status).toBe(400);
    expect((await tunnel(proxy.port, 'nonsense')).status).toBe(400);
    expect(proxy.seen).toEqual([]);
  });

  it('claims connect-only coverage and closes open tunnels on stop', async () => {
    const controller = new AbortController();
    const proxy = await start({}, {}, controller.signal);
    const held = http.request({ host: '127.0.0.1', port: proxy.port, method: 'CONNECT', path: `127.0.0.1:${originPort}`, agent: false });
    held.on('error', () => {});
    const closed = new Promise<void>((resolve) => held.on('connect', (_res, socket) => socket.on('error', () => {}).on('close', () => resolve()).resume()));
    held.end();
    await expect.poll(() => proxy.seen.length).toBe(1);
    controller.abort();
    await closed;
    await proxy.stop();
    expect(proxy.claims).toEqual([
      { collector: 'proxy', service: 'worker', sees: ['connect'], completeness: 'connect-only', from: expect.any(String), to: expect.any(String) },
    ]);
  });

  it('will not listen beyond loopback without a token, and then asks for it', async () => {
    // The IPv4-mapped form is not treated as loopback, yet nothing outside this machine can reach it.
    const elsewhere = '[::ffff:127.0.0.1]:0';
    await expect(start({ listen: elsewhere })).rejects.toThrow(/LAY_TOKEN/);
    await expect(start({ service: undefined })).rejects.toThrow(/service/);
    await expect(start({ listen: 'nope' })).rejects.toThrow(/host:port/);

    const proxy = await start({ listen: elsewhere }, { LAY_TOKEN: 'right' });
    const basic = (password: string): Record<string, string> => ({ 'proxy-authorization': `Basic ${Buffer.from(`lay:${password}`).toString('base64')}` });
    const url = `http://127.0.0.1:${originPort}/x`;
    expect((await through(proxy.port, url)).status).toBe(407);
    expect((await through(proxy.port, url, { headers: basic('wrong') })).status).toBe(407);
    expect((await tunnel(proxy.port, `127.0.0.1:${originPort}`)).status).toBe(407);
    expect(proxy.seen).toEqual([]);
    seenByOrigin.length = 0;
    expect((await through(proxy.port, url, { headers: basic('right') })).status).toBe(201);
    expect(seenByOrigin[0]!.headers['proxy-authorization']).toBeUndefined();
    expect((await tunnel(proxy.port, `127.0.0.1:${originPort}`, basic('right'))).status).toBe(200);
    expect(proxy.seen).toHaveLength(2);
  });
});
