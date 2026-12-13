/**
 * Adversarial matching precision: attribution is right or explicitly unmatched (never guessed), and traffic
 * that could not be placed never turns into "it did not happen".
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { matchOverlay } from '../src/live/match.js';
import { ingestEnvelope } from '../src/live/sources/ingest.js';
import { openLiveStore, resolveWindow } from '../src/live/store.js';
import { liveReportFromStore, liveTestReport } from '../src/live/test.js';
import type { CoverageClaim, LiveConfig, LiveOverlay, LiveTestReport, WireObservation } from '../src/live/types.js';
import type { SystemLink, SystemModel, SystemNode } from '../src/system/types.js';

const NOW = '2026-12-12T12:00:00.000Z';
const FROM = '2026-12-12T11:00:00.000Z';
const MAP_FILE = 'lay.ts';

const node = (id: string, kind: string, name: string, extra: Partial<SystemNode> = {}): SystemNode => ({ id, kind, name, pack: id.split(':')[0]!, ...extra });
const link = (kind: string, from: string, to: string, extra: Partial<SystemLink> = {}): SystemLink => ({
  id: `${kind}|${from}|${to}`,
  kind,
  from,
  to,
  pack: 'http',
  evidence: [{ file: 'apps/x.ts', line: 1, col: 1, text: '' }],
  confidence: 'declared',
  ...extra,
});
/** A live assertion as the map pack declares it. */
const intended = (kind: string, from: string, to: string, attrs: Record<string, string | number | boolean> = {}, line = 1): SystemLink =>
  link(kind, from, to, {
    pack: 'map',
    evidence: [{ file: MAP_FILE, line, col: 1, text: '' }],
    attrs: { intended: true, status: 'confirmed', live: true, ...attrs },
  });

const web = 'compose:service:web';
const api = 'compose:service:api';
const billing = 'compose:service:billing';
const apiOrders = 'http:endpoint:api:POST /orders';
const billingOrders = 'http:endpoint:billing:POST /orders';
const orderById = 'http:endpoint:api:GET /orders/:id';
const orderNew = 'http:endpoint:api:GET /orders/new';
const dupA = 'http:endpoint:api:GET /dup/:a';
const dupB = 'http:endpoint:api:GET /dup/:b';
const checkout = 'http:endpoint:api:POST /api/checkout';
const stripe = 'http:external:stripe';
const stripeEu = 'http:external:stripe-eu';
const stripeFiles = 'http:external:stripe-files';
const acmeOne = 'http:external:acme-one';
const acmeTwo = 'http:external:acme-two';
const envCrm = 'http:env:CRM_URL';
const local7000 = 'http:external:localhost:7000';
const crmA = 'code:app:apps/crm-a';
const crmB = 'code:app:apps/crm-b';
const syncA = 'twenty:function:crm-a/sync';
const syncB = 'twenty:function:crm-b/sync';
const cronA = 'twenty:scheduler:crm-a/sync';
const cronB = 'twenty:scheduler:crm-b/sync';

const endpoint = (id: string, parent: string, method: string, p: string): SystemNode =>
  node(id, 'endpoint', `${method} ${p}`, { parent, file: `apps/${parent.slice(parent.lastIndexOf(':') + 1)}/src/r.ts`, attrs: { method, path: p } });

function model(extraLinks: SystemLink[] = [], extraNodes: SystemNode[] = []): SystemModel {
  const nodes: SystemNode[] = [
    node('compose:system:.', 'system', 'shop', { file: 'docker-compose.yml' }),
    node(web, 'service', 'web', { parent: 'compose:system:.', entity: 'package:apps/web', attrs: { ports: ['3000:3000'] } }),
    node(api, 'service', 'api', { parent: 'compose:system:.', entity: 'package:apps/api', attrs: { ports: ['4000:4000'] } }),
    node(billing, 'service', 'billing', { parent: 'compose:system:.', entity: 'package:apps/billing', attrs: { ports: ['4001:4001'] } }),
    endpoint(apiOrders, api, 'POST', '/orders'),
    endpoint(billingOrders, billing, 'POST', '/orders'),
    endpoint(orderById, api, 'GET', '/orders/:id'),
    endpoint(orderNew, api, 'GET', '/orders/new'),
    endpoint(dupA, api, 'GET', '/dup/:a'),
    endpoint(dupB, api, 'GET', '/dup/:b'),
    endpoint(checkout, api, 'POST', '/api/checkout'),
    node(stripe, 'external', 'Stripe', { attrs: { host: ['api.stripe.com', '*.stripe.com'] } }),
    node(stripeEu, 'external', 'Stripe EU', { attrs: { host: '*.eu.stripe.com' } }),
    node(stripeFiles, 'external', 'Stripe files', { attrs: { host: 'files.stripe.com' } }),
    node(acmeOne, 'external', 'Acme one', { attrs: { host: '*.acme.test' } }),
    node(acmeTwo, 'external', 'Acme two', { attrs: { host: '*.acme.test' } }),
    node(envCrm, 'external', '$CRM_URL', { attrs: { env: 'CRM_URL' }, tags: ['unbound'] }),
    node(local7000, 'external', 'localhost:7000', { attrs: { host: 'localhost' } }),
    node(crmA, 'app', 'crm-a', { file: 'apps/crm-a/package.json' }),
    node(crmB, 'app', 'crm-b', { file: 'apps/crm-b/package.json' }),
    node(syncA, 'function', 'sync', { parent: crmA, attrs: { universalIdentifier: 'uid-a' } }),
    node(syncB, 'function', 'sync', { parent: crmB, attrs: { universalIdentifier: 'uid-b' } }),
    node(cronA, 'scheduler', 'cron a', { parent: crmA }),
    node(cronB, 'scheduler', 'cron b', { parent: crmB }),
    node(`map:file:${MAP_FILE}`, 'config', MAP_FILE, { file: MAP_FILE }),
    ...extraNodes,
  ];
  const links: SystemLink[] = [
    link('http', web, apiOrders),
    link('http', web, billingOrders),
    link('http', web, dupA),
    link('http', web, dupB),
    link('http', api, stripe),
    link('http', api, acmeOne),
    link('http', api, envCrm),
    link('triggers', cronA, syncA, { pack: 'twenty' }),
    link('triggers', cronB, syncB, { pack: 'twenty' }),
    ...extraLinks,
  ];
  // As the scan does it: a confirmed map link merges into the detected link with the same id.
  const merged = new Map<string, SystemLink>();
  for (const l of links) {
    const known = merged.get(l.id);
    merged.set(l.id, known ? { ...known, attrs: { ...known.attrs, ...l.attrs }, evidence: [...l.evidence, ...known.evidence] } : l);
  }
  return { version: 1, generatedAt: NOW, root: '/x', rootName: 'x', packs: [], nodes, links: [...merged.values()], issues: [], styles: { nodes: {}, links: {} } };
}

type E = Omit<Partial<WireObservation>, 'source'> & { kind: string };
const event = (service: string, e: E, collector = 'node'): WireObservation =>
  ({ ts: '2026-12-12T11:55:00.000Z', source: { collector, service, runtime: 'server' }, ...e }) as WireObservation;
const call = (service: string, host: string, port: number, method: string, p: string, extra: Partial<E> = {}): WireObservation =>
  event(service, { kind: 'http-out', method, scheme: 'http', host, port, path: p, status: 200, ...extra });

const watched = (service: string, extra: Partial<CoverageClaim> = {}): CoverageClaim => ({
  collector: 'node',
  service,
  runtime: 'server',
  sees: ['http-in', 'http-out', 'function-run'],
  completeness: 'exact',
  from: FROM,
  to: NOW,
  ...extra,
});
const everyone = [watched('web'), watched('api'), watched('billing'), watched('crm-a'), watched('crm-b')];

interface Run {
  overlay: LiveOverlay;
  report: LiveTestReport;
  silent: string[];
}
async function run(events: WireObservation[], options: { system?: SystemModel; claims?: CoverageClaim[]; config?: LiveConfig } = {}): Promise<Run> {
  const system = options.system ?? model();
  const store = await openLiveStore({ now: () => new Date(NOW) });
  const response = ingestEnvelope(store, { v: 1, events }, { now: NOW, live: false });
  expect(response.rejected, JSON.stringify(response)).toBe(0);
  for (const c of options.claims ?? everyone) store.claim(c);
  const window = resolveWindow('1h', NOW);
  const config = options.config ?? {};
  const overlay = matchOverlay({ system, snapshot: store.snapshot(window), now: NOW, config });
  expect(overlay.totals.observations).toBe(overlay.totals.attributed + overlay.totals.unmatched + overlay.totals.ignored);
  const silent = overlay.issues.filter((i) => i.kind === 'live/silent-link').map((i) => i.message);
  return { overlay, report: liveTestReport(system, overlay, window), silent };
}
const silentBetween = (r: Run, from: string, to: string): boolean => r.silent.some((m) => m.includes(`from "${from}" to "${to}"`));
const results = (r: Run) => r.report.files.flatMap((f) => f.assertions);

describe('attribution is right or explicitly unmatched', () => {
  it('keeps two services that declare the same route apart', async () => {
    const r = await run([call('web', 'api', 4000, 'POST', '/orders')]);
    expect(Object.keys(r.overlay.links)).toEqual([`http|${web}|${apiOrders}`]);
    expect(silentBetween(r, 'web', 'POST /orders')).toBe(true); // the billing one really was quiet
    const other = await run([call('web', 'localhost', 4001, 'POST', '/orders')]);
    expect(Object.keys(other.overlay.links)).toEqual([`http|${web}|${billingOrders}`]);
  });

  it('does not let an unresolved receiver pick one of two equal routes', async () => {
    const r = await run([event('mystery', { kind: 'http-in', method: 'POST', path: '/orders', status: 200 })]);
    expect(r.overlay.links).toEqual({});
    expect(r.overlay.unmatched).toMatchObject([{ reason: 'ambiguous-endpoint', candidates: [apiOrders, billingOrders] }]);
  });

  it('prefers a literal segment, and never matches a placeholder to a literal', async () => {
    const extra = [link('http', web, orderById), link('http', web, orderNew)];
    const literal = await run([call('web', 'api', 4000, 'GET', '/orders/new')], { system: model(extra) });
    expect(Object.keys(literal.overlay.links)).toEqual([`http|${web}|${orderNew}`]);
    const id = await run([call('web', 'api', 4000, 'GET', '/orders/8f14e45f-ceea-467e-bd5d-2bfc9b0a1a11')], { system: model(extra) });
    expect(Object.keys(id.overlay.links)).toEqual([`http|${web}|${orderById}`]);
  });

  it('matches hosts exactly first, then the longest suffix, never the apex', async () => {
    const system = model([link('http', api, stripeEu), link('http', api, stripeFiles)]);
    const hit = async (host: string): Promise<string[]> => Object.keys((await run([call('api', host, 443, 'GET', '/v1/x')], { system })).overlay.links);
    expect(await hit('api.stripe.com')).toEqual([`http|${api}|${stripe}`]);
    expect(await hit('files.stripe.com')).toEqual([`http|${api}|${stripeFiles}`]);
    expect(await hit('a.eu.stripe.com')).toEqual([`http|${api}|${stripeEu}`]);
    expect(await hit('stripe.com')).toEqual([]);
    expect(await hit('notstripe.com')).toEqual([]);
  });

  it('does not attribute another local port to a "localhost:<port>" external', async () => {
    const system = model([link('http', api, local7000)]);
    const right = await run([call('api', 'localhost', 7000, 'GET', '/x')], { system });
    expect(Object.keys(right.overlay.links)).toEqual([`http|${api}|${local7000}`]);
    const wrong = await run([call('api', 'localhost', 9999, 'GET', '/x')], { system });
    expect(wrong.overlay.links).toEqual({});
    expect(wrong.overlay.liveOnly).toMatchObject([{ from: api, to: 'live:external:localhost' }]);
  });

  it('keeps same-named functions of two apps apart, and says so when it cannot', async () => {
    const run_ = (attrs: WireObservation['attrs'], service = 'twenty') => run([event(service, { kind: 'function-run', attrs })]);
    const byId = await run_({ functionId: 'uid-b', trigger: 'cron' });
    expect(Object.keys(byId.overlay.links)).toEqual([`triggers|${cronB}|${syncB}`]);
    const byApp = await run_({ function: 'sync', app: 'crm-a', trigger: 'cron' });
    expect(Object.keys(byApp.overlay.links)).toEqual([`triggers|${cronA}|${syncA}`]);
    const unknownApp = await run_({ function: 'sync', trigger: 'cron' });
    expect(unknownApp.overlay.links).toEqual({});
    expect(unknownApp.overlay.unmatched).toMatchObject([{ reason: 'unknown-function' }]);
  });
});

describe('traffic that could not be placed never becomes silence', () => {
  const assertAll = [
    intended('http', web, dupA, {}, 1),
    intended('http', web, dupB, {}, 2),
    intended('http', api, acmeOne, {}, 3),
    intended('http', api, envCrm, {}, 4),
    intended('triggers', cronA, syncA, {}, 5),
  ];
  const system = model(assertAll);
  const status = (r: Run, line: number) => results(r).find((a) => a.line === line)!.status;

  it('still reports silence when nothing at all was seen', async () => {
    const r = await run([], { system });
    for (const line of [1, 2, 3, 4, 5]) expect(status(r, line), `line ${line}`).toBe('fail');
    expect(silentBetween(r, 'web', 'GET /dup/:a')).toBe(true);
    expect(silentBetween(r, 'api', '$CRM_URL')).toBe(true);
  });

  it('ambiguous endpoint: neither candidate is silent or failed', async () => {
    const r = await run([call('web', 'api', 4000, 'GET', '/dup/x')], { system });
    expect(r.overlay.unmatched).toMatchObject([{ reason: 'ambiguous-endpoint' }]);
    expect(silentBetween(r, 'web', 'GET /dup/:a')).toBe(false);
    expect(silentBetween(r, 'web', 'GET /dup/:b')).toBe(false);
    expect(status(r, 1)).toBe('unobservable');
    expect(status(r, 2)).toBe('unobservable');
    expect(status(r, 3)).toBe('fail'); // unrelated assertions are still judged
  });

  it('ambiguous external: neither candidate is silent or failed', async () => {
    const r = await run([call('api', 'x.acme.test', 443, 'GET', '/v1')], { system });
    expect(r.overlay.unmatched).toMatchObject([{ reason: 'ambiguous-external' }]);
    expect(silentBetween(r, 'api', 'Acme one')).toBe(false);
    expect(status(r, 3)).toBe('unobservable');
    expect(status(r, 1)).toBe('fail');
  });

  it('a destination lay cannot recognise (unbound env URL) is not proven silent while calls go unexplained', async () => {
    const r = await run([call('api', 'crm.internal.example', 443, 'POST', '/rest/people')], { system });
    expect(r.overlay.liveOnly).toMatchObject([{ from: api, to: 'live:external:crm.internal.example' }]);
    expect(silentBetween(r, 'api', '$CRM_URL')).toBe(false);
    expect(status(r, 4)).toBe('unobservable');
  });

  it('and once the host is mapped, as the message suggests, the link is credited and nothing is in doubt', async () => {
    const config: LiveConfig = { hosts: { 'crm.internal.example': envCrm } };
    const r = await run([call('api', 'crm.internal.example', 443, 'POST', '/rest/people')], { system, config });
    expect(r.overlay.links[`http|${api}|${envCrm}`]).toMatchObject({ count: 1, basis: 'direct' });
    expect(status(r, 4)).toBe('pass');
    expect(r.overlay.coverage.links[`http|${api}|${stripe}`]!.level).toBe('exact');
  });

  it('a call to an unmapped public name with a declared path does not fail the endpoint link', async () => {
    const r = await run([call('web', 'shop.example.com', 443, 'GET', '/dup/zzz')], { system });
    expect(silentBetween(r, 'web', 'GET /dup/:a')).toBe(false);
    expect(status(r, 1)).toBe('unobservable');
    expect(status(r, 3)).toBe('fail');
  });

  it('a run whose app is unknown does not fail the same-named functions', async () => {
    const r = await run([event('twenty', { kind: 'function-run', attrs: { function: 'sync', trigger: 'cron' } })], { system });
    expect(status(r, 5)).toBe('unobservable');
  });
});

describe('a part of a process that lay cannot tell apart', () => {
  it('a flow step from an endpoint is not failed when its service made the call', async () => {
    const system = model();
    system.nodes.push(node(`map:file:${MAP_FILE}.flows`, 'config', 'flows', {
      attrs: { liveFlows: [JSON.stringify({ name: 'checkout', file: MAP_FILE, line: 9, steps: [web, checkout, stripe] })] },
    }));
    system.links.push(link('http', web, checkout));
    const r = await run(
      [call('web', 'api', 4000, 'POST', '/api/checkout'), call('api', 'api.stripe.com', 443, 'POST', '/v1/charges')],
      { system },
    );
    const flow = results(r).find((a) => a.type === 'flow')!;
    expect(flow.status, flow.message).toBe('unobservable');
  });

  it('an app inside a service is not failed for traffic the service was seen making', async () => {
    const app = 'code:app:apps/api';
    const system = model([intended('http', app, stripe)], [node(app, 'app', '@shop/api', { file: 'apps/api/package.json' })]);
    const r = await run([call('api', 'api.stripe.com', 443, 'POST', '/v1/charges')], { system });
    const result = results(r)[0]!;
    expect(result.status, result.message).toBe('unobservable');
  });
});

describe('determinism and storage', () => {
  const tied = [
    call('web', 'api', 4000, 'GET', '/nowhere', { traceId: 'a'.repeat(32), status: 200 }),
    call('web', 'api', 4000, 'GET', '/nowhere', { traceId: 'b'.repeat(32), status: 500 }),
    call('web', 'api', 4000, 'POST', '/orders', { traceId: 'c'.repeat(32), durationMs: 12 }),
    call('api', 'api.stripe.com', 443, 'POST', '/v1/charges', { traceId: 'c'.repeat(32), durationMs: 40 }),
    event('crm-a', { kind: 'function-run', attrs: { functionId: 'uid-a', trigger: 'cron' } }),
  ];

  it('gives byte-identical overlays whatever order equal observations arrived in', async () => {
    const forward = await run(tied);
    const backward = await run([...tied].reverse(), { claims: [...everyone].reverse() });
    const strip = (o: LiveOverlay): string => JSON.stringify({ ...o, revision: 0 });
    expect(strip(backward.overlay)).toBe(strip(forward.overlay));
    expect(JSON.stringify(backward.report)).toBe(JSON.stringify(forward.report));
  });

  const dirs: string[] = [];
  afterAll(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });

  it('reads the same overlay back after a restart, and still knows the batches it has seen', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lay-precision-'));
    dirs.push(dir);
    const clock = () => new Date(NOW);
    const system = model([intended('http', api, stripe)]);
    const window = resolveWindow('1h', NOW);
    const overlayOf = (snapshot: ReturnType<Awaited<ReturnType<typeof openLiveStore>>['snapshot']>) =>
      JSON.stringify({ ...matchOverlay({ system, snapshot, now: NOW }), revision: 0 });

    const first = await openLiveStore({ dir, now: clock });
    ingestEnvelope(first, { v: 1, batchId: 'batch-1', events: tied }, { now: NOW, live: false });
    for (const c of everyone) first.claim(c);
    const before = overlayOf(first.snapshot(window));
    const report = JSON.stringify(liveReportFromStore(system, first, { now: NOW }));
    await first.close();

    const second = await openLiveStore({ dir, now: clock });
    expect(overlayOf(second.snapshot(window))).toBe(before);
    expect(JSON.stringify(liveReportFromStore(system, second, { now: NOW }))).toBe(report);
    expect(ingestEnvelope(second, { v: 1, batchId: 'batch-1', events: tied }, { now: NOW, live: false })).toMatchObject({ accepted: 0, duplicates: tied.length });
    await second.close();
  });
});

describe('window edges', () => {
  // The contract counts whole minute buckets from floor(from): traffic just before "from", in the same
  // minute, is included. Pinned here so that a change to it is a deliberate one.
  it('counts whole minute buckets from floor(from) up to, not including, to', async () => {
    const store = await openLiveStore({ now: () => new Date(NOW) });
    ingestEnvelope(store, { v: 1, events: [call('api', 'api.stripe.com', 443, 'POST', '/v1/charges', { ts: '2026-12-12T11:00:10.000Z' })] }, { now: NOW, live: false });
    const buckets = (from: string): number => store.snapshot(resolveWindow(`${from}..2026-12-12T12:00:00.000Z`, NOW)).buckets.length;
    expect(buckets('2026-12-12T11:00:40.000Z')).toBe(1);
    expect(buckets('2026-12-12T11:01:00.000Z')).toBe(0);
  });
});

describe('a link to a service as a whole', () => {
  // The http pack draws these when it knows the server but not the route.
  const whole = `http|${web}|${api}`;
  const system = model([link('http', web, api), intended('http', web, api)]);

  it('is used by a call that reaches one of the service endpoints', async () => {
    const r = await run([call('web', 'api', 4000, 'POST', '/orders')], { system });
    expect(r.overlay.links[whole]).toMatchObject({ count: 1, basis: 'derived' });
    expect(silentBetween(r, 'web', 'api')).toBe(false);
    expect(r.overlay.issues.filter((i) => i.kind === 'live/unmodeled-connection')).toEqual([]);
    expect(results(r)[0]!.status).toBe('pass');
  });
});

describe('what arrived without saying where from', () => {
  const sender = (id: string, name: string, host: string): SystemNode => node(id, 'external', name, { attrs: { host } });
  const hook = 'http:endpoint:api:POST /hooks/pay';
  const github = 'http:external:github';
  const paddle = 'http:external:paddle';
  const system = model(
    [link('webhook', github, hook), link('webhook', paddle, hook), intended('webhook', paddle, hook)],
    [endpoint(hook, api, 'POST', '/hooks/pay'), sender(github, 'GitHub', 'api.github.com'), sender(paddle, 'Paddle', 'api.paddle.com')],
  );
  const arrival = event('api', { kind: 'http-in', method: 'POST', path: '/hooks/pay', status: 200 });

  it('does not fail either sender of a webhook with two of them', async () => {
    const r = await run([arrival], { system });
    expect(silentBetween(r, 'GitHub', 'POST /hooks/pay')).toBe(false);
    expect(silentBetween(r, 'Paddle', 'POST /hooks/pay')).toBe(false);
    expect(results(r)[0]!.status).toBe('unobservable');
  });

  it('does not fail either trigger of a function whose run does not say what started it', async () => {
    const second = 'twenty:scheduler:crm-a/nightly';
    const both = model([link('triggers', second, syncA, { pack: 'twenty' }), intended('triggers', cronA, syncA)], [node(second, 'scheduler', 'nightly', { parent: crmA })]);
    const r = await run([event('crm-a', { kind: 'function-run', attrs: { functionId: 'uid-a' } })], { system: both });
    expect(silentBetween(r, 'nightly', 'sync')).toBe(false);
    expect(results(r)[0]!.status).toBe('unobservable');
  });
});

describe('doubt stays where the traffic could have been', () => {
  const system = model([intended('http', api, stripe, {}, 1), intended('http', web, dupA, {}, 2)]);

  it('leaves links with a known address, and other callers, provably silent', async () => {
    const r = await run([call('web', 'telemetry.example.com', 443, 'POST', '/v1/t')], { system });
    expect(results(r).map((a) => a.status)).toEqual(['fail', 'fail']);
    expect(silentBetween(r, 'api', 'Stripe')).toBe(true);
    expect(silentBetween(r, 'api', '$CRM_URL')).toBe(true);
  });

  it('withdraws node coverage from endpoints a request may have reached', async () => {
    const r = await run([call('web', 'api', 4000, 'GET', '/dup/x')], { system });
    expect(r.overlay.coverage.nodes[dupA]!.inbound).toMatchObject({ level: 'partial', exact: [] });
    expect(r.overlay.coverage.nodes[orderById]!.inbound.level).toBe('exact');
  });
});
