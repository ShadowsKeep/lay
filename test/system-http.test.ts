import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http, { serviceIdFor } from '../src/system/packs/http/index.js';
import { couldServe, matchEndpoints } from '../src/system/packs/http/match.js';
import { targetOf } from '../src/system/packs/http/target.js';
import { runPackOnFixture } from '../src/system/testing.js';
import { definePack, type SystemModel } from '../src/system/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, 'fixtures/system-http/app');

/** Stands in for the packs that register endpoints, env bindings and screens. */
const stub = definePack({
  name: 'stub',
  detect: () => true,
  extract(_ctx, emit) {
    const endpoint = (method: string, p: string, baseEnv?: string[]) => {
      const nodeId = emit.node({ kind: 'endpoint', key: `${method} ${p}`, name: `${method} ${p}`, file: 'src/server.ts', line: 2, attrs: { method, path: p } });
      emit.endpoint({ nodeId, method, path: p, baseEnv });
    };
    endpoint('GET', '/api/users');
    endpoint('GET', '/api/users/:id');
    endpoint('GET', '/rest/users', ['CRM_URL']);
    endpoint('POST', '/s/tick');
    emit.bindEnv('BILLING_URL', emit.node({ kind: 'service', key: 'billing', name: 'billing' }));
    emit.node({ kind: 'screen', key: 'web', name: 'web', entity: 'file:src/web.tsx' });
  },
});

const run = () => runPackOnFixture(root, [http, stub], { dependencies: false });

let system: SystemModel;
beforeAll(async () => {
  system = await run();
});

const short = (id: string) => id.replace(/^(http:external:|stub:endpoint:|stub:screen:|stub:service:)/, '').replace(/^http:env:/, '$');
const links = (kind: string) =>
  system.links
    .filter((l) => l.kind === kind)
    .map((l) => `${short(l.from)} -> ${short(l.to)} [${l.confidence}] ${l.evidence.map((e) => `${e.file}:${e.line}:${e.col}`).join(' ')}`);
const attrsOf = (to: string, kind = 'http', from = 'code:app:.') => system.links.find((l) => l.kind === kind && l.from === from && short(l.to) === to)?.attrs;
const externals = () => system.nodes.filter((n) => n.kind === 'external');

describe('http pack', () => {
  it('applies to code with outbound calls and runs cleanly', () => {
    const report = system.packs.find((p) => p.name === 'http')!;
    expect(report.applied).toBe(true);
    expect(report.reason).toBe('outbound calls, e.g. in src/clients.ts');
    expect(report.error).toBeUndefined();
  });

  it('makes one node per service, host or unbound variable', () => {
    expect(externals().map((n) => [n.id, n.name, n.attrs ?? {}, n.tags ?? []])).toEqual([
      ['http:env:CRM_API_URL', '$CRM_API_URL', { env: 'CRM_API_URL' }, ['unbound']],
      ['http:env:DEPLOY_URL', '$DEPLOY_URL', { env: 'DEPLOY_URL' }, ['unbound']],
      ['http:env:SLACK_WEBHOOK_URL', '$SLACK_WEBHOOK_URL', { env: 'SLACK_WEBHOOK_URL' }, ['unbound']],
      ['http:external:github', 'GitHub', { host: 'api.github.com' }, []],
      ['http:external:linear', 'Linear', { host: 'api.linear.app' }, []],
      ['http:external:localhost:4000', 'localhost:4000', { host: 'localhost' }, ['local']],
      ['http:external:openai', 'OpenAI', { host: 'api.openai.com' }, []],
      ['http:external:redis-commander:8081', 'redis-commander:8081', { host: 'redis-commander' }, ['internal']],
      ['http:external:resend', 'Resend', { host: 'api.resend.com', packages: ['resend'] }, []],
      ['http:external:sendgrid', 'SendGrid', { host: 'api.sendgrid.com' }, []],
      ['http:external:sentry', 'Sentry', { packages: ['@sentry/node'] }, []],
      ['http:external:shopify', 'Shopify', { host: '*.myshopify.com' }, []],
      ['http:external:slack', 'Slack', { host: 'hooks.slack.com' }, []],
      ['http:external:stripe', 'Stripe', { host: 'api.stripe.com', packages: ['stripe'] }, []],
      ['http:external:twilio', 'Twilio', { host: 'api.twilio.com' }, []],
      ['http:external:ups', 'UPS', { host: ['onlinetools.ups.com', 'wwwcie.ups.com'] }, []],
      ['http:external:weather.example.net', 'weather.example.net', { host: 'weather.example.net' }, []],
    ]);
  });

  it('links every outbound call to its target, with the call sites as evidence', () => {
    expect(links('http')).toEqual([
      'code:app:. -> $CRM_API_URL [declared] src/clients.ts:17:9 src/clients.ts:18:9 src/use-client.ts:6:36',
      'code:app:. -> $DEPLOY_URL [declared] src/env-urls.ts:29:29',
      'code:app:. -> $SLACK_WEBHOOK_URL [declared] src/env-urls.ts:6:9',
      'code:app:. -> github [declared] src/use-client.ts:4:28',
      'code:app:. -> linear [declared] src/env-urls.ts:27:30',
      'code:app:. -> localhost:4000 [declared] src/env-urls.ts:23:29',
      'code:app:. -> openai [declared] src/use-client.ts:12:12',
      'code:app:. -> redis-commander:8081 [declared] src/env-urls.ts:25:34',
      'code:app:. -> resend [declared] src/direct.ts:7:31',
      'code:app:. -> sendgrid [declared] src/libs.ts:13:27 src/use-client.ts:16:33',
      'code:app:. -> shopify [declared] src/direct.ts:14:40',
      'code:app:. -> slack [declared] src/libs.ts:7:29',
      'code:app:. -> stripe [declared] src/direct.ts:2:9 src/direct.ts:3:10 src/direct.ts:11:10 src/env-urls.ts:21:29',
      'code:app:. -> twilio [declared] src/libs.ts:11:26',
      'code:app:. -> ups [declared] src/direct.ts:17:28',
      'code:app:. -> weather.example.net [declared] src/libs.ts:9:30',
      'code:app:. -> GET /rest/users [declared] src/env-urls.ts:13:10',
      'code:app:. -> POST /s/tick [inferred] src/env-urls.ts:18:10',
      'code:app:. -> billing [declared] src/env-urls.ts:9:30',
      'web -> GET /api/users [declared] src/web.tsx:2:9',
      'web -> GET /api/users/:id [inferred] src/web.tsx:3:9',
    ]);
  });

  it('records the method, path, client and variable of the calls', () => {
    expect(attrsOf('$CRM_API_URL')).toEqual({
      env: 'CRM_API_URL',
      via: 'axios',
      requests: ['DELETE /api/3/contacts/7', 'GET /api/3/contacts', 'POST /api/3/contacts'],
    });
    expect(attrsOf('openai')).toEqual({ method: 'POST', path: '/v1/chat/completions', via: 'axios' });
    expect(attrsOf('slack')).toEqual({ method: 'POST', path: '/services/T000/B000', via: 'ky' });
    expect(attrsOf('stripe')).toEqual({ via: 'fetch', requests: ['GET /v1/charges/*', 'GET /v1/events', 'GET ?', 'POST /v1/charges'] });
    expect(attrsOf('billing')).toEqual({ env: 'BILLING_URL', method: 'POST', path: '/invoices', via: 'fetch' });
    expect(attrsOf('sendgrid')).toEqual({ requests: ['POST /v3/mail/send', 'PUT /v3/contactdb'] });
    // post('') is the base URL itself, and an empty default is no part of the path
    expect(attrsOf('linear')).toEqual({ method: 'POST', path: '/graphql', via: 'axios' });
    expect(attrsOf('$DEPLOY_URL')).toEqual({ env: 'DEPLOY_URL', method: 'POST', path: '/metadata', via: 'fetch' });
  });

  it('links SDK clients to their service from the construction or import site', () => {
    expect(links('uses')).toEqual([
      'code:app:. -> resend [declared] src/sdk.ts:9:10',
      'code:app:. -> sentry [declared] src/sdk.ts:1:1',
      'code:app:. -> stripe [declared] src/sdk.ts:6:23',
    ]);
    expect(attrsOf('stripe', 'uses')).toEqual({ packages: ['stripe'] });
  });

  it('warns about /api calls nothing serves, and only those', () => {
    expect(system.issues.map((i) => [i.kind, i.severity, i.file, i.line, i.message])).toEqual([
      ['http/unknown-endpoint', 'warn', 'src/web.tsx', 4, 'No DELETE handler for /api/users: the path is served with another method only'],
      ['http/unknown-endpoint', 'warn', 'src/web.tsx', 5, 'Nothing serves GET /api/missing'],
    ]);
  });

  it('ignores look-alike calls, unknown URLs and test files', () => {
    const all = JSON.stringify(system);
    for (const absent of ['decoy', 'only-in-tests', 'only-in-bundle', 'src/decoys.ts', 'src/calls.test.ts', 'data.json', 'logo.png']) expect(all).not.toContain(absent);
  });

  it('stays quiet about relative calls when no pack registered endpoints', async () => {
    const alone = await runPackOnFixture(root, [http], { dependencies: false });
    expect(alone.issues).toEqual([]);
    expect(alone.links.filter((l) => l.evidence.some((e) => e.file === 'src/web.tsx'))).toEqual([]);
  });

  it('is deterministic', async () => {
    const strip = (s: SystemModel) => JSON.stringify({ ...s, generatedAt: '', packs: s.packs.map((p) => ({ ...p, ms: 0 })) });
    expect(strip(await run())).toBe(strip(system));
  });
});

describe('http helpers', () => {
  it('gives the same id to a service host and its SDK package', () => {
    expect([serviceIdFor('api.stripe.com'), serviceIdFor('stripe'), serviceIdFor('@sendgrid/mail'), serviceIdFor('Hooks.Slack.com')]).toEqual([
      'http:external:stripe',
      'http:external:stripe',
      'http:external:sendgrid',
      'http:external:slack',
    ]);
    expect(serviceIdFor('api.unknown-vendor.io')).toBe('http:external:api.unknown-vendor.io');
  });

  it('classifies what a URL points at', () => {
    const lit = (v: string) => targetOf([{ t: 'lit', v }]);
    expect(lit('https://api.stripe.com/v1/x?y=1')).toEqual({ kind: 'public', host: 'api.stripe.com', path: '/v1/x' });
    expect(lit('http://db:5432/health')).toEqual({ kind: 'internal', host: 'db', port: '5432', path: '/health' });
    expect(lit('/api/users')).toEqual({ kind: 'relative', path: '/api/users' });
    expect(lit('data:text/plain,x')).toBeUndefined();
    expect(targetOf([{ t: 'env', name: 'API' }, { t: 'lit', v: '/v1' }])).toEqual({ kind: 'env', env: 'API', path: '/v1' });
    expect(targetOf([{ t: 'lit', v: 'https://' }, { t: 'any' }])).toBeUndefined();
  });

  it('matches paths against route patterns without guessing literal segments', () => {
    const endpoints = [
      { nodeId: 'a', method: 'GET', path: '/api/users/[id]' },
      { nodeId: 'b', method: 'GET', path: '/api/users/me' },
      { nodeId: 'c', method: 'GET', path: '/[...all]' },
    ];
    const ids = (p: string, method = 'GET') => matchEndpoints(endpoints, p, method).matches.map((m) => m.endpoint.nodeId);
    expect(ids('/api/users/42')).toEqual(['a']);
    expect(ids('/api/users/me')).toEqual(['b']);
    expect(ids('/api/users/*')).toEqual(['a']);
    expect(ids('/api/users/42', 'POST')).toEqual([]);
    expect(matchEndpoints(endpoints, '/api/users/42', 'POST').wrongMethod).toBe(true);
  });

  it('requires the fixed words after a catch-all too', () => {
    const endpoints = [{ nodeId: 'md', method: 'GET', path: '/[...slug]/index.md' }];
    const ids = (p: string) => matchEndpoints(endpoints, p, 'GET').matches.map((m) => m.endpoint.nodeId);
    // another service's API path must not land on a docs route
    expect(ids('/api/3/contacts')).toEqual([]);
    expect(ids('/index.md')).toEqual([]);
    expect(ids('/guides/setup/index.md')).toEqual(['md']);
    expect(couldServe(endpoints, '/api/3/contacts')).toBe(false);
    expect(couldServe(endpoints, '/guides/index.md')).toBe(true);
  });
});

describe('http pack: a fetch passed in as a dependency', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-injected-fetch-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('counts a parameter or const that defaults to the global fetch', async () => {
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"injected"}');
    fs.writeFileSync(
      path.join(dir, 'src/a.ts'),
      [
        "export const a = (fetchImpl: typeof fetch = fetch) => fetchImpl('https://api.one.example.com/x');",
        "export const b = ({ send = globalThis.fetch }: { send?: typeof fetch }) => send('https://api.two.example.com/x');",
        'export const c = (options: { impl?: typeof fetch }) => {',
        '  const doFetch = options.impl ?? fetch;',
        "  return doFetch('https://api.three.example.com/x');",
        '};',
        "export const d = (send: (url: string) => void) => send('https://api.not-a-call.example.com/x');",
        "export const e = (send = console.log) => send('https://api.not-fetch.example.com/x');",
      ].join('\n'),
    );
    const model = await runPackOnFixture(dir, [http], { dependencies: false });
    expect(model.nodes.filter((n) => n.kind === 'external').map((n) => n.id)).toEqual([
      'http:external:api.one.example.com',
      'http:external:api.three.example.com',
      'http:external:api.two.example.com',
    ]);
  });
});
