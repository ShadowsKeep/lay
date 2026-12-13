/** lay-map/vite on a real Vite dev server: injection, the client it serves, and the ingest proxy. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Plugin, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-ignore -- plain JavaScript with its own .d.ts
import { layVite } from '../packages/lay-map/runtime/vite.mjs';

interface Received {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const received: Received[] = [];
let collector: http.Server;
let collectorUrl: string;
let root: string;
let vite: ViteDevServer;
let app: string;

const PAGE = '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>é</title></head><body><script type="module" src="/main.js"></script></body></html>\n';

/** Stands in for a framework that renders its own HTML (as Astro does): no transformIndexHtml. */
const ssr: Plugin = {
  name: 'fake-ssr',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url === '/streamed') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.write('<html><he');
        res.write('ad><title>s</title></head>');
        setTimeout(() => res.end('<body>ü</body></html>'), 10);
      } else if (req.url === '/sized') {
        const body = '<html><head></head><body>sized é</body></html>';
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.setHeader('content-length', Buffer.byteLength(body));
        res.end(body);
      } else if (req.url === '/data.json') {
        res.setHeader('content-type', 'application/json');
        res.end('{"a":"<head>"}');
      } else next();
    });
  },
};

const listen = async (server: http.Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
};

beforeAll(async () => {
  collector = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      received.push({ url: req.url ?? '', headers: req.headers, body });
      res.statusCode = body.includes('refuse') ? 401 : 200;
      res.end('{"ok":true}');
    });
  });
  collectorUrl = `http://127.0.0.1:${await listen(collector)}`;
  root = mkdtempSync(path.join(os.tmpdir(), 'lay-vite-'));
  writeFileSync(path.join(root, 'index.html'), PAGE);
  writeFileSync(path.join(root, 'main.js'), 'export {};\n');
  vite = await createServer({
    configFile: false,
    root,
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    plugins: [layVite({ service: 'site', url: collectorUrl, token: 'sekrit' }), ssr],
  });
  await vite.listen();
  app = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await vite?.close();
  collector.closeAllConnections();
  await new Promise((resolve) => collector.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

const TAG = '<script type="module" src="/__lay/client.js" data-lay-live></script>';
const count = (text: string, part: string): number => text.split(part).length - 1;
const page = async (url: string): Promise<string> => (await fetch(app + url, { headers: { accept: 'text/html' } })).text();

describe('layVite', () => {
  it('is a dev-server plugin only and wants a service', () => {
    expect(layVite({ service: 's' }).apply).toBe('serve');
    expect(() => layVite({})).toThrow(/service/);
  });

  it('injects the client into index.html once', async () => {
    const html = await page('/');
    expect(count(html, 'data-lay-live')).toBe(1);
    expect(html).toContain('/__lay/client.js');
    expect(html).toContain('<title>é</title>');
    expect(html.indexOf('/__lay/client.js')).toBeLessThan(html.indexOf('/main.js'));
  });

  it('injects into HTML a framework renders itself, streamed or sized, and nothing else', async () => {
    expect(await page('/streamed')).toBe(`<html><head>${TAG}<title>s</title></head><body>ü</body></html>`);
    expect(await page('/sized')).toBe(`<html><head>${TAG}</head><body>sized é</body></html>`);
    expect(await page('/data.json')).toBe('{"a":"<head>"}');
  });

  it('serves the client, configured, without the token or the collector address', async () => {
    const response = await fetch(`${app}/__lay/client.js`);
    expect(response.headers.get('content-type')).toContain('text/javascript');
    const source = await response.text();
    expect(source).toContain('export function installLay');
    expect(source.trim().endsWith('installLay({"service":"site","url":"/__lay/ingest"});')).toBe(true);
    expect(source).not.toContain('sekrit');
    expect(source).not.toContain(collectorUrl);
    // It must be a module a browser can load as it is: no imports.
    expect(source).not.toMatch(/^\s*import\s/m);
  });

  const post = (body: string, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${app}/__lay/ingest`, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });

  it('forwards envelopes to the collector, adding the token', async () => {
    received.length = 0;
    expect((await post('{"v":1,"events":[]}', { origin: app })).status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ url: '/api/live/ingest', body: '{"v":1,"events":[]}' });
    expect(received[0]!.headers['x-lay-token']).toBe('sekrit');
    expect((await post('{"refuse":1}')).status).toBe(401);
  });

  it('refuses other origins, other content types, other methods and large bodies', async () => {
    received.length = 0;
    expect((await post('{}', { origin: 'http://evil.example' })).status).toBe(403);
    expect((await post('{}', { origin: 'null' })).status).toBe(403);
    expect((await post('{}', { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await fetch(`${app}/__lay/ingest`)).status).toBe(405);
    expect((await post('x'.repeat(1_100_000))).status).toBe(413);
    expect(received).toEqual([]);
  });
});

describe('layVite with a base path and no collector', () => {
  it('uses the base in the tag and client, and answers 502', async () => {
    const other = await createServer({
      configFile: false,
      root,
      base: '/docs/',
      logLevel: 'silent',
      optimizeDeps: { noDiscovery: true },
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      plugins: [layVite({ service: 'site', url: 'http://127.0.0.1:9' })],
    });
    try {
      await other.listen();
      const url = `http://127.0.0.1:${(other.httpServer!.address() as AddressInfo).port}/docs/`;
      const html = await (await fetch(url, { headers: { accept: 'text/html' } })).text();
      expect(html).toContain('src="/docs/__lay/client.js"');
      expect(count(html, 'data-lay-live')).toBe(1);
      expect(await (await fetch(`${url}__lay/client.js`)).text()).toContain('"url":"/docs/__lay/ingest"');
      const sent = await fetch(`${url}__lay/ingest`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
      expect(sent.status).toBe(502);
    } finally {
      await other.close();
    }
  });
});
