/**
 * Adversarial privacy tests for the live layer: what reaches the store on disk, the API responses, the
 * event stream and the log lines. Every secret or personal value in an attack carries the marker "cnry",
 * so one sweep finds any of them. Each test also proves the input was accepted (otherwise the absence of
 * the marker would mean nothing). "before:" notes record what the audit found.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startLiveListener } from '../src/live/http.js';
import * as core from '../src/live/normalize.js';
import { importLogFile } from '../src/live/sources/logfile.js';
import { createTwentySource } from '../src/live/sources/twenty.js';
import { openLiveStore } from '../src/live/store.js';
import type { LiveHandlerOptions, LiveStore } from '../src/live/types.js';
import type { SystemModel } from '../src/system/types.js';
// @ts-ignore -- plain JavaScript with its own .d.ts
import * as web from '../packages/lay-map/runtime/web.mjs';
import { harness, KEY, startMockTwenty, twentySystem } from './fixtures/live-twenty/mock-server.js';

const node = createRequire(import.meta.url)('../packages/lay-map/runtime/normalize.cjs');
const mirrors = [
  ['server', core],
  ['preload', node],
  ['web', web],
] as const;

const system = JSON.parse(readFileSync(new URL('./fixtures/live/system.json', import.meta.url), 'utf8')) as SystemModel;
const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// --- harness ----------------------------------------------------------------------------------------

function call(port: number, method: string, url: string, body?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path: url, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const post = (port: number, url: string, value: unknown) => call(port, 'POST', url, JSON.stringify(value), { 'content-type': 'application/json' });

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'lay-privacy-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

async function filesUnder(dir: string): Promise<string> {
  let out = '';
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    out += `\n${entry.name}\n${entry.isDirectory() ? await filesUnder(file) : await readFile(file, 'utf8')}`;
  }
  return out;
}

async function start(extra: Partial<LiveHandlerOptions> = {}) {
  const dir = await tempDir();
  const store: LiveStore = await openLiveStore({ dir });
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
  const port = server.port;
  let frames = '';
  await new Promise<void>((resolve, reject) => {
    const stream = request({ host: '127.0.0.1', port, path: '/api/live/stream', agent: false }, (res) => {
      res.on('data', (c: Buffer) => {
        frames += c.toString('utf8');
        resolve();
      });
      res.on('error', () => undefined);
    });
    stream.on('error', reject);
    cleanups.push(() => void stream.destroy());
    stream.end();
  });
  /** Everything lay wrote or answers, after the pending writes and the stream have caught up. */
  const dump = async (): Promise<string> => {
    await new Promise((resolve) => setTimeout(resolve, 1300));
    await store.flush();
    const answers = await Promise.all(
      ['/api/live/recent?limit=500', '/api/live/overlay?window=7d', '/api/live/sources', '/api/live/test?window=7d'].map((url) => call(port, 'GET', url)),
    );
    for (const answer of answers) expect(answer.status).toBe(200);
    expect(frames).toContain('event: recent');
    return [await filesUnder(dir), ...answers.map((a) => a.body), frames, ...logs].join('\n');
  };
  return { port, store, logs, dir, dump };
}

function expectClean(text: string): void {
  const at = text.toLowerCase().indexOf('cnry');
  expect(at < 0 ? '' : text.slice(Math.max(0, at - 120), at + 60)).toBe('');
}

const ts = () => new Date().toISOString();
const event = (extra: Record<string, unknown> = {}) => ({
  ts: ts(),
  source: { collector: 'node', service: 'web', runtime: 'server' },
  kind: 'http-in',
  method: 'GET',
  host: 'api.example.com',
  path: '/orders',
  status: 200,
  ...extra,
});

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJjYW5hcnkiOiJ4In0.CnrySignature123';
const STRIPE = 'sk_live_CnryStripe4eC39HqLy';

// --- normalization, in all three copies ---------------------------------------------------------------

describe.each(mirrors)('%s normalizer: secrets that are not shaped like ids', (_name, n) => {
  // before: every one of these came out unchanged.
  it.each([
    // key=value and key:value segments are query values in disguise
    ['/x/api_key=cnryKeyValue', '/x/:id'],
    ['/x/api-key=cnryabcdefgh', '/x/:id'],
    ['/x/token:cnryLettersOnly', '/x/:id'],
    ['/x/password:cnryhunter', '/x/:id'],
    // vendor keys whose dashes split them into short words
    ['/x/sk-proj-CnryCdEfGhIjKlMnOpQrSt', '/x/:id'],
    ['/x/sk-ant-api03-Cnry-EfGh_IjKlMnOp', '/x/:id'],
    // secret links behind compound words
    ['/reset-password/cnry123def456gh', '/reset-password/:id'],
    ['/auth/reset_password/cnryAb12', '/auth/reset_password/:id'],
    ['/forgot-password/cnry1w2e3r', '/forgot-password/:id'],
    ['/verify-email/Cnry9Yy8Xx', '/verify-email/:id'],
    ['/invitations/Cnry9fQ2', '/invitations/:id'],
    ['/secrets/cnryhunter2', '/secrets/:id'],
    ['/activate/cnry12Cd34', '/activate/:id'],
    ['/api-keys/cnry123def', '/api-keys/:id'],
    ['https://app.example.com/reset-password/cnry123def456gh?x=1', '/reset-password/:id'],
  ])('%s', (input, expected) => {
    expect(n.normalizePath(input)).toBe(expected);
    expect(n.normalizePath(expected)).toBe(expected);
  });

  it.each([
    '/docs/sk-getting-started-guide',
    '/v1/documents:batchGet',
    '/rest/apiKeys',
    '/oauth2/token',
    '/password/reset',
    '/invitations/accept',
    '/api/tokens/v2',
    '/rest/batch/archivedImportSummaries',
  ])('keeps the ordinary route %s', (route) => {
    expect(n.normalizePath(route)).toBe(route);
  });

  // before: a parameter "name" was kept verbatim, whatever it was.
  it.each([
    [`/a/:${STRIPE}`, '/a/:id'],
    ['/a/{AKIACNRY0SFODNN7EXAM}', '/a/:id'],
    ['/a/*AKIACNRY0SFODNN7EXAM', '/a/:id'],
    ['/a/[ghp_Cnry7e42F292c6912E7710c838347Ae178B4a]', '/a/:id'],
    ['/a/token=cnry', '/a/:id'],
  ])('route %s', (template, expected) => {
    expect(n.normalizeRoute(template)).toBe(expected);
  });

  it.each(['/a/:userId', '/a/:person_companyId', '/a/[...rest]', '/a/{id}', '/a/:line_item2Id', '/posts/:slug.json'])('keeps the template %s', (template) => {
    expect(n.normalizeRoute(template)).toBe(template);
  });
});

describe.each(mirrors.slice(0, 2))('%s error reducer', (_name, n) => {
  // before: any token-shaped string counted as an "error code" and was stored as is.
  it.each([STRIPE, JWT, 'ghp_Cnry7e42F292c6912E7710c838347Ae178B4a', 'cnry8f14e45fceea467ebd5d2bfc9b0a1a11', 'whsec_CnryKQ9r8GKYqrTwjUPD8ILP'])('%s', (value) => {
    expect(n.scrubError(value)).toBe('error');
    expect(n.scrubError({ code: value })).toBe('error');
    expect(n.scrubError({ code: value, name: 'TypeError' })).toBe('TypeError');
  });

  it.each(['ECONNREFUSED', 'AbortError', 'ERR_HTTP2_STREAM_CANCEL', 'UND_ERR_CONNECT_TIMEOUT', 'P2002', 'QueryFailedError', 'ActiveRecord.RecordNotFound'])(
    'keeps %s',
    (code) => expect(n.scrubError(code)).toBe(code),
  );
});

// --- end to end ---------------------------------------------------------------------------------------

describe('nothing secret is written or served', () => {
  it('through the ingest endpoint: URLs, routes, errors, labels and extra fields', async () => {
    const lay = await start();
    const events = [
      event({ path: '/orders/42?token=cnryQuery&email=cnry.person@example.com#cnryFragment' }),
      event({ path: 'https://cnryuser:cnrypass@api.example.com/orders/cnry.person%40example.com' }),
      event({ path: `/orders/${JWT}`, host: 'cnryuser:cnrypass@api.example.com' }),
      event({ path: '/orders/x', route: `/a/:${STRIPE}` }),
      // before: a concrete path passed as "route" kept names that the path rules remove.
      event({ path: '/users/cnry-john-smith', route: '/users/cnry-john-smith' }),
      event({ path: '/reset/x', route: '/reset-password/cnry123def456gh' }),
      // before: the previous screen ("from") skipped the identity and secret-link rules.
      event({ kind: 'navigation', path: '/orders', attrs: { from: '/users/cnry-john-smith' } }),
      event({ kind: 'navigation', path: '/orders', attrs: { from: '/reset-password/cnry123def456gh' } }),
      event({ error: STRIPE, ok: false }),
      event({ error: `Request to https://x.test/?k=cnry failed for cnry.person@example.com`, ok: false }),
      event({ error: { code: JWT, message: 'cnry message' }, ok: false }),
      // before: labels kept tokens, credentials and query strings.
      event({ kind: 'function-run', attrs: { function: `Bearer cnryBearerToken123`, object: JWT, app: STRIPE } }),
      event({ kind: 'function-run', attrs: { event: 'https://x.test/hook?sig=cnrysig', peer: 'postgres://cnry:cnrypw@db:5432/x' } }),
      event({
        headers: { authorization: 'Bearer cnryHeader', cookie: 'sid=cnryCookie' },
        body: { card: 'cnry4242' },
        requestBody: 'cnry body',
        query: { token: 'cnry' },
        userId: 'cnry-user',
        ip: 'cnry-ip',
        userAgent: 'cnry-agent',
        source: { collector: 'node', service: 'web', user: 'cnry-user', token: 'cnry' },
        attrs: { function: 'sync', authorization: 'Bearer cnry', email: 'cnry.person@example.com' },
      }),
      event({ dedupeKey: `evt:${STRIPE}` }),
      // before: a key sent as the instance name was stored and served.
      event({ source: { collector: 'node', service: 'web', instance: STRIPE } }),
    ];
    const reply = await post(lay.port, '/api/live/ingest', {
      v: 1,
      events,
      headers: { authorization: 'Bearer cnryEnvelope' },
      // before: the batch id and the reporter's instance name were written to state.json as sent.
      batchId: 'cnry-batch-id',
      reporter: { collector: 'node', service: 'web', instance: STRIPE, sees: ['http-in'], completeness: 'exact', intervalMs: 5000, env: { API_KEY: 'cnry' } },
    });
    expect(JSON.parse(reply.body)).toMatchObject({ accepted: events.length, rejected: 0 });
    // A secret as the service name: the event is refused, not renamed to something that keeps it.
    const bad = await post(lay.port, '/api/live/ingest', { v: 1, events: [event({ source: { collector: 'node', service: `Bearer ${STRIPE}` } })] });
    expect(JSON.parse(bad.body)).toMatchObject({ accepted: 0, rejected: 1 });

    const text = await lay.dump();
    expect(text).toContain('/orders/:id');
    expect(text).toContain('/users/:id');
    expect(text).toContain('"function":"sync"');
    expectClean(text);
  });

  it('through OTLP: full URLs, header attributes, identities, messages and span names', async () => {
    const lay = await start();
    const attr = (key: string, value: string | number) => ({ key, value: typeof value === 'number' ? { intValue: value } : { stringValue: value } });
    const start_ = BigInt(Date.now()) * 1_000_000n;
    const span = (kind: number, spanId: string, attributes: unknown[]) => ({
      traceId: '5b8efff798038103d269b633813fc60c',
      spanId,
      name: 'GET /users/cnry-john-smith?token=cnry',
      kind,
      startTimeUnixNano: String(start_),
      endTimeUnixNano: String(start_ + 5_000_000n),
      attributes,
      events: [{ name: 'exception', attributes: [attr('exception.message', 'cnry exception'), attr('exception.stacktrace', 'cnry stack')] }],
      status: { code: 2, message: 'failed for cnry.person@example.com with cnrytoken' },
    });
    const secrets = [
      attr('http.request.header.authorization', 'Bearer cnryHeader'),
      attr('http.request.header.cookie', 'sid=cnryCookie'),
      attr('http.response.header.set-cookie', 'sid=cnryCookie'),
      attr('db.statement', "select * from users where email='cnry.person@example.com'"),
      attr('enduser.id', 'cnry-user'),
      attr('user.email', 'cnry.person@example.com'),
      attr('client.address', 'cnry-client'),
      attr('net.peer.ip', '10.9.9.9'),
      attr('user_agent.original', 'cnry-agent/1.0'),
      attr('url.query', 'token=cnryQuery'),
    ];
    const reply = await post(lay.port, '/v1/traces', {
      resourceSpans: [
        {
          resource: { attributes: [attr('service.name', 'web'), attr('process.command_args', '--key=cnry'), attr('host.name', 'cnry-host')] },
          scopeSpans: [
            {
              spans: [
                span(3, '00f067aa0ba902b7', [
                  attr('http.request.method', 'GET'),
                  attr('url.full', `https://cnryuser:cnrypass@api.example.com/v1/charges/${STRIPE}?api_key=cnryQuery`),
                  attr('error.type', STRIPE),
                  ...secrets,
                ]),
                // before: an http.route holding a concrete path kept the name in it.
                span(2, '00f067aa0ba902b8', [
                  attr('http.request.method', 'POST'),
                  attr('url.path', '/users/cnry-john-smith'),
                  attr('http.route', '/users/cnry-john-smith'),
                  attr('http.response.status_code', 500),
                  ...secrets,
                ]),
              ],
            },
          ],
        },
        // before: a secret-shaped service name reached the reporter list.
        {
          resource: { attributes: [attr('service.name', JWT)] },
          scopeSpans: [{ spans: [span(2, '00f067aa0ba902b9', [attr('http.request.method', 'GET'), attr('url.path', '/health')])] }],
        },
      ],
    });
    expect(reply.status).toBe(200);
    const text = await lay.dump();
    expect(text).toContain('/v1/charges/:id');
    expect(text).toContain('/users/:id');
    expect(text).toContain('/health');
    expectClean(text);
    expect(text).not.toContain('10.9.9.9');
  });

  it.each([
    [
      'traefik',
      JSON.stringify({
        StartUTC: ts(),
        RequestMethod: 'GET',
        RequestPath: '/reset-password/cnry123def456gh?token=cnry',
        RequestHost: 'cnryuser:cnrypass@app.example.com',
        ServiceName: 'web@docker',
        DownstreamStatus: 200,
        ClientAddr: 'cnry-ip:1',
        ClientUsername: 'cnry-user',
        'request_Authorization': 'Bearer cnry',
        'request_Cookie': 'sid=cnry',
        'request_Referer': 'https://x.test/?t=cnry',
        'request_User-Agent': 'cnry-agent/1.0',
      }),
      '/reset-password/:id',
    ],
    [
      'nginx',
      `10.9.9.9 - cnry-user [${new Date().getUTCDate().toString().padStart(2, '0')}/${new Date().toUTCString().slice(8, 11)}/${new Date().getUTCFullYear()}:00:00:00 +0000] "GET /users/cnry-john-smith?k=cnry HTTP/1.1" 200 5 "https://x.test/?t=cnry" "cnry-agent/1.0" "cnry-forwarded-for"`,
      '/users/:id',
    ],
    [
      'caddy',
      JSON.stringify({
        ts: Date.now() / 1000,
        logger: 'http.log.access.web',
        status: 200,
        duration: 0.01,
        user_id: 'cnry-user',
        request: {
          method: 'GET',
          host: 'app.example.com',
          uri: `/orders/${STRIPE}?key=cnry`,
          remote_ip: 'cnry-ip',
          headers: { Authorization: ['Bearer cnry'], Cookie: ['sid=cnry'], 'User-Agent': ['cnry-agent/1.0'], 'X-Api-Key': ['cnry'] },
        },
        resp_headers: { 'Set-Cookie': ['sid=cnry'] },
      }),
      '/orders/:id',
    ],
  ] as const)('through the %s access-log importer', async (format, line, expected) => {
    const lay = await start();
    const logDir = await tempDir();
    const file = path.join(logDir, 'access.log');
    await writeFile(file, `${line}\nnot a log line cnry\n`);
    const result = await importLogFile(file, format, lay.store, { now: () => new Date(), service: 'web' });
    expect(result).toMatchObject({ accepted: 1 });
    const text = await lay.dump();
    expect(text).toContain(expected);
    expectClean(text);
  });
});

// --- the Twenty adapter against a careless server ---------------------------------------------------

describe('twenty source', () => {
  const NOW = new Date('2026-12-11T12:00:00.000Z');
  const WINDOW = { from: '2026-12-10T12:00:00.000Z', to: NOW.toISOString(), label: '24h' };
  const at = '2026-12-11T09:00:00.000Z';
  const pii = {
    email: 'cnry.person@example.com',
    customerName: 'cnry Person',
    phone: '+1 555 cnry',
    message: 'cnry message',
    lastError: 'cnry error text',
    detailsJson: '{"cnry":1}',
    payloadJson: '{"cnry":2}',
    eventId: 'evt_cnry',
    sourceRecordId: 'cnry-record',
  };
  const make = () => createTwentySource({ spacingMs: 0, requestsPerMinute: 10_000, sleep: async () => {} });

  it('keeps nothing but the selected run fields, even when the server returns whole records', async () => {
    const mock = await startMockTwenty({
      jobHeartbeats: { fields: ['functionName', 'lastStatus', 'lastRunAt', 'lastDurationMs'], rows: [{ id: 'cnry-1', functionName: 'intake-orders', lastStatus: 'OK', lastRunAt: at, lastDurationMs: 5, ...pii }] },
      jobLogs: { fields: ['functionName', 'status', 'occurredAt', 'durationMs'], rows: [{ id: 'cnry-2', functionName: 'cnry.person@example.com', status: 'cnry status text', occurredAt: at, durationMs: 'cnry', ...pii }] },
      paymentEvents: { fields: ['eventType', 'createdAt', 'handlingStatus', 'deliveredBy'], rows: [{ id: 'cnry-3', eventType: 'invoice.paid', createdAt: at, handlingStatus: 'PROCESSED', deliveredBy: 'WEBHOOK', ...pii }] },
      parcels: {
        fields: ['updatedAt', 'updatedBy'],
        rows: [
          { id: 'cnry-4', updatedAt: at, updatedBy: { source: 'MANUAL', name: 'cnry Person' }, ...pii },
          { id: 'cnry-5', updatedAt: at, updatedBy: { source: 'APPLICATION', name: 'shop', workspaceMemberId: 'cnry-member' }, ...pii },
        ],
      },
    });
    cleanups.push(() => mock.close());
    mock.leak = true;
    const h = harness(mock.url, { writeObjects: [{ singular: 'parcel', plural: 'parcels' }] }, { now: () => NOW, system: twentySystem() });
    const result = await make().pull!(h.ctx, WINDOW);
    h.observed.push(...result);
    expect(result.map((o) => o.kind).sort()).toContain('data-write');
    expect(result.length).toBeGreaterThanOrEqual(3);
    expectClean(h.everything());
    expect(h.everything()).not.toContain(KEY);
    expect(h.everything()).not.toContain(mock.url);
    for (const request of mock.requests) expect(request.query).not.toMatch(/email|message|payload|detailsJson|lastError/);
  });

  it('never repeats the key or the URL when the server refuses, redirects or is gone', async () => {
    const mock = await startMockTwenty();
    cleanups.push(() => mock.close());
    const redirect = createServer((_req, res) => res.writeHead(302, { location: 'http://127.0.0.1:1/?k=cnry' }).end('cnry body'));
    const broken = createServer((_req, res) => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"cnry stack trace Bearer cnrykey"}'));
    const echo = createServer((req, res) =>
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ errors: [{ message: `bad value cnry from ${req.headers.authorization}`, extensions: { code: 'cnry-code' } }] })),
    );
    const urls: string[] = [mock.url];
    for (const server of [redirect, broken, echo]) {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      cleanups.push(() => void server.close());
      urls.push(`http://cnryuser:cnrypass@127.0.0.1:${(server.address() as { port: number }).port}/cnrybase?token=cnry`);
    }
    urls.push('http://cnryuser:cnrypass@127.0.0.1:1/graphql', 'not a url cnry', 'ftp://cnry.example/');
    for (const url of urls) {
      const h = harness(url, {}, { now: () => NOW, env: { LAY_TWENTY_URL: url, LAY_TWENTY_KEY: 'cnrykey-0123456789' } });
      let thrown = '';
      try {
        h.observed.push(...(await make().pull!(h.ctx, WINDOW)));
      } catch (err) {
        thrown = `${(err as Error).name}: ${(err as Error).message}\n${(err as Error).stack}`;
      }
      // (the stack names this checkout, never the server)
      expectClean(thrown.split('\n    at ')[0]! + h.everything());
    }
  });
});
