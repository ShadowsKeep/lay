/**
 * The live layer end to end: two real Node services with the preload (shop-a calls shop-b, shop-b calls a
 * local stand-in for api.stripe.com and one address nobody modelled), a real ingest listener, and a
 * hand-written System model with a link that never fires. Only 127.0.0.1 is used.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, get, type Server } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startLiveListener } from '../src/live/http.js';
import { matchOverlay } from '../src/live/match.js';
import { openLiveStore, resolveWindow } from '../src/live/store.js';
import { liveReportFromStore } from '../src/live/test.js';
import type { LiveOverlay, LiveSnapshot, LiveStore, LiveTestReport } from '../src/live/types.js';
import type { SystemLink, SystemModel, SystemNode } from '../src/system/types.js';

const REGISTER = pathToFileURL(fileURLToPath(new URL('../packages/lay-map/runtime/register.mjs', import.meta.url))).href;

const A = 'compose:service:shop-a';
const B = 'compose:service:shop-b';
const WORKER = 'compose:service:worker';
const CHARGE = 'http:endpoint:shop-b:POST /charge';
const STRIPE = 'http:external:stripe';
const INTERCOM = 'http:external:intercom';
const RESEND = 'live:external:api.resend.com';

function system(): SystemModel {
  const node = (id: string, kind: string, name: string, extra: Partial<SystemNode> = {}): SystemNode => ({ id, kind, name, pack: id.split(':')[0]!, ...extra });
  const link = (from: string, to: string, map = false, line = 1): SystemLink => ({
    id: `http|${from}|${to}`,
    kind: 'http',
    from,
    to,
    pack: map ? 'map' : 'http',
    evidence: [{ file: map ? 'lay.ts' : 'src/server.js', line, col: 1, text: '' }],
    confidence: 'declared',
    ...(map ? { attrs: { intended: true, status: 'confirmed', live: true } } : {}),
  });
  // As the scan does it: a confirmed map link merges into the detected link.
  const declared = (from: string, to: string, line: number): SystemLink => ({
    ...link(from, to),
    evidence: [{ file: 'lay.ts', line, col: 1, text: '' }, ...link(from, to).evidence],
    attrs: { intended: true, status: 'confirmed', live: true },
  });
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    root: '/shop',
    rootName: 'shop',
    packs: [],
    issues: [],
    styles: { nodes: {}, links: {} },
    nodes: [
      node('compose:system:.', 'system', 'shop'),
      node(A, 'service', 'shop-a', { parent: 'compose:system:.' }),
      node(B, 'service', 'shop-b', { parent: 'compose:system:.' }),
      node(WORKER, 'service', 'worker', { parent: 'compose:system:.' }),
      node('http:endpoint:shop-a:GET /checkout', 'endpoint', 'GET /checkout', { parent: A, attrs: { method: 'GET', path: '/checkout' } }),
      node(CHARGE, 'endpoint', 'POST /charge', { parent: B, attrs: { method: 'POST', path: '/charge' } }),
      node(STRIPE, 'external', 'Stripe', { attrs: { host: ['api.stripe.com', '*.stripe.com'] } }),
      node(INTERCOM, 'external', 'Intercom', { attrs: { host: 'api.intercom.io' } }),
      node('map:file:lay.ts', 'config', 'lay.ts', {
        file: 'lay.ts',
        attrs: { liveFlows: [JSON.stringify({ name: 'checkout', file: 'lay.ts', line: 9, steps: [A, B, STRIPE] })] },
      }),
    ],
    links: [
      link(A, CHARGE),
      declared(B, STRIPE, 2),
      declared(B, INTERCOM, 3),
      declared(WORKER, STRIPE, 4),
      link(A, B, true, 1), // only in lay.ts: the scan found the call to the endpoint, not this line
    ],
  };
}

/** Read stdin so the test can ask for a clean shutdown (a killed process on Windows flushes nothing). */
const SHUTDOWN = `process.stdin.on('end', () => server.close()).resume();`;
const LISTEN = `server.listen(0, '127.0.0.1', () => console.log('PORT ' + server.address().port));`;

const SHOP_B = `
const http = require('node:http');
const lookup = (_host, options, done) =>
  options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4);
const call = (host, path) => new Promise((resolve, reject) => {
  const port = Number(process.env.STAND_IN_PORT);
  const request = http.request({ host, port, path, method: 'POST', agent: false, lookup }, (response) => {
    response.resume().on('end', resolve);
  });
  request.on('error', reject);
  request.end('card=never-recorded-body');
});
const server = http.createServer(async (request, response) => {
  request.resume();
  await call('api.stripe.com', '/v1/charges?key=never-recorded-query');
  await call('api.resend.com', '/emails');
  response.end('ok');
});
${LISTEN}
${SHUTDOWN}
`;

const SHOP_A = `
const http = require('node:http');
const server = http.createServer((request, response) => {
  const options = { host: '127.0.0.1', port: Number(process.env.B_PORT), path: '/charge', method: 'POST', agent: false };
  http.request(options, (answer) => answer.resume().on('end', () => response.end('done'))).end();
});
${LISTEN}
${SHUTDOWN}
`;

interface Service {
  child: ChildProcess;
  port: number;
  exited: Promise<number | null>;
  stderr: () => string;
}

const children: ChildProcess[] = [];

function start(name: string, code: string, collector: string, env: Record<string, string>): Promise<Service> {
  const child = spawn(process.execPath, ['-e', code], {
    env: {
      ...process.env,
      NODE_OPTIONS: `--import ${REGISTER}`,
      NODE_USE_ENV_PROXY: '',
      LAY_URL: collector,
      LAY_SERVICE: name,
      LAY_TOKEN: '',
      LAY_FILE: '',
      LAY_SAMPLE: '',
      LAY_DISABLE: '',
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.push(child);
  let errors = '';
  child.stderr!.on('data', (chunk) => (errors += String(chunk)));
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
  return new Promise((resolve, reject) => {
    let out = '';
    child.stdout!.on('data', (chunk) => {
      out += String(chunk);
      const port = /PORT (\d+)/.exec(out)?.[1];
      if (port) resolve({ child, port: Number(port), exited, stderr: () => errors });
    });
    child.once('error', reject);
    void exited.then((status) => reject(new Error(`${name} exited ${status}: ${errors}`)));
  });
}

const request = (url: string): Promise<string> =>
  new Promise((resolve, reject) => {
    get(url, { agent: false }, (response) => {
      let body = '';
      response.on('data', (chunk) => (body += String(chunk))).on('end', () => resolve(body));
    }).on('error', reject);
  });

async function until(done: () => boolean, what: () => string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('live traffic, end to end', () => {
  let store: LiveStore;
  let listener: Awaited<ReturnType<typeof startLiveListener>>;
  let standIn: Server;
  let window: string;
  let snapshot: LiveSnapshot;
  let overlay: LiveOverlay;
  let report: LiveTestReport;
  let served: LiveOverlay;
  const model = system();

  beforeAll(async () => {
    store = await openLiveStore({});
    listener = await startLiveListener({ store, getSystem: () => model, listener: { host: '127.0.0.1', port: 0, ingestOnly: false } });
    standIn = createServer((incoming, response) => incoming.resume().on('end', () => response.end('{}')));
    await new Promise<void>((resolve) => standIn.listen(0, '127.0.0.1', resolve));
    const standInPort = (standIn.address() as { port: number }).port;

    const b = await start('shop-b', SHOP_B, listener.url, { STAND_IN_PORT: String(standInPort) });
    const a = await start('shop-a', SHOP_A, listener.url, { B_PORT: String(b.port) });
    const from = new Date();
    for (let i = 0; i < 2; i++) expect(await request(`http://127.0.0.1:${a.port}/checkout?email=never-recorded-user`)).toBe('done');

    // shop-a: 2 in + 2 out; shop-b: 2 in + 4 out.
    const observed = (): number => store.snapshot(resolveWindow('15m', new Date().toISOString())).buckets.reduce((n, x) => n + x.count, 0);
    await until(() => observed() >= 10, () => `${observed()} of 10 observations; ${a.stderr()} ${b.stderr()}`);
    const to = new Date(Math.max(Date.now(), from.getTime() + 1));

    for (const service of [a, b]) service.child.stdin!.end();
    expect(await Promise.all([a.exited, b.exited])).toEqual([0, 0]);

    window = `${from.toISOString()}..${to.toISOString()}`;
    const now = to.toISOString();
    snapshot = store.snapshot(resolveWindow(window, now));
    overlay = matchOverlay({ system: model, snapshot, now });
    report = liveReportFromStore(model, store, { window, now });
    served = (await (await fetch(`${listener.url}/api/live/overlay?window=${encodeURIComponent(window)}`)).json()) as LiveOverlay;
  });

  afterAll(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
    await listener?.close();
    await new Promise<void>((resolve) => (standIn ? standIn.close(() => resolve()) : resolve()));
    await store?.close();
  });

  it('receives complete claims from both services, including the flush at exit', () => {
    expect([...new Set(snapshot.claims.map((c) => c.service))].sort()).toEqual(['shop-a', 'shop-b']);
    expect(snapshot.claims.map((c) => c.completeness)).toEqual(snapshot.claims.map(() => 'exact'));
    for (const id of [A, B]) expect(overlay.coverage.nodes[id]!.outbound.level, id).toBe('exact');
  });

  it('records no query strings or bodies', () => {
    expect(JSON.stringify([snapshot, overlay])).not.toContain('never-recorded');
  });

  it('marks the links that fired, with counts', () => {
    expect(overlay.links[`http|${A}|${CHARGE}`]).toMatchObject({ count: 2, errors: 0, basis: 'direct' });
    expect(overlay.links[`http|${B}|${STRIPE}`]).toMatchObject({ count: 2, errors: 0, basis: 'direct' });
    expect(overlay.links[`http|${B}|${INTERCOM}`]).toBeUndefined();
    expect(overlay.nodes[CHARGE]).toMatchObject({ invocations: 2 });
    expect(overlay.unmatched).toEqual([]);
    expect(overlay.totals).toMatchObject({ observations: 10, attributed: 10, unmatched: 0, ignored: 0 });
  });

  it('shows the call nobody modelled', () => {
    expect(overlay.liveOnly.map((l) => [l.from, l.to, l.stats.count])).toEqual([[B, RESEND, 2]]);
    expect(overlay.issues.filter((i) => i.kind === 'live/unmodeled-connection')).toMatchObject([{ node: B, target: 'api.resend.com' }]);
  });

  it('calls the never-firing link silent, and no other', () => {
    expect(overlay.issues.filter((i) => i.kind === 'live/silent-link')).toMatchObject([{ node: B, target: 'Intercom' }]);
    // The worker never ran under the preload: nothing is known about it, so it is not called silent.
    expect(overlay.coverage.links[`http|${WORKER}|${STRIPE}`]!.level).not.toBe('exact');
  });

  it('passes and fails the lay.ts assertions', () => {
    const results = report.files.flatMap((f) => f.assertions).map((r) => [r.label, r.status]);
    expect(results).toEqual([
      ['shop-a -> shop-b (http)', 'pass'],
      ['shop-b -> Stripe (http)', 'pass'],
      ['shop-b -> Intercom (http)', 'fail'],
      ['worker -> Stripe (http)', 'unobservable'],
      ['flow "checkout"', 'pass'],
    ]);
    expect(report).toMatchObject({ passed: 3, failed: 1, unobservable: 1, ok: false });
  });

  it('serves the same overlay over HTTP, and the same one every time', () => {
    const comparable = (o: LiveOverlay) => ({ links: o.links, liveOnly: o.liveOnly, issues: o.issues, totals: o.totals });
    expect(comparable(served)).toEqual(JSON.parse(JSON.stringify(comparable(overlay))));
    expect(JSON.stringify(matchOverlay({ system: model, snapshot, now: overlay.generatedAt }))).toBe(JSON.stringify(overlay));
  });
});
