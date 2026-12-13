import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchOverlay, matchPathPattern } from '../src/live/match.js';
import { ingestEnvelope } from '../src/live/sources/ingest.js';
import { openLiveStore, resolveWindow } from '../src/live/store.js';
import { formatLiveTestReport, liveReportFromStore, liveTestReport } from '../src/live/test.js';
import type { CoverageClaim, IngestEnvelope, LiveConfig, LiveOverlay, LiveTestOptions, WireObservation } from '../src/live/types.js';
import type { SystemModel } from '../src/system/types.js';

const NOW = '2026-12-12T12:00:00.000Z';
const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/live/${name}`, import.meta.url), 'utf8')) as T;
const system = fixture<SystemModel>('system.json');
const base = fixture<IngestEnvelope>('observations.json');

const web = 'compose:service:web';
const api = 'compose:service:api';
const create = 'http:endpoint:api:POST /orders';
const read = 'http:endpoint:api:GET /orders/:id';
const hook = 'http:endpoint:api:POST /webhooks/stripe';
const sync = 'twenty:endpoint:crm:POST /orders-sync';
const fnSync = 'twenty:function:sync-orders';
const linkId = (kind: string, from: string, to: string): string => `${kind}|${from}|${to}`;

type Partialish = Omit<Partial<WireObservation>, 'source'> & { kind: string };
function event(service: string, o: Partialish, collector = 'node'): WireObservation {
  return { ts: '2026-12-12T11:55:00.000Z', source: { collector, service, runtime: 'server' }, ...o } as WireObservation;
}

async function run(events: WireObservation[], options: { config?: LiveConfig; claims?: CoverageClaim[] } = {}) {
  const store = await openLiveStore({ now: () => new Date(NOW) });
  const response = ingestEnvelope(store, { v: 1, events }, { now: NOW, live: false, ...(options.config ? { config: options.config } : {}) });
  expect(response.rejected, JSON.stringify(response)).toBe(0);
  for (const c of options.claims ?? []) store.claim(c);
  const window = resolveWindow('1h', NOW);
  const overlay = matchOverlay({ system, snapshot: store.snapshot(window), now: NOW, ...(options.config ? { config: options.config } : {}) });
  expect(overlay.totals.observations).toBe(overlay.totals.attributed + overlay.totals.unmatched + overlay.totals.ignored);
  return { store, overlay, window };
}

/** A process watched exactly for the whole window. */
const watched = (service: string, extra: Partial<CoverageClaim> = {}): CoverageClaim => ({
  collector: 'node',
  service,
  runtime: 'server',
  sees: ['http-in', 'http-out', 'function-run', 'data-write'],
  completeness: 'exact',
  from: '2026-12-12T11:00:00.000Z',
  to: NOW,
  ...extra,
});

const report = async (events: WireObservation[], claims: CoverageClaim[] = [], options: LiveTestOptions = {}) => {
  const { overlay, window } = await run(events, { claims });
  return liveTestReport(system, overlay, window, options);
};
const assertion = (r: ReturnType<typeof liveTestReport>, label: string) => {
  const found = r.files.flatMap((f) => f.assertions).find((a) => a.label.startsWith(label));
  expect(found, label).toBeDefined();
  return found!;
};
const reasons = (overlay: LiveOverlay) => overlay.unmatched.map((u) => u.reason);

describe('matchPathPattern', () => {
  const ok = (pattern: string, path: string) => matchPathPattern(pattern, path)?.score;
  it('handles every declared syntax', () => {
    expect(ok('/a/:id/b', '/a/:id/b')).toEqual([2, 1, 2]);
    expect(ok('/a/[slug]', '/a/hello')).toEqual([2, 1]);
    expect(ok('/a/{x}', '/a/1')).toEqual([2, 1]);
    expect(ok('/a/:x?', '/a')).toEqual([2]);
    expect(ok('/a/[[x]]', '/a/b')).toEqual([2, 1]);
    expect(ok('/a/*', '/a/b/c')).toEqual([2, 0, 0]);
    expect(ok('/a/[...rest]', '/a')).toBeUndefined();
    expect(ok('/a/[[...rest]]', '/a')).toEqual([2]);
    expect(ok('/a/:rest*', '/a/b')).toEqual([2, 0]);
    expect(ok('/a/*path', '/a/b')).toEqual([2, 0]);
    expect(ok('/a/:id.json', '/a/:id.json')).toEqual([2, 1]);
  });
  it('never lets a normalization placeholder match a literal', () => {
    expect(ok('/a/:id', '/a/:id')).toEqual([2, 1]);
    expect(matchPathPattern('/a/new', '/a/:id')).toBeNull();
    expect(matchPathPattern('/a/b', '/a/b/c')).toBeNull();
  });
});

describe('matchOverlay', () => {
  it('attributes a request chain to static links without adding caller and callee', async () => {
    const { overlay } = await run(base.events);
    const call = overlay.links[linkId('http', web, create)]!;
    expect(call).toMatchObject({ basis: 'direct', count: 1, errors: 0, sources: ['node'], services: ['web'], p95Ms: 50, statuses: { '201': 1 } });
    expect(call.traces).toEqual(['4bf92f3577b34da6a3ce929d0e0e4736']);
    expect(overlay.links[linkId('http', web, read)]!.count).toBe(1);
    expect(overlay.links[linkId('http', api, 'external:stripe')]!.count).toBe(1);
    expect(overlay.links[linkId('webhook', 'external:stripe', hook)]).toMatchObject({ basis: 'direct', count: 1 });
    expect(overlay.links[linkId('connects', api, 'compose:datastore:db')]).toMatchObject({ count: 0, connects: 1 });
    expect(overlay.links[linkId('connects', web, api)]).toMatchObject({ basis: 'derived', count: 2 });
    expect(overlay.nodes[create]).toMatchObject({ invocations: 1 });
    expect(overlay.liveOnly).toEqual([]);
    expect(overlay.unmatched).toEqual([]);
    expect(overlay.totals).toEqual({ observations: 6, attributed: 6, unmatched: 0, ignored: 0 });
  });

  it('prefers a literal over a parameter and reports ties instead of picking', async () => {
    const { overlay } = await run([
      event('api', { kind: 'http-in', method: 'GET', path: '/orders/new', status: 200 }),
      event('api', { kind: 'http-in', method: 'GET', path: '/dup/xyz', status: 200 }),
    ]);
    expect(overlay.nodes['http:endpoint:api:GET /orders/new']!.invocations).toBe(1);
    expect(overlay.nodes[read]).toBeUndefined();
    expect(overlay.unmatched).toHaveLength(1);
    expect(overlay.unmatched[0]).toMatchObject({ reason: 'ambiguous-endpoint', candidates: ['http:endpoint:api:GET /dup/:a', 'http:endpoint:api:GET /dup/:b'] });
    expect(overlay.liveOnly).toEqual([]);
  });

  it('keeps an unknown endpoint visible without guessing a link', async () => {
    const { overlay } = await run([
      event('api', { kind: 'http-in', method: 'DELETE', path: '/orders', status: 200 }),
      event('api', { kind: 'http-in', method: 'GET', path: '/wp-login.php', status: 404 }),
    ]);
    expect(reasons(overlay)).toEqual(['unknown-endpoint', 'unknown-endpoint']);
    expect(overlay.liveOnly.map((l) => [l.from, l.to])).toEqual([['live:external:unknown-caller', 'live:endpoint:api DELETE /orders']]);
    expect(overlay.links).toEqual({});
    expect(overlay.issues.map((i) => i.kind)).toEqual(['live/unknown-endpoint']);
    expect(overlay.issues[0]!.target).toBe('DELETE /orders');
  });

  it('synthesizes what the model does not know and raises it', async () => {
    const { overlay } = await run([
      event('api', { kind: 'http-out', method: 'GET', scheme: 'https', host: 'mystery.example.net', path: '/x', status: 200 }),
      event('worker', { kind: 'http-out', method: 'POST', scheme: 'http', host: 'api', path: '/orders', status: 201 }),
    ]);
    expect(overlay.liveOnly.map((l) => l.id)).toEqual([
      `live|http|${api}|live:external:mystery.example.net`,
      `live|http|live:service:worker|${create}`,
    ]);
    expect(overlay.liveNodes.map((n) => n.id)).toEqual(['live:external:mystery.example.net', 'live:service:worker']);
    expect(overlay.issues.map((i) => i.kind)).toEqual(['live/unmodeled-connection', 'live/unmodeled-connection']);
  });

  it('records two externals sharing a host pattern as ambiguous', async () => {
    const { overlay } = await run([event('api', { kind: 'http-out', method: 'GET', scheme: 'https', host: 'img.cdn.example.com', path: '/a', status: 200 })]);
    expect(overlay.unmatched[0]).toMatchObject({ reason: 'ambiguous-external', candidates: ['external:cdn-a', 'external:cdn-b'] });
    expect(overlay.liveOnly).toEqual([]);
  });

  it('resolves loopback ports, configured hosts and configured service names', async () => {
    const config: LiveConfig = { hosts: { 'shop.example.org': 'api' }, services: { '@acme/storefront': 'web' } };
    const { overlay } = await run(
      [
        event('@acme/storefront', { kind: 'http-out', method: 'POST', scheme: 'http', host: 'localhost', port: 4000, path: '/orders', status: 201 }),
        event('@acme/storefront', { kind: 'http-out', method: 'GET', scheme: 'https', host: 'shop.example.org', path: '/orders/:id', status: 200 }),
      ],
      { config },
    );
    expect(overlay.links[linkId('http', web, create)]!.count).toBe(1);
    expect(overlay.links[linkId('http', web, read)]!.count).toBe(1);
  });

  it('matches a package-scoped reporter name by nothing but config', async () => {
    const { overlay } = await run([event('@acme/storefront', { kind: 'http-out', method: 'POST', scheme: 'http', host: 'api', path: '/orders', status: 201 })]);
    expect(overlay.links[linkId('http', web, create)]).toBeUndefined();
    expect(overlay.liveOnly[0]!.from).toBe('live:service:@acme/storefront');
  });

  it('does not mark a handler for requests rejected before it ran', async () => {
    const serverRequest = (status: number) => event('twenty-server', { kind: 'http-in', method: 'POST', path: '/s/orders-sync', status });
    const { overlay } = await run([serverRequest(200), serverRequest(401), serverRequest(429)]);
    expect(overlay.nodes[sync]!.invocations).toBe(3);
    expect(overlay.links[linkId('triggers', sync, fnSync)]).toMatchObject({ basis: 'direct', count: 1 });
  });

  it('matches function runs by id or name and picks the trigger link', async () => {
    const runOf = (attrs: WireObservation['attrs']) => event('crm-app', { kind: 'function-run', attrs: attrs!, ok: true }, 'twenty');
    const { overlay } = await run([
      runOf({ functionId: 'aaaaaaaa-0000-4000-8000-000000000001', trigger: 'cron' }),
      runOf({ function: 'sync-orders' }),
      runOf({ function: 'on-person' }),
      runOf({ function: 'missing' }),
    ]);
    expect(overlay.links[linkId('triggers', 'twenty:scheduler:sync', fnSync)]).toMatchObject({ basis: 'direct', count: 1 });
    expect(overlay.links[linkId('triggers', sync, fnSync)]).toBeUndefined();
    expect(overlay.links[linkId('triggers', 'twenty:object:person', 'twenty:function:on-person')]).toMatchObject({ basis: 'derived', count: 1 });
    expect(overlay.nodes[fnSync]!.invocations).toBe(2);
    expect(reasons(overlay)).toEqual(['unknown-function']);
  });

  it('matches screens and navigation, and data writes', async () => {
    const { overlay } = await run([
      event('mobile', { kind: 'navigation', route: '/orders/[id]', attrs: { from: '/' } }, 'web'),
      event('mobile', { kind: 'navigation', route: '/nowhere' }, 'web'),
      event('crm-app', { kind: 'data-write', attrs: { object: 'Person' } }, 'twenty'),
      event('crm-app', { kind: 'data-read', attrs: { object: 'person' } }, 'twenty'),
    ]);
    expect(overlay.links[linkId('navigates', 'expo:screen:apps/mobile:/', 'expo:screen:apps/mobile:/orders/[id]')]).toMatchObject({ basis: 'direct', count: 1 });
    expect(overlay.links[linkId('writes', fnSync, 'twenty:object:person')]!.count).toBe(1);
    expect(overlay.liveOnly.map((l) => l.id)).toEqual(['live|reads|code:app:apps/crm|twenty:object:person']);
    expect(reasons(overlay)).toEqual(['unknown-screen']);
  });

  it('is deterministic whatever the arrival order', async () => {
    const a = await run(base.events);
    const b = await run([...base.events].reverse());
    expect(JSON.stringify({ ...a.overlay, revision: 0 })).toBe(JSON.stringify({ ...b.overlay, revision: 0 }));
  });

  it('claims exact coverage only where a source watched', async () => {
    const { overlay } = await run([], { claims: [watched('api')] });
    const coverage = overlay.coverage.links;
    expect(coverage[linkId('http', api, 'external:shippo')]!.level).toBe('exact');
    expect(coverage[linkId('http', web, create)]!.level).not.toBe('exact');
    expect(overlay.coverage.nodes[create]!.inbound.level).toBe('exact');
    // A declared literal that normalization would rewrite can never be proven unused.
    expect(overlay.coverage.nodes['http:endpoint:api:POST /users/password']!.inbound).toMatchObject({
      level: 'partial',
      why: 'declared path is altered by normalization',
    });
    // Including the webhook that never arrived at the watched server.
    expect(overlay.issues.filter((i) => i.kind === 'live/silent-link').map((i) => i.target).sort()).toEqual(['POST /webhooks/stripe', 'Shippo', 'Stripe']);
  });

  it('never calls a link silent from partial coverage', async () => {
    for (const claim of [watched('api', { completeness: 'lower-bound' }), watched('api', { from: '2026-12-12T11:30:00.000Z' })]) {
      const { overlay } = await run([], { claims: [claim] });
      expect(overlay.issues.filter((i) => i.kind === 'live/silent-link')).toEqual([]);
    }
  });

  it('lets a public proxy prove silence only for outside senders', async () => {
    const { overlay } = await run([], { claims: [watched('api', { externalOnly: true, collector: 'log' })] });
    expect(overlay.issues.filter((i) => i.kind === 'live/silent-link').map((i) => i.target)).toEqual(['POST /webhooks/stripe']);
  });

  it('warns about a high error rate', async () => {
    const { overlay } = await run(
      [500, 500, 200, 200].map((status) => event('api', { kind: 'http-out', method: 'POST', scheme: 'https', host: 'api.stripe.com', path: '/v1/charges', status })),
      { config: { errorRate: { minCount: 4 } } },
    );
    expect(overlay.issues.map((i) => [i.kind, i.severity])).toEqual([['live/error-rate', 'warn']]);
    expect(overlay.issues[0]).toMatchObject({ file: 'apps/api/src/pay.ts', line: 4, node: api, id: 'live/error-rate|apps/api/src/pay.ts|Stripe|0' });
  });

  it('honours config.ignore', async () => {
    const { overlay } = await run(base.events, { config: { ignore: { services: ['web'] } } });
    expect(overlay.links[linkId('http', web, create)]).toBeUndefined();
  });
});

describe('liveTestReport', () => {
  it('passes what was seen, and fails only what was watched and silent', async () => {
    const r = await report(base.events, [watched('api'), watched('web')]);
    expect(assertion(r, 'web -> POST /orders')).toMatchObject({ status: 'pass', observed: 1, file: 'lay.ts', line: 3, within: '1h' });
    expect(assertion(r, 'api -> Shippo')).toMatchObject({ status: 'fail', observed: 0 });
    // "reaches": web called api and api called Stripe.
    expect(assertion(r, 'web -> Stripe')).toMatchObject({ status: 'pass', basis: 'derived' });
    expect(assertion(r, 'web -> Stripe').message).toContain('several hops');
    // a pass that rests on inference says so
    expect(assertion(r, 'web -> Stripe').message).toContain('inferred, not identified');
    expect(assertion(r, 'web -> POST /orders').message).not.toContain('inferred');
    expect(assertion(r, 'flow "checkout"')).toMatchObject({ status: 'pass', correlated: true });
    expect(r).toMatchObject({ passed: 3, failed: 1, ok: false });
    const text = formatLiveTestReport(r);
    expect(text).toContain('lay.ts');
    expect(text).toContain('3 passed, 1 failed, 0 unobservable, 0 skipped');
  });

  it('fails a watched route that carried nothing', async () => {
    const r = await report([], [watched('api'), watched('web')]);
    expect(r).toMatchObject({ passed: 0, failed: 4, unobservable: 0 });
    expect(assertion(r, 'web -> Stripe').status).toBe('fail');
    expect(assertion(r, 'flow "checkout"').status).toBe('fail');
  });

  it('is unobservable, not failed, without proof of absence', async () => {
    const none = await report([]);
    expect(none.failed).toBe(0);
    expect(none.unobservable).toBe(4);
    expect(none.ok).toBe(true);
    expect((await report([], [], { requireObservable: true })).ok).toBe(false);
    const lower = await report([], [watched('api', { completeness: 'lower-bound' }), watched('web', { completeness: 'errors-only' })]);
    expect(lower.failed).toBe(0);
    expect(assertion(lower, 'api -> Shippo').message).toContain('lower-bound');
  });

  it('lets a lower-bound source pass an assertion', async () => {
    const r = await report(
      [event('api', { kind: 'http-out', method: 'GET', scheme: 'https', host: 'api.goshippo.com', path: '/x', status: 200 })],
      [watched('api', { completeness: 'lower-bound' })],
    );
    expect(assertion(r, 'api -> Shippo').status).toBe('pass');
  });

  it('does not take connections or (with strict) inferred traffic as proof', async () => {
    const connect = await report([event('api', { kind: 'connect', host: 'api.goshippo.com', port: 443 })], [watched('api')]);
    expect(assertion(connect, 'api -> Shippo')).toMatchObject({ status: 'unobservable' });
    const strict = await report(base.events, [watched('api'), watched('web')], { strict: true });
    expect(assertion(strict, 'web -> Stripe').status).toBe('unobservable');
    expect(assertion(strict, 'web -> POST /orders').status).toBe('pass');
  });

  it('skips optional links without traffic and reports requireObservable', async () => {
    const optional: SystemModel = {
      ...system,
      links: system.links.map((l) => (l.to === 'external:shippo' ? { ...l, attrs: { ...l.attrs, optional: true } } : l)),
    };
    const { overlay, window } = await run([], { claims: [watched('api')] });
    expect(assertion(liveTestReport(optional, overlay, window), 'api -> Shippo').status).toBe('skip');
  });

  it('asserts every intended link with all', async () => {
    const r = await report(base.events, [], { all: true });
    expect(r.files.flatMap((f) => f.assertions)).toHaveLength(4);
  });

  it('judges each assertion over its own period when no window is given', async () => {
    const { store } = await run(base.events, { claims: [watched('api'), watched('web')] });
    const r = liveReportFromStore(system, store, { now: NOW });
    expect(assertion(r, 'web -> POST /orders').status).toBe('pass');
    expect(r.window.label).toBe('1h');
  });
});
