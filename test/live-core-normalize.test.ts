import { describe, expect, it } from 'vitest';
import {
  callerFromUserAgent,
  normalizeHost,
  normalizePath,
  normalizeRoute,
  normalizeTarget,
  parseEnvelope,
  sanitizeObservation,
  scrubError,
} from '../src/live/normalize.js';
import { LIVE_LIMITS, NORMALIZE_VECTORS } from '../src/live/types.js';

const NOW = '2026-12-12T12:00:00.000Z';

describe('normalizePath', () => {
  it.each(NORMALIZE_VECTORS.map(([input, expected]) => [input, expected]))('%j -> %j', (input, expected) => {
    expect(normalizePath(input!)).toBe(expected);
  });

  const nasty = [
    '/a/%2F/b',
    '/a/%zz',
    '/users/john%20smith',
    '/x/' + 'y'.repeat(70),
    '/u/Jane.Doe',
    '/token/abcDEF123456',
    '/a/(b)',
    "/People('x')",
    '/hooks/T0001/B0002/abcdefghijklmnopqrst',
    '/' + Array.from({ length: 30 }, (_, i) => 's' + i).join('/'),
    '/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
    '/assets/index-BxY3kP9q.js',
    '/users/token/abc123def',
    '/users/accounts/x',
    'https://host.example/%41%40/b',
    'http://[::1]:3000/a?x=1',
  ];

  it('is a fixed point', () => {
    for (const input of [...NORMALIZE_VECTORS.map((v) => v[0]), ...nasty]) {
      const once = normalizePath(input);
      expect(normalizePath(once), input).toBe(once);
    }
  });

  it('never keeps query values, credentials, emails, uuids, numbers or tokens', () => {
    const secrets = ['hunter2', 'jane@example.com', '8f14e45f-ceea-467e-bd5d-2bfc9b0a1a11', '982451653', 'sk_live_4eC39HqLyjWZ', 's3cr3t'];
    const raw = `https://bob:hunter2@api.example.com/v1/jane@example.com/8f14e45f-ceea-467e-bd5d-2bfc9b0a1a11/982451653/sk_live_4eC39HqLyjWZ;k=s3cr3t?token=s3cr3t#s3cr3t`;
    const out = normalizePath(raw);
    expect(out).toBe('/v1/:id/:id/:id/:id');
    for (const s of secrets) expect(out).not.toContain(s);
  });

  it('keeps declared literals named in keepSegments', () => {
    expect(normalizePath('/users/password')).toBe('/users/:id');
    expect(normalizePath('/users/password', { keepSegments: ['password'] })).toBe('/users/password');
  });

  it('caps the number of segments', () => {
    const many = '/' + Array.from({ length: 40 }, () => 'a').join('/');
    expect(normalizePath(many).split('/').length - 1).toBe(LIVE_LIMITS.maxSegments);
  });

  it('treats user capability hosts like the built-in ones', () => {
    expect(normalizePath('/x/y/z', { host: 'Hooks.Example.com', capabilityHosts: { 'hooks.example.com': 1 } })).toBe('/x/:id/:id');
    expect(normalizePath('/hook/abc', { host: 'a.webhook.office.com' })).toBe('/hook/:id');
  });

  it('splits absolute URLs without copying userinfo', () => {
    expect(normalizeTarget('https://user:pw@API.Stripe.com:8443/v1/charges?limit=1')).toEqual({
      scheme: 'https',
      host: 'api.stripe.com',
      port: 8443,
      path: '/v1/charges',
    });
    expect(normalizeTarget('http://exa mple/secret')).toEqual({ path: '/secret' });
  });
});

describe('normalizeHost / normalizeRoute / scrubError / callerFromUserAgent', () => {
  it('reduces a Host header to a name', () => {
    expect(normalizeHost('Example.COM:443')).toBe('example.com');
    expect(normalizeHost('user:pw@host.local.')).toBe('host.local');
    expect(normalizeHost('[::1]:3000')).toBe('::1');
    expect(normalizeHost('::1')).toBe('::1');
    expect(normalizeHost('twenty_server_1')).toBe('twenty_server_1');
    expect(normalizeHost('a/b')).toBe('');
    expect(normalizeHost('bad host')).toBe('');
  });

  it('keeps template parameters and scrubs concrete values passed as a route', () => {
    expect(normalizeRoute('/users/:userId/orders/{orderId}')).toBe('/users/:userId/orders/{orderId}');
    expect(normalizeRoute('users/[id]/[...rest]')).toBe('/users/[id]/[...rest]');
    expect(normalizeRoute('/(tabs)/settings/[id]')).toBe('/settings/[id]');
    expect(normalizeRoute('/users/:id(\\d+)')).toBe('/users/:id');
    expect(normalizeRoute('/users/:id(.:format)')).toBe('/users/:id');
    expect(normalizeRoute('/users/:id?')).toBe('/users/:id?');
    expect(normalizeRoute('/search?q=abc')).toBe('/search');
    expect(normalizeRoute('/users/12345')).toBe('/users/:id');
    expect(normalizeRoute('/users/8f14e45f-ceea-467e-bd5d-2bfc9b0a1a11')).toBe('/users/:id');
    expect(normalizeRoute('/users/jane@example.com')).toBeUndefined();
    expect(normalizeRoute('GET /users')).toBeUndefined();
    expect(normalizeRoute('https://x.test/users')).toBeUndefined();
    for (const r of ['/a/:b', '/a/*', '/a/[[...c]]']) expect(normalizeRoute(normalizeRoute(r)!)).toBe(normalizeRoute(r));
  });

  it('reduces errors to a code or class name', () => {
    expect(scrubError(Object.assign(new Error('secret message'), { code: 'ECONNREFUSED' }))).toBe('ECONNREFUSED');
    expect(scrubError(new TypeError('boom jane@example.com'))).toBe('TypeError');
    expect(scrubError(new DOMException('x', 'TimeoutError'))).toBe('TimeoutError');
    expect(scrubError('client-aborted')).toBe('client-aborted');
    expect(scrubError('could not reach jane@example.com')).toBe('error');
    expect(scrubError(undefined)).toBeUndefined();
    expect(scrubError(null)).toBeUndefined();
    expect(scrubError(42)).toBe('error');
  });

  it('maps a User-Agent to a sender id', () => {
    expect(callerFromUserAgent('Stripe/1.0 (+https://stripe.com/docs/webhooks)')).toBe('stripe');
    expect(callerFromUserAgent('curl/8.0')).toBe('cli');
    expect(callerFromUserAgent('Mozilla/5.0')).toBe('browser');
    expect(callerFromUserAgent('MyApp/1')).toBeUndefined();
    expect(callerFromUserAgent(undefined)).toBeUndefined();
  });
});

describe('sanitizeObservation', () => {
  const base = { ts: NOW, source: { collector: 'node', service: 'api' }, kind: 'http-out', path: '/v1/x' };
  const ok = (raw: unknown) => {
    const result = sanitizeObservation(raw, { now: NOW });
    if (!result.ok) throw new Error(result.reason);
    return result.value;
  };

  it('drops everything not on the allowlist', () => {
    const value = ok({
      ...base,
      method: 'post',
      headers: { authorization: 'Bearer abc' },
      body: 'card=4242',
      query: 'a=b',
      userAgent: 'x',
      ip: '10.0.0.1',
      attrs: { function: 'sync', email: 'jane@example.com', app: 'jane@example.com', caller: 'nobody', trigger: 'cron', from: '/users/123' },
      source: { collector: 'node', service: 'api', hostname: 'DEV-PC', instance: 'i-1' },
    });
    expect(value).toEqual({
      ts: NOW,
      source: { collector: 'node', service: 'api', instance: 'i-1' },
      kind: 'http-out',
      method: 'POST',
      path: '/v1/x',
      ok: true,
      count: 1,
      attrs: { function: 'sync', trigger: 'cron', from: '/users/:id' },
    });
    expect(JSON.stringify(value)).not.toMatch(/Bearer|4242|jane|DEV-PC|10\.0\.0\.1/);
  });

  it('normalizes an absolute URL path and splits its host', () => {
    const value = ok({ ...base, path: 'https://api.stripe.com/v1/charges/ch_3Nz1AbCdEfGh?expand=1' });
    expect(value).toMatchObject({ scheme: 'https', host: 'api.stripe.com', path: '/v1/charges/:id' });
  });

  it('derives ok from status and error, differently in and out', () => {
    expect(ok({ ...base, status: 404 }).ok).toBe(false);
    expect(ok({ ...base, kind: 'http-in', status: 404 }).ok).toBe(true);
    expect(ok({ ...base, kind: 'http-in', status: 503 }).ok).toBe(false);
    expect(ok({ ...base, error: new Error('x') }).ok).toBe(false);
    expect(ok({ ...base, status: 999 }).status).toBeUndefined();
  });

  it('drops a catch-all route on http traffic so the path survives', () => {
    const value = ok({ ...base, kind: 'http-in', route: '/s/*path', path: '/s/intake/shippo' });
    expect(value.route).toBeUndefined();
    expect(value.path).toBe('/s/intake/shippo');
  });

  it('rejects with a reason', () => {
    const reason = (raw: unknown) => {
      const r = sanitizeObservation(raw, { now: NOW });
      return r.ok ? 'ok' : r.reason;
    };
    expect(reason(null)).toBe('not-an-object');
    expect(reason({ ...base, ts: '2026-12-12 12:00' })).toBe('bad-ts');
    expect(reason({ ...base, ts: '2026-01-01T00:00:00Z' })).toBe('too-old');
    expect(reason({ ...base, ts: '2026-12-12T12:11:00Z' })).toBe('in-future');
    expect(reason({ ...base, kind: 'HTTP' })).toBe('bad-kind');
    expect(reason({ ...base, source: { collector: 'node', service: 'a@b.com' } })).toBe('bad-source');
    expect(reason({ ...base, path: undefined })).toBe('missing-path');
  });

  it('applies clock skew and is idempotent without it', () => {
    const skewed = sanitizeObservation({ ...base, ts: '2026-12-12T11:00:00Z' }, { now: NOW, skewMs: 3_600_000 });
    expect(skewed.ok && skewed.value.ts).toBe(NOW);
    const once = ok({ ...base, path: '/users/john-smith/orders/42?x=1', route: '/users/:id/orders/:order', status: 200, durationMs: 12.6, count: 3 });
    expect(ok(once)).toEqual(once);
  });
});

describe('parseEnvelope', () => {
  it('accepts a minimal envelope and drops invalid optional fields', () => {
    const r = parseEnvelope({ v: 1, events: [], sentAt: 'yesterday', dropped: -1, batchId: 'a b', reporter: { service: 'x' } });
    expect(r).toEqual({ ok: true, envelope: { v: 1, events: [] } });
  });

  it('keeps a valid reporter and caps its interval', () => {
    const r = parseEnvelope({
      v: 1,
      events: [],
      reporter: { collector: 'node', service: 'api', sees: ['http-out', 'BAD'], completeness: 'exact', intervalMs: 3_600_000, startedAt: NOW },
    });
    expect(r.ok && r.envelope.reporter).toEqual({
      collector: 'node',
      service: 'api',
      sees: ['http-out'],
      completeness: 'exact',
      intervalMs: 300_000,
      startedAt: NOW,
    });
  });

  it('refuses other shapes', () => {
    expect(parseEnvelope([]).ok).toBe(false);
    expect(parseEnvelope({ v: 2, events: [] }).ok).toBe(false);
    expect(parseEnvelope({ v: 1 }).ok).toBe(false);
    expect(parseEnvelope({ v: 1, events: new Array(LIVE_LIMITS.maxEventsPerRequest + 1).fill({}) }).ok).toBe(false);
  });
});
