/** Small hand-made System model and overlay used by the live UI tests (not imported by components). */
import type {
  CoverageSpan,
  LinkLiveStats,
  LiveOverlay,
  LiveStats,
  LiveTestReport,
  NodeLiveStats,
  Observation,
} from '../../../src/live/types';
import type { SystemLink, SystemModel, SystemNode } from '../../../src/system/types';

export const NOW_ISO = '2026-12-12T12:00:00.000Z';
export const NOW = Date.parse(NOW_ISO);

export function ago(seconds: number): string {
  return new Date(NOW - seconds * 1000).toISOString();
}

export function stats(patch: Partial<LiveStats> = {}): LiveStats {
  return { count: 1, errors: 0, statuses: {}, sources: ['node'], services: ['shop-api'], ...patch };
}

export function linkStats(linkId: string, patch: Partial<LinkLiveStats> = {}): LinkLiveStats {
  return { ...stats(patch), linkId, basis: 'direct', ...patch };
}

export function nodeStats(nodeId: string, invocations: number, patch: Partial<NodeLiveStats> = {}): NodeLiveStats {
  return { ...stats({ count: invocations }), nodeId, invocations, ...patch };
}

export function span(level: CoverageSpan['level'], why?: string): CoverageSpan {
  return { level, exact: [], by: level === 'none' ? [] : ['node'], ...(why ? { why } : {}) };
}

export function node(id: string, kind: string, parent?: string): SystemNode {
  return { id, kind, name: id.split(':').pop()!, pack: id.split(':')[0]!, ...(parent ? { parent } : {}) };
}

export function link(kind: string, from: string, to: string, pack = 'http', attrs?: SystemLink['attrs']): SystemLink {
  return { id: `${kind}|${from}|${to}`, kind, from, to, pack, evidence: [], confidence: 'declared', ...(attrs ? { attrs } : {}) };
}

export const API = 'compose:service:shop-api';
export const CHECKOUT = 'next:endpoint:POST /api/checkout';
export const FN = 'next:function:charge';
export const STRIPE = 'http:external:api.stripe.com';
export const RESEND = 'http:external:api.resend.com';

export const L_STRIPE = `http|${FN}|${STRIPE}`;
export const L_RESEND = `http|${FN}|${RESEND}`;
export const L_HANDLER = `triggers|${CHECKOUT}|${FN}`;

export function model(): SystemModel {
  return {
    version: 1,
    generatedAt: NOW_ISO,
    root: 'C:/shop',
    rootName: 'shop',
    packs: [],
    nodes: [node(API, 'service'), node(RESEND, 'external'), node(STRIPE, 'external'), node(CHECKOUT, 'endpoint', API), node(FN, 'function', API)],
    links: [link('http', FN, RESEND), link('http', FN, STRIPE), link('triggers', CHECKOUT, FN)],
    issues: [],
    styles: { nodes: {}, links: {} },
  };
}

export function overlay(patch: Partial<LiveOverlay> = {}): LiveOverlay {
  return {
    version: 1,
    generatedAt: NOW_ISO,
    revision: 1,
    window: { from: ago(3600), to: NOW_ISO, label: '1h' },
    links: {},
    nodes: {},
    liveNodes: [],
    liveOnly: [],
    coverage: { nodes: {}, links: {} },
    unmatched: [],
    issues: [],
    totals: { observations: 0, attributed: 0, unmatched: 0, ignored: 0 },
    ...patch,
  };
}

export function observation(patch: Partial<Observation> = {}): Observation {
  return {
    ts: ago(60),
    source: { collector: 'node', service: 'shop-api' },
    kind: 'http-out',
    method: 'POST',
    host: 'api.stripe.com',
    path: '/v1/charges',
    status: 200,
    durationMs: 120,
    ok: true,
    count: 1,
    ...patch,
  };
}

export function report(assertions: LiveTestReport['files'][number]['assertions']): LiveTestReport {
  const count = (s: string) => assertions.filter((a) => a.status === s).length;
  return {
    version: 1,
    generatedAt: NOW_ISO,
    window: { from: ago(3600), to: NOW_ISO, label: '1h' },
    files: [{ file: 'lay.ts', assertions, passed: count('pass'), failed: count('fail'), unobservable: count('unobservable'), skipped: count('skip') }],
    passed: count('pass'),
    failed: count('fail'),
    unobservable: count('unobservable'),
    skipped: count('skip'),
    ok: count('fail') === 0,
  };
}
