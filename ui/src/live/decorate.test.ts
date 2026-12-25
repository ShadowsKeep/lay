import { describe, expect, it } from 'vitest';
import { DEFAULT_ERROR_MIN_COUNT, DEFAULT_ERROR_RATE, LINK_OBSERVERS, WINDOW_PRESETS } from '../../../src/live/types';
import { ERROR_MIN_COUNT, ERROR_RATE, LIVE_WINDOWS, WINDOW_KEYS } from './api';
import {
  MAX_WIDTH_SCALE,
  combineTraffic,
  coverageText,
  createDecorator,
  decorateView,
  isErrorTraffic,
  linkSamples,
  liveEdgeClass,
  liveGraphKey,
  liveStrokeWidth,
  mergeLiveGraph,
  statusBars,
  statusTone,
  widthScaleFor,
  type ViewLike,
} from './decorate';
import {
  API,
  CHECKOUT,
  FN,
  L_HANDLER,
  L_RESEND,
  L_STRIPE,
  NOW,
  RESEND,
  STRIPE,
  ago,
  link,
  linkStats,
  model,
  node,
  nodeStats,
  observation,
  overlay,
  report,
  span,
  stats,
} from './fixtures';

const stripe = link('http', FN, STRIPE);
const resend = link('http', FN, RESEND);
const handler = link('triggers', CHECKOUT, FN);
const mapLink = link('reaches', API, STRIPE, 'map', { intended: true, status: 'confirmed', live: true });
const dep = link('depends-on', API, 'compose:datastore:db', 'compose');

const coverAll = (level: 'exact' | 'partial' | 'none', why?: string) => ({
  nodes: {},
  links: Object.fromEntries([L_STRIPE, L_RESEND, L_HANDLER, mapLink.id].map((id) => [id, { linkId: id, ...span(level, why) }])),
});

describe('mirrored contract constants', () => {
  it('match src/live/types.ts', () => {
    expect(LIVE_WINDOWS).toEqual(WINDOW_PRESETS);
    expect([...WINDOW_KEYS].sort()).toEqual(Object.keys(WINDOW_PRESETS).sort());
    expect(ERROR_RATE).toBe(DEFAULT_ERROR_RATE);
    expect(ERROR_MIN_COUNT).toBe(DEFAULT_ERROR_MIN_COUNT);
    expect(Object.keys(LINK_OBSERVERS)).toContain('http');
  });
});

describe('link decoration', () => {
  it('labels observed traffic with rate, errors, p95 and age', () => {
    const d = createDecorator({
      overlay: overlay({
        links: { [L_STRIPE]: linkStats(L_STRIPE, { count: 128, errors: 2, p95Ms: 340, lastSeen: ago(185), statuses: { '200': 126, '500': 2 } }) },
      }),
    }).link(stripe)!;
    expect(d.state).toBe('observed');
    expect(d.label).toBe('128/h · 2 err · p95 340ms · 3m ago');
    expect(d.basis).toBe('direct');
    expect(d.widthScale).toBe(MAX_WIDTH_SCALE);
    expect(liveEdgeClass(d)).toBe('live-edge live-edge-observed');
    expect(liveStrokeWidth(1.3, d)).toBe(3.3);
  });

  it('is an error only above the live/error-rate rule, or when everything failed', () => {
    expect(isErrorTraffic({ count: 1, errors: 0 })).toBe(false);
    expect(isErrorTraffic({ count: 1, errors: 1 })).toBe(true);
    expect(isErrorTraffic({ count: 10, errors: 3 })).toBe(false); // fewer than minCount
    expect(isErrorTraffic({ count: 100, errors: 5 })).toBe(false); // exactly the threshold
    expect(isErrorTraffic({ count: 100, errors: 6 })).toBe(true);
    expect(isErrorTraffic({ count: 0, connects: 4, errors: 1 })).toBe(false);
    const d = createDecorator({ overlay: overlay({ links: { [L_STRIPE]: linkStats(L_STRIPE, { count: 40, errors: 10 }) } }) }).link(stripe)!;
    expect(d.state).toBe('error');
  });

  it('is silent only with exact coverage, else unknown', () => {
    const exact = createDecorator({ overlay: overlay({ coverage: coverAll('exact') }) }).link(stripe)!;
    expect(exact).toMatchObject({ state: 'silent', label: 'silent in 1h', widthScale: 1, count: 0 });
    for (const level of ['partial', 'none'] as const) {
      const d = createDecorator({ overlay: overlay({ coverage: coverAll(level, 'source active 5m of 1h') }) }).link(stripe)!;
      expect(d.state).toBe('unknown');
      expect(d.label).toBe('not observable');
      expect(d.title).toContain('source active 5m of 1h');
    }
  });

  it('says nothing about link kinds the live layer never observes', () => {
    expect(createDecorator({ overlay: overlay() }).link(dep)).toBeUndefined();
  });

  it('shows connections without calling them calls', () => {
    const d = createDecorator({ overlay: overlay({ links: { [L_STRIPE]: linkStats(L_STRIPE, { count: 0, connects: 3, lastSeen: ago(30) }) } }) }).link(stripe)!;
    expect(d.state).toBe('observed');
    expect(d.label).toBe('3 conn · 30s ago');
  });

  it('marks inferred and shared attribution', () => {
    const d = createDecorator({ overlay: overlay({ links: { [L_HANDLER]: linkStats(L_HANDLER, { count: 2, basis: 'derived', note: 'only trigger' }) } }) }).link(handler)!;
    expect(d.label.endsWith(' · inferred')).toBe(true);
    expect(liveEdgeClass(d)).toBe('live-edge live-edge-observed live-basis-derived');
    expect(d.title).toContain('only trigger');
  });

  it('never calls a map link silent from overlay.links: only the test report decides', () => {
    const base = overlay({ coverage: coverAll('exact') });
    expect(createDecorator({ overlay: base }).link(mapLink)).toBeUndefined();
    const assertion = { type: 'link' as const, file: 'lay.ts', line: 3, label: 'api reaches stripe', linkId: mapLink.id, message: 'm' };
    const pass = createDecorator({ overlay: base, report: report([{ ...assertion, status: 'pass', observed: 7, lastSeen: ago(120) }]) }).link(mapLink)!;
    expect(pass.state).toBe('observed');
    expect(pass.label).toBe('✓ live · 7/h · 2m ago');
    const fail = createDecorator({ overlay: base, report: report([{ ...assertion, status: 'fail' }]) }).link(mapLink)!;
    expect(fail).toMatchObject({ state: 'silent', label: '✗ live: not seen' });
    const un = createDecorator({ overlay: base, report: report([{ ...assertion, status: 'unobservable', message: 'only error ledgers' }]) }).link(mapLink)!;
    expect(un.state).toBe('unknown');
    expect(un.title).toContain('only error ledgers');
  });

  it('scales width logarithmically and clamps it', () => {
    expect(widthScaleFor(0, 100)).toBe(1);
    expect(widthScaleFor(5, 0)).toBe(1);
    expect(widthScaleFor(100, 100)).toBe(MAX_WIDTH_SCALE);
    expect(widthScaleFor(1000, 100)).toBe(MAX_WIDTH_SCALE);
    expect(widthScaleFor(1, 1000)).toBeLessThan(widthScaleFor(100, 1000));
  });
});

describe('drawn edges standing for several links', () => {
  const shared = { count: 9, errors: 1, lastSeen: ago(10), firstSeen: ago(100), statuses: { '200': 8, '500': 1 } };

  it('counts shared traffic once and attributed traffic in full', () => {
    const t = combineTraffic([
      { traffic: stats(shared), basis: 'shared' },
      { traffic: stats(shared), basis: 'shared' },
      { traffic: stats({ count: 2, p95Ms: 50 }), basis: 'direct' },
    ]);
    expect(t).toMatchObject({ count: 11, errors: 1, p95Ms: 50, statuses: { '200': 8, '500': 1 } });
    const d = createDecorator({
      overlay: overlay({
        links: { [L_STRIPE]: linkStats(L_STRIPE, { ...shared, basis: 'shared' }), [L_RESEND]: linkStats(L_RESEND, { ...shared, basis: 'shared' }) },
      }),
    }).links([stripe, resend])!;
    expect(d.count).toBe(9);
    expect(d.basis).toBe('shared');
  });

  it('is silent only when every observable link is silent', () => {
    const silent = createDecorator({ overlay: overlay({ coverage: coverAll('exact') }) }).links([stripe, resend])!;
    expect(silent.state).toBe('silent');
    const coverage = coverAll('exact');
    coverage.links[L_RESEND] = { linkId: L_RESEND, ...span('none') };
    const mixed = createDecorator({ overlay: overlay({ coverage }) }).links([stripe, resend])!;
    expect(mixed.state).toBe('unknown');
    expect(mixed.title).toContain('1 of 2 links are silent');
    const partly = createDecorator({ overlay: overlay({ coverage, links: { [L_STRIPE]: linkStats(L_STRIPE, { count: 4 }) } }) }).links([stripe, resend])!;
    expect(partly.state).toBe('observed');
    expect(partly.title).toContain('1 of 2 links had traffic');
  });

  it('keeps one failing link visible inside a healthy bundle', () => {
    const d = createDecorator({
      overlay: overlay({ links: { [L_STRIPE]: linkStats(L_STRIPE, { count: 1000 }), [L_RESEND]: linkStats(L_RESEND, { count: 2, errors: 2 }) } }),
    }).links([stripe, resend])!;
    expect(d.state).toBe('error');
  });
});

describe('node badges and view decoration', () => {
  const view = (): ViewLike => ({
    nodes: [
      { id: API, node: node(API, 'service') },
      { id: STRIPE, node: node(STRIPE, 'external') },
    ],
    edges: [{ key: `http|${API}|${STRIPE}`, to: STRIPE, links: [stripe] }],
    rep: new Map([
      [API, API],
      [CHECKOUT, API],
      [FN, API],
      [STRIPE, STRIPE],
    ]),
  });

  it('shows the busiest member of a collapsed box, not the sum', () => {
    const d = decorateView(view(), {
      overlay: overlay({
        nodes: { [CHECKOUT]: nodeStats(CHECKOUT, 30), [FN]: nodeStats(FN, 30, { errors: 30 }) },
        links: { [L_STRIPE]: linkStats(L_STRIPE, { count: 30 }) },
      }),
      now: NOW,
    });
    expect(d.nodes.get(API)).toMatchObject({ text: '30/h', count: 30, state: 'error' });
    expect(d.nodes.get(API)!.title).toContain('2 active inside');
    expect(d.edges.get(`http|${API}|${STRIPE}`)!.state).toBe('observed');
    expect(d.nodes.has(STRIPE)).toBe(false);
  });

  it('marks a function or endpoint silent only when fully observable and nothing arrived', () => {
    const cover = overlay({
      coverage: {
        links: {},
        nodes: {
          [FN]: { nodeId: FN, inbound: span('none'), outbound: span('none'), runs: span('exact') },
          [CHECKOUT]: { nodeId: CHECKOUT, inbound: span('partial'), outbound: span('none'), runs: span('exact') },
        },
      },
    });
    const d = createDecorator({ overlay: cover });
    expect(d.node(node(FN, 'function'))).toMatchObject({ state: 'silent', text: '0×' });
    expect(d.node(node(CHECKOUT, 'endpoint'))).toBeUndefined();
    expect(d.node(node(FN, 'function'), [], true)).toBeUndefined();
  });

  it('badges runtime-only nodes', () => {
    const d = createDecorator({ overlay: overlay() });
    expect(d.node({ id: 'live:external:x.test', kind: 'external', pack: 'live' })).toMatchObject({ state: 'live-only', text: 'live' });
  });
});

describe('live-only graph', () => {
  const unknown = 'live:external:hooks.example.test';
  const loId = `live|http|${FN}|${unknown}`;
  const withLive = () =>
    overlay({
      liveNodes: [{ id: unknown, kind: 'external', name: 'hooks.example.test', pack: 'live', parent: 'gone' }],
      liveOnly: [
        { id: loId, from: FN, to: unknown, kind: 'http', stats: stats({ count: 4 }), sample: observation({ host: 'hooks.example.test' }) },
        { id: 'live|http|nope|also', from: 'nope', to: 'also', kind: 'http', stats: stats(), sample: observation() },
      ],
    });

  it('merges nodes and links without mutating the model and drops dangling ends', () => {
    const m = model();
    const before = JSON.stringify(m);
    const merged = mergeLiveGraph(m, withLive());
    expect(JSON.stringify(m)).toBe(before);
    const added = merged.nodes.find((n) => n.id === unknown)!;
    expect(added.pack).toBe('live');
    expect(added.parent).toBeUndefined();
    expect(merged.links.map((l) => l.id)).toContain(loId);
    expect(merged.links).toHaveLength(m.links.length + 1);
    expect(merged.links.map((l) => l.id)).toEqual([...merged.links.map((l) => l.id)].sort());
    const l = merged.links.find((x) => x.id === loId)!;
    expect(l).toMatchObject({ pack: 'live', evidence: [], confidence: 'declared', attrs: { liveOnly: true } });
    const d = createDecorator({ overlay: withLive() }).link(l)!;
    expect(d.state).toBe('live-only');
    expect(d.label.startsWith('live only · 4/h')).toBe(true);
  });

  it('returns the same model when there is nothing to add, and a stable memo key', () => {
    const m = model();
    expect(mergeLiveGraph(m, undefined)).toBe(m);
    expect(mergeLiveGraph(m, overlay())).toBe(m);
    expect(liveGraphKey(withLive())).toBe(liveGraphKey(withLive()));
    expect(liveGraphKey(overlay())).toBe('');
  });
});

describe('detail helpers', () => {
  it('returns only samples that certainly belong to the link', () => {
    const o = overlay({ links: { [L_STRIPE]: linkStats(L_STRIPE, { traces: ['t1'] }) } });
    const recent = [
      observation({ traceId: 't1', ts: ago(5) }),
      observation({ traceId: 't2', ts: ago(4) }),
      observation({ ts: ago(3) }), // same host, no trace: not attributable
    ];
    expect(linkSamples(o, [L_STRIPE], recent)).toEqual([recent[0]]);
    expect(linkSamples(o, [L_RESEND], recent)).toEqual([]);
  });

  it('orders the status histogram and tones it', () => {
    expect(statusBars({ TimeoutError: 1, '500': 2, '200': 4 })).toEqual([
      { status: '200', count: 4, fraction: 1, tone: 'ok' },
      { status: '500', count: 2, fraction: 0.5, tone: 'err' },
      { status: 'TimeoutError', count: 1, fraction: 0.25, tone: 'err' },
    ]);
    expect(statusTone(404)).toBe('warn');
    expect(statusTone('ok')).toBe('ok');
    expect(statusTone('error')).toBe('err');
  });

  it('explains coverage', () => {
    expect(coverageText(undefined)).toMatch(/^not observable/);
    expect(coverageText(span('exact'))).toBe('fully observable (node)');
    expect(coverageText(span('partial', 'sampling'))).toBe('partly observable: sampling (node)');
  });
});
