/**
 * The runtime clients carry their own copies of the normalizer (the Node preload in CommonJS, the web
 * client in a module without imports). They must agree with lay's src/live/normalize.ts.
 */
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import * as core from '../src/live/normalize.js';
import { NORMALIZE_VECTORS } from '../src/live/types.js';
// @ts-ignore -- plain JavaScript with its own .d.ts
import * as web from '../packages/lay-map/runtime/web.mjs';

const require = createRequire(import.meta.url);
const node = require('../packages/lay-map/runtime/normalize.cjs');

const clients = [
  ['preload', node],
  ['web', web],
] as const;

describe.each(clients)('%s normalizer: shared vectors', (_name, client) => {
  it.each(NORMALIZE_VECTORS.map(([input, expected]) => [input, expected]))('%j -> %j', (input, expected) => {
    expect(client.normalizePath(input)).toBe(expected);
    expect(client.normalizePath(expected)).toBe(expected);
  });
});

/** Deterministic generator: the same inputs every run. */
function generator(seed: number): (n: number) => number {
  return (n) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
}

const SEGMENTS = [
  'api', 'v1', 'v2', 'rest', 'users', 'people', 'customers', 'me', 'search', 'orders', 'webhooks', 'hooks', 'token', 'reset', 'invite',
  '42', '+15555550123', '1.2.3', '2026-12-11', '2026-12-11T10:00:00Z', '8f14e45f-ceea-467e-bd5d-2bfc9b0a1a11', '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  'cus_9s6XKzkNRiz8i3', 'sk_live_4eC39HqLyjWZpT', 'eyJhbGciOi.eyJzdWIiOi.SflKxwRJSM', 'deadbeef01', 'a1b2c3d4e5f6a7b8c9d0e1', 'AbC123xyz789Q',
  'john-smith', 'jane@example.com', 'jane%40example.com', '%2F', '%zz', 'with space', 'caf%C3%A9', 'café', 'file.json', 'report-123456.pdf',
  'main.8f14e45fa.js', 'a;jsessionid=1', ':id', ':date', ':id.json', 'archivedImportSummaries', 'X7kQ9mP2vL4nR8tW', 'x'.repeat(70), '(draft)', '@scope',
  '~user', 'key=value', 'a,b', '..', '.', '%2e%2e', 'T0001B0002', 'Run42Now7',
];
const HOSTS = ['example.com', 'API.Example.com', 'localhost', '127.0.0.1', '[::1]', 'hooks.slack.com', 'discord.com', 'x.webhook.office.com', 'hooks.zapier.com', 'a.b.internal.'];

function paths(count: number): string[] {
  const random = generator(7);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    let path = Array.from({ length: random(i % 50 === 0 ? 22 : 6) }, () => SEGMENTS[random(SEGMENTS.length)]).join('/');
    path = (random(8) ? '/' : '') + path + (random(5) ? '' : '/') + (random(4) ? '' : '?q=secret&token=1#frag');
    if (!random(3)) {
      const authority = (random(3) ? '' : 'user:pw@') + HOSTS[random(HOSTS.length)] + (random(3) ? '' : `:${1 + random(65535)}`);
      path = `${random(2) ? 'https' : 'http'}://${authority}${path.startsWith('/') ? path : `/${path}`}`;
    }
    out.push(path);
  }
  return out;
}

describe.each(clients)('%s normalizer: agreement with the server', (_name, client) => {
  it('normalizes paths and URLs identically', () => {
    const different = paths(4000)
      .map((input) => ({ input, server: core.normalizePath(input), client: client.normalizePath(input) }))
      .filter((r) => r.server !== r.client);
    expect(different.slice(0, 10)).toEqual([]);
  });

  it('honours host, keepSegments and capabilityHosts the same way', () => {
    const options = { host: 'hooks.example.com', keepSegments: ['42', 'john-smith'], capabilityHosts: { 'hooks.example.com': 1 } };
    for (const input of paths(500)) expect(client.normalizePath(input, options)).toBe(core.normalizePath(input, options));
  });

  it('normalizes route templates identically', () => {
    const random = generator(11);
    const parts = [...SEGMENTS, ':personId', ':id(\\d+)', ':id?', '[id]', '[[...slug]]', '[...rest]', '{uuid}', '*', '*splat', '(tabs)', 'index?', 'posts(.:format)'];
    const templates = ['', '/', '/a#b', '/a?x=1', '/a?/b', 'https://x.com/a', 'a b', '/'.concat('a/'.repeat(200))];
    for (let i = 0; i < 4000; i++) templates.push('/' + Array.from({ length: random(5) }, () => parts[random(parts.length)]).join('/'));
    const different = templates
      .map((input) => ({ input, server: core.normalizeRoute(input), client: client.normalizeRoute(input) }))
      .filter((r) => r.server !== r.client);
    expect(different.slice(0, 10)).toEqual([]);
  });
});

describe('preload helpers', () => {
  it('scrubs errors and reads senders like the server', () => {
    const errors = [undefined, null, 'ECONNREFUSED', 'connect failed for jane@x.com', { code: 'ENOTFOUND' }, { name: 'AbortError' }, { code: 23, name: 'TimeoutError' }, { message: 'x' }, 7];
    for (const error of errors) expect(node.scrubError(error)).toBe(core.scrubError(error));
    const agents = ['Stripe/1.0', 'x shippo y', 'GitHub-Hookshot/a', 'Slackbot 1.0', 'curl/8', 'Googlebot/2.1', 'Mozilla/5.0', 'custom-thing', '', undefined];
    for (const agent of agents) expect(node.callerFromUserAgent(agent)).toBe(core.callerFromUserAgent(agent));
    for (const host of [...HOSTS, 'u:p@h.com:1', 'fe80::1%eth0', 'bad host', 'münchen.de', '']) expect(node.normalizeHost(host)).toBe(core.normalizeHost(host));
  });
});
