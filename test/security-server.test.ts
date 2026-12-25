/** The buttons of the page as requests: who may press them, and what the server answers. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ModelIndex } from '../src/query/index.js';
import type { Fetch } from '../src/security/net.js';
import { type SecurityService, ON_THE_NETWORK, openSecurity } from '../src/security/service.js';
import type { SecurityAnswer } from '../src/security/types.js';
import { type RunningServer, startServer } from '../src/server/index.js';
import { sampleModel } from './helpers/sample-model.js';
import { osvRecord, services, world } from './helpers/security-services.js';

let base: string;
let project: string;
const open: Array<{ close(): Promise<void> }> = [];
beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'lay-security-server-'));
  project = path.join(base, 'shop');
  mkdirSync(project);
  writeFileSync(path.join(project, 'package.json'), '{"dependencies":{"a":"*"}}');
  writeFileSync(path.join(project, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/a': { version: '1.0.0', resolved: 'https://registry.npmjs.org/a/-/a.tgz' } } }));
});
afterEach(async () => {
  for (const x of open.splice(0).reverse()) await x.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

const made = () => services(world({ affected: { 'npm/a@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'a') } }));
const nobody: Fetch = () => Promise.reject(new Error('nobody may be asked here'));

async function serve(fetch: Fetch = nobody, host = '127.0.0.1'): Promise<{ server: RunningServer; service: SecurityService }> {
  let server: RunningServer | undefined;
  const service = openSecurity({
    place: { root: project, outDir: path.join(base, 'out') },
    canChange: host === '127.0.0.1',
    fetch,
    pages: () => server?.pages() ?? 0,
    changed: () => server?.notifySecurity(service.brief().revision),
    log: () => undefined,
  });
  open.push(service);
  const index = new ModelIndex(sampleModel());
  server = await startServer({ port: 0, host, root: project, uiDir: path.join(base, 'no-ui'), getIndex: () => index, security: service });
  open.push(server);
  return { server, service };
}

interface Got {
  status: number;
  body: SecurityAnswer & { error?: string };
}
/** Only the headers that are given: `fetch` adds some of its own. */
const ask = (server: RunningServer, route: string, { method = 'POST', headers = {}, body }: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Got> =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.port, path: route, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (t: string) => (text += t)).on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(text) as Got['body'] }));
    });
    req.on('error', reject).end(body);
  });
const own = (server: RunningServer): Record<string, string> => ({ origin: `http://127.0.0.1:${server.port}`, 'content-type': 'application/json' });
const press = (server: RunningServer, button: string, body: object): Promise<Got> => ask(server, `/api/security/${button}`, { headers: own(server), body: JSON.stringify(body) });

describe('every route that changes something', () => {
  it('is one of these', async () => {
    const { server } = await serve();
    expect(server.changing).toEqual(['/api/security/check', '/api/security/snooze', '/api/security/unsnooze', '/api/security/settings']);
  });

  it.each<[string, (port: number) => { headers: Record<string, string>; body?: string }, number, RegExp]>([
    ['no origin', () => ({ headers: { 'content-type': 'application/json' }, body: '{}' }), 403, /only lay’s own page/],
    ['a page without an origin', () => ({ headers: { origin: 'null', 'content-type': 'application/json' }, body: '{}' }), 403, /only lay’s own page/],
    ['another site', () => ({ headers: { origin: 'https://example.com', 'content-type': 'application/json' }, body: '{}' }), 403, /only lay’s own page/],
    ['another port of this computer', (port) => ({ headers: { origin: `http://127.0.0.1:${port + 1}`, 'content-type': 'application/json' }, body: '{}' }), 403, /only lay’s own page/],
    ['another name of this computer', (port) => ({ headers: { origin: `http://localhost:${port}`, 'content-type': 'application/json' }, body: '{}' }), 403, /only lay’s own page/],
    ['what a form can send', (port) => ({ headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'text/plain' }, body: '{}' }), 415, /application\/json/],
    ['no content type', (port) => ({ headers: { origin: `http://127.0.0.1:${port}` }, body: '{}' }), 415, /application\/json/],
    ['a body that is too long', (port) => ({ headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'x'.repeat(65 * 1024) }) }), 400, /too large/],
    ['no JSON', (port) => ({ headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: '{' }), 400, /JSON/],
    ['a list', (port) => ({ headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: '[]' }), 400, /JSON object/],
    ['a field nobody knows', (port) => ({ headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: '{"__proto__":{},"x":1}' }), 400, /does not know/],
  ])('refuses %s', async (_what, request, status, why) => {
    const { server } = await serve();
    expect(server.changing.length).toBeGreaterThan(0);
    for (const route of server.changing) {
      const got = await ask(server, route, request(server.port));
      expect([route, got.status, got.body.error]).toEqual([route, status, expect.stringMatching(why)]);
      expect((await ask(server, route, { method: 'GET' })).status).toBe(405);
    }
  });

  it('is off when lay listens on the network, and the page can still be read', async () => {
    const { server } = await serve(nobody, '0.0.0.0');
    for (const route of server.changing) expect(await ask(server, route, { headers: own(server), body: '{}' })).toEqual({ status: 403, body: { error: ON_THE_NETWORK } });
    const { status, body } = await ask(server, '/api/security', { method: 'GET' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ canChange: false, whyNot: ON_THE_NETWORK });
  });
});

describe('the page of lay itself', () => {
  it('asks, reads the answer, snoozes and takes it back', async () => {
    const { server, service } = await serve(made().fetch);
    const { body } = await ask(server, '/api/security', { method: 'GET' });
    expect(body).toMatchObject({ online: 'never', canChange: true });
    const started = await press(server, 'check', { yes: body.offer!.mark });
    expect(started).toMatchObject({ status: 200, body: { busy: true, online: 'on' } });
    await service.idle();
    const [row] = (await ask(server, '/api/security', { method: 'GET' })).body.groups[0].rows;
    const until = body.days.last;
    expect(await press(server, 'snooze', { row: row.key, mark: 'old', until, reason: 'later' })).toMatchObject({ status: 409 });
    expect(await press(server, 'snooze', { row: row.key, mark: row.mark, until, reason: 'later' })).toMatchObject({ status: 200, body: { groups: [], snoozed: { rows: [{ until }] } } });
    expect(await press(server, 'unsnooze', { row: row.key })).toMatchObject({ status: 200, body: { snoozed: { rows: [] } } });
    expect(await press(server, 'settings', { online: false })).toMatchObject({ status: 200, body: { online: 'off' } });
  });

  it('the first answer of the page says whether there is something to count', async () => {
    const { server, service } = await serve(made().fetch);
    const meta = async (): Promise<unknown> => ((await ask(server, '/api/meta', { method: 'GET' })).body as unknown as { security: unknown }).security;
    expect(await meta()).toEqual({ revision: expect.any(Number) as number, checked: false });
    await press(server, 'check', { yes: service.answer().offer!.mark });
    await service.idle();
    expect(await meta()).toEqual({ revision: expect.any(Number) as number, checked: true });
  });

  it('is counted by its open stream, which no other site and no other program has', async () => {
    const { server } = await serve();
    const streams: AbortController[] = [];
    const stream = (query: string, headers: Record<string, string> = {}): Promise<void> =>
      new Promise((resolve, reject) => {
        const stop = new AbortController();
        streams.push(stop);
        const req = http.get({ host: '127.0.0.1', port: server.port, path: `/api/events${query}`, headers, signal: stop.signal }, (res) => res.once('data', () => resolve()).on('error', () => undefined));
        req.on('error', reject);
      });
    await stream('');
    await stream('?page', { 'sec-fetch-site': 'cross-site' });
    await stream('?page', { 'sec-fetch-site': 'same-site' });
    expect(server.pages()).toBe(0);
    await stream('?page');
    await stream('?page', { 'sec-fetch-site': 'same-origin' });
    expect(server.pages()).toBe(2);
    for (const s of streams) s.abort();
    await expect.poll(() => server.pages()).toBe(0);
  });

  it('hears of every change', async () => {
    const { server } = await serve();
    const stop = new AbortController();
    let text = '';
    await new Promise<void>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.port, path: '/api/events?page', signal: stop.signal }, (res) => res.setEncoding('utf8').on('error', () => undefined).on('data', (t: string) => ((text += t), resolve()))).on('error', reject);
    });
    await press(server, 'settings', { daily: false });
    await expect.poll(() => text).toMatch(/event: security\ndata: \{"revision":\d+\}\n\n/);
    stop.abort();
  });
});

it('a server without a security check has none of it', async () => {
  const index = new ModelIndex(sampleModel());
  const server = await startServer({ port: 0, root: project, uiDir: path.join(base, 'no-ui'), getIndex: () => index });
  open.push(server);
  expect((await ask(server, '/api/security', { method: 'GET' })).status).toBe(404);
  expect((await press(server, 'check', {})).status).toBe(404);
  expect((await ask(server, '/api/meta', { method: 'GET' })).body).not.toHaveProperty('security');
});
