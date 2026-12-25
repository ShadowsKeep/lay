/**
 * Pure decoration of the System graph with a LiveOverlay: per-edge state / width / label, per-node badges,
 * and the live-only nodes and links merged into a SystemModel. No DOM, no clock (`now` is passed in).
 *
 * The overlay never changes static evidence. The rules that keep it honest:
 *  - `silent` only when coverage is 'exact'; anything else without traffic is `unknown`.
 *  - `map` (lay.ts) links are never in overlay.links: their state comes from the live test report only.
 *  - `shared` traffic is the same traffic copied to every candidate link: it is counted once per edge.
 *  - A collapsed box shows its busiest member, never a sum (a request and the run it started are one event).
 */
import type {
  CoverageSpan,
  LinkBasis,
  LiveAssertionResult,
  LiveOnlyLink,
  LiveOverlay,
  LiveStats,
  LiveTestReport,
  NodeCoverage,
  NodeLiveStats,
  Observation,
} from '../../../src/live/types';
import type { SystemLink, SystemModel, SystemNode } from '../../../src/system/types';
import { ERROR_MIN_COUNT, ERROR_RATE } from './api';
import { formatAgo, formatCount, formatRate, formatSpan, statsLabel, windowMs } from './format';

export const LIVE_PACK = 'live';
const MAP_PACK = 'map';
export const MAX_WIDTH_SCALE = 2.5;

export type LinkLiveState = 'observed' | 'silent' | 'error' | 'unknown' | 'live-only';

export interface LinkDecoration {
  state: LinkLiveState;
  /** Multiply the edge stroke width by this (1..MAX_WIDTH_SCALE, log scaled against the busiest link). */
  widthScale: number;
  /** "128/h · 2 err · p95 340ms · 3m ago"; '' when there is nothing to say. */
  label: string;
  /** Multi-line tooltip. */
  title: string;
  basis?: LinkBasis;
  count: number;
  errors: number;
  connects: number;
  p95Ms?: number;
  lastSeen?: string;
}

export type NodeLiveState = 'observed' | 'error' | 'silent' | 'live-only';

export interface NodeBadge {
  state: NodeLiveState;
  /** Short text for the badge: "128/h", "3×", "0×", "live". */
  text: string;
  title: string;
  count: number;
  errors: number;
  lastSeen?: string;
}

export interface DecorationContext {
  overlay: LiveOverlay;
  /** Needed to colour `map` (lay.ts) links. */
  report?: LiveTestReport;
  /** Epoch ms for "3m ago". Default: overlay.generatedAt. */
  now?: number;
  errorRate?: number;
  errorMinCount?: number;
}

export type LinkLike = Pick<SystemLink, 'id' | 'kind' | 'pack' | 'attrs'>;

type Traffic = Pick<LiveStats, 'count' | 'errors' | 'connects' | 'p95Ms' | 'lastSeen' | 'firstSeen' | 'statuses'>;

type Verdict =
  | { kind: 'traffic'; traffic: Traffic; basis?: LinkBasis; liveOnly: boolean; note?: string; test?: LiveAssertionResult }
  | { kind: 'silent'; coverage?: CoverageSpan; test?: LiveAssertionResult }
  | { kind: 'unknown'; why?: string; liveOnly?: boolean; test?: LiveAssertionResult };

export const isIntendedLink = (l: LinkLike): boolean => l.pack === MAP_PACK || l.attrs?.intended === true;

/**
 * The live/error-rate rule (more than `rate` errors over at least `minCount`), plus "every one failed".
 * `count + connects` is the denominator.
 */
export function isErrorTraffic(
  t: Pick<LiveStats, 'count' | 'errors' | 'connects'>,
  rate: number = ERROR_RATE,
  minCount: number = ERROR_MIN_COUNT,
): boolean {
  if (!(t.errors > 0)) return false;
  const total = t.count + (t.connects ?? 0);
  if (t.errors >= total) return true;
  return total >= minCount && t.errors / total > rate;
}

export function widthScaleFor(count: number, maxCount: number): number {
  if (!(count > 0) || !(maxCount > 0)) return 1;
  const f = Math.min(1, Math.log1p(count) / Math.log1p(maxCount));
  return Math.round((1 + (MAX_WIDTH_SCALE - 1) * f) * 100) / 100;
}

const later = (a: string | undefined, b: string | undefined): string | undefined => (!a ? b : !b ? a : a >= b ? a : b);

/** Identical stats on several candidate links are one and the same traffic. */
function sharedKey(t: Traffic): string {
  const statuses = Object.keys(t.statuses ?? {})
    .sort()
    .map((k) => `${k}=${t.statuses[k]}`)
    .join(',');
  return [t.count, t.errors, t.connects ?? 0, t.firstSeen ?? '', t.lastSeen ?? '', statuses].join('|');
}

/** Sum of attributed traffic plus each distinct shared traffic once. p95 is the highest of the parts. */
export function combineTraffic(parts: ReadonlyArray<{ traffic: Traffic; basis?: LinkBasis }>): Traffic {
  const out: Traffic = { count: 0, errors: 0, connects: 0, statuses: {} };
  const seen = new Set<string>();
  for (const p of parts) {
    if (p.basis === 'shared') {
      const key = sharedKey(p.traffic);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const t = p.traffic;
    out.count += t.count;
    out.errors += t.errors;
    out.connects = (out.connects ?? 0) + (t.connects ?? 0);
    if (t.p95Ms !== undefined) out.p95Ms = Math.max(out.p95Ms ?? 0, t.p95Ms);
    out.lastSeen = later(out.lastSeen, t.lastSeen);
    if (t.firstSeen && (!out.firstSeen || t.firstSeen < out.firstSeen)) out.firstSeen = t.firstSeen;
    for (const [k, v] of Object.entries(t.statuses ?? {})) out.statuses[k] = (out.statuses[k] ?? 0) + v;
  }
  return out;
}

export interface Decorator {
  /** Decoration of a drawn edge standing for these links; undefined when live traffic has nothing to say. */
  links(links: readonly LinkLike[]): LinkDecoration | undefined;
  link(link: LinkLike): LinkDecoration | undefined;
  node(node: Pick<SystemNode, 'id' | 'kind' | 'pack'>, hiddenIds?: readonly string[], hasIncomingTraffic?: boolean): NodeBadge | undefined;
}

export function createDecorator(ctx: DecorationContext): Decorator {
  const { overlay, report } = ctx;
  const now = ctx.now ?? Date.parse(overlay.generatedAt);
  const span = windowMs(overlay.window);
  const rate = ctx.errorRate ?? ERROR_RATE;
  const minCount = ctx.errorMinCount ?? ERROR_MIN_COUNT;
  const isError = (t: Pick<LiveStats, 'count' | 'errors' | 'connects'>) => isErrorTraffic(t, rate, minCount);

  const liveOnly = new Map<string, LiveOnlyLink>(overlay.liveOnly.map((l) => [l.id, l]));
  const tests = new Map<string, LiveAssertionResult>();
  for (const f of report?.files ?? []) for (const a of f.assertions) if (a.linkId) tests.set(a.linkId, a);

  let maxCount = 0;
  for (const s of Object.values(overlay.links)) maxCount = Math.max(maxCount, s.count + (s.connects ?? 0));
  for (const l of overlay.liveOnly) maxCount = Math.max(maxCount, l.stats.count + (l.stats.connects ?? 0));

  function judge(link: LinkLike): Verdict | undefined {
    const extra = liveOnly.get(link.id);
    if (extra) return { kind: 'traffic', traffic: extra.stats, liveOnly: true };
    if (link.pack === LIVE_PACK) return { kind: 'unknown', liveOnly: true, why: 'not seen in this window' };
    if (isIntendedLink(link)) {
      const a = tests.get(link.id);
      // No live assertion on this lay.ts link: traffic is not checked against it, so say nothing.
      if (!a) return undefined;
      if (a.status === 'pass') {
        const traffic: Traffic = { count: a.observed ?? 0, errors: a.errors ?? 0, lastSeen: a.lastSeen, statuses: {} };
        return { kind: 'traffic', traffic, basis: a.basis, liveOnly: false, test: a };
      }
      if (a.status === 'fail') return { kind: 'silent', test: a };
      return { kind: 'unknown', why: a.message, test: a };
    }
    const stats = overlay.links[link.id];
    if (stats && (stats.count > 0 || (stats.connects ?? 0) > 0)) {
      return { kind: 'traffic', traffic: stats, basis: stats.basis, liveOnly: false, note: stats.note };
    }
    const coverage = overlay.coverage.links[link.id];
    // No coverage entry: a link kind the live layer never observes (depends-on, renders, ...).
    if (!coverage) return undefined;
    if (coverage.level === 'exact') return { kind: 'silent', coverage };
    return { kind: 'unknown', why: coverage.why };
  }

  const basisWord = (b: LinkBasis | undefined) => (b === 'shared' ? 'shared' : b === 'derived' ? 'inferred' : '');

  function decorate(links: readonly LinkLike[]): LinkDecoration | undefined {
    const verdicts = links.map(judge).filter((v): v is Verdict => !!v);
    if (!verdicts.length) return undefined;
    const seen = verdicts.filter((v): v is Extract<Verdict, { kind: 'traffic' }> => v.kind === 'traffic');

    if (seen.length) {
      const t = combineTraffic(seen);
      const allLiveOnly = verdicts.every((v) => v.kind === 'traffic' && v.liveOnly);
      const failing = seen.some((v) => isError(v.traffic)) || isError(t);
      const basis: LinkBasis | undefined = seen.some((v) => v.basis === 'shared')
        ? 'shared'
        : seen.some((v) => v.basis === 'derived')
          ? 'derived'
          : seen.some((v) => v.basis === 'direct')
            ? 'direct'
            : undefined;
      const state: LinkLiveState = failing ? 'error' : allLiveOnly ? 'live-only' : 'observed';
      const test = links.length === 1 ? seen[0].test : undefined;
      let label = statsLabel(t, span, now);
      if (test) label = `✓ live${label ? ` · ${label}` : ''}`;
      if (allLiveOnly) label = `live only · ${label}`;
      if (basisWord(basis)) label = `${label} · ${basisWord(basis)}`;
      const lines = [label];
      lines.push(`${formatCount(t.count)} ${t.count === 1 ? 'call' : 'calls'}, ${formatCount(t.errors)} ${t.errors === 1 ? 'error' : 'errors'} in ${formatSpan(span)}`);
      if ((t.connects ?? 0) > 0) lines.push(`${formatCount(t.connects!)} connection(s) (not counted as calls)`);
      if (links.length > 1) lines.push(`${seen.length} of ${links.length} links had traffic`);
      if (allLiveOnly) lines.push('seen at runtime; no code lay scanned explains it');
      else if (seen.some((v) => v.liveOnly)) lines.push('includes traffic no scanned code explains');
      for (const v of seen) if (v.note && !lines.includes(v.note)) lines.push(v.note);
      if (test) lines.push(test.message);
      return {
        state,
        widthScale: widthScaleFor(t.count + (t.connects ?? 0), maxCount),
        label,
        title: lines.join('\n'),
        basis,
        count: t.count,
        errors: t.errors,
        connects: t.connects ?? 0,
        p95Ms: t.p95Ms,
        lastSeen: t.lastSeen,
      };
    }

    const none = { widthScale: 1, count: 0, errors: 0, connects: 0 };
    if (verdicts.every((v) => v.kind === 'silent')) {
      const failed = verdicts.find((v) => v.test)?.test;
      const label = failed ? '✗ live: not seen' : `silent in ${formatSpan(span)}`;
      const lines = [label, failed ? failed.message : 'never seen, although a source that would have seen it was running'];
      return { state: 'silent', label, title: lines.join('\n'), ...none };
    }
    const onlyLive = verdicts.every((v) => v.kind === 'unknown' && v.liveOnly);
    const whys = [...new Set(verdicts.flatMap((v) => (v.kind === 'unknown' && v.why ? [v.why] : [])))];
    const label = whys.length ? 'not observable' : '';
    const silentCount = verdicts.filter((v) => v.kind === 'silent').length;
    if (silentCount) whys.push(`${silentCount} of ${verdicts.length} links are silent`);
    return { state: onlyLive ? 'live-only' : 'unknown', label, title: [label, ...whys].filter(Boolean).join('\n'), ...none };
  }

  function badge(node: Pick<SystemNode, 'id' | 'kind' | 'pack'>, hiddenIds: readonly string[] = [], hasIncomingTraffic = false): NodeBadge | undefined {
    const active: NodeLiveStats[] = [];
    for (const id of [node.id, ...hiddenIds]) {
      const s = overlay.nodes[id];
      if (s && s.invocations > 0) active.push(s);
    }
    if (active.length) {
      let busiest = active[0];
      let errors = 0;
      let lastSeen: string | undefined;
      for (const s of active) {
        if (s.invocations > busiest.invocations) busiest = s;
        errors = Math.max(errors, s.errors);
        lastSeen = later(lastSeen, s.lastSeen);
      }
      const failing = active.some(isError);
      const title = hiddenIds.length
        ? `${active.length} active inside, busiest: ${formatRate(busiest.invocations, span)}${errors ? ` · up to ${formatCount(errors)} err` : ''} · ${formatAgo(lastSeen, now)}`
        : `${formatCount(busiest.invocations)} ${busiest.invocations === 1 ? 'run' : 'runs'} in ${formatSpan(span)}\n${statsLabel({ ...busiest, count: busiest.invocations }, span, now)}`;
      return {
        state: failing ? 'error' : node.pack === LIVE_PACK ? 'live-only' : 'observed',
        text: formatRate(busiest.invocations, span),
        title,
        count: busiest.invocations,
        errors,
        lastSeen,
      };
    }
    if (node.pack === LIVE_PACK) return { state: 'live-only', text: 'live', title: 'seen in traffic only: lay did not find this in the code', count: 0, errors: 0 };
    if (hiddenIds.length || hasIncomingTraffic) return undefined;
    const coverage: NodeCoverage | undefined = overlay.coverage.nodes[node.id];
    const watched = node.kind === 'function' ? coverage?.runs : node.kind === 'endpoint' ? coverage?.inbound : undefined;
    if (watched?.level !== 'exact') return undefined;
    const what = node.kind === 'function' ? 'runs' : 'requests';
    return { state: 'silent', text: '0×', title: `no ${what} in ${formatSpan(span)}, although fully observable`, count: 0, errors: 0 };
  }

  return { links: decorate, link: (l) => decorate([l]), node: badge };
}

/** The parts of ui/src/system/graph.ts ViewGraph the overlay needs (structural, so the two stay decoupled). */
export interface ViewLike {
  nodes: ReadonlyArray<{ id: string; node: Pick<SystemNode, 'id' | 'kind' | 'pack'> }>;
  edges: ReadonlyArray<{ key: string; to: string; links: readonly LinkLike[] }>;
  /** Node id -> the visible node that stands for it. */
  rep: ReadonlyMap<string, string>;
}

export interface LiveDecorations {
  /** By ViewEdge.key. */
  edges: Map<string, LinkDecoration>;
  /** By ViewNode.id. */
  nodes: Map<string, NodeBadge>;
}

export function decorateView(view: ViewLike, ctx: DecorationContext): LiveDecorations {
  const d = createDecorator(ctx);
  const edges = new Map<string, LinkDecoration>();
  const receiving = new Set<string>();
  for (const e of view.edges) {
    const deco = d.links(e.links);
    if (!deco) continue;
    edges.set(e.key, deco);
    if (deco.count > 0 || deco.connects > 0) receiving.add(e.to);
  }
  const hidden = new Map<string, string[]>();
  for (const [id, rep] of view.rep) {
    if (id === rep) continue;
    const l = hidden.get(rep) ?? [];
    l.push(id);
    hidden.set(rep, l);
  }
  const nodes = new Map<string, NodeBadge>();
  for (const n of view.nodes) {
    const b = d.node(n.node, hidden.get(n.id)?.sort(), receiving.has(n.id));
    if (b) nodes.set(n.id, b);
  }
  return { edges, nodes };
}

// ------------------------------------------------------------------ canvas helpers

/** Classes to append to the edge <g> ("" without a decoration). */
export function liveEdgeClass(d: LinkDecoration | undefined): string {
  if (!d) return '';
  return `live-edge live-edge-${d.state}${d.basis && d.basis !== 'direct' ? ` live-basis-${d.basis}` : ''}`;
}

export function liveNodeClass(b: NodeBadge | undefined): string {
  return b ? `live-node live-node-${b.state}` : '';
}

export function liveStrokeWidth(base: number, d: LinkDecoration | undefined): number {
  return Math.round(base * (d?.widthScale ?? 1) * 10) / 10;
}

// ------------------------------------------------------------------ live-only nodes and links

/** Changes exactly when the merged graph would: a memo key, so polling does not relayout. */
export function liveGraphKey(overlay: LiveOverlay | undefined): string {
  if (!overlay) return '';
  return [...overlay.liveNodes.map((n) => n.id), ...overlay.liveOnly.map((l) => l.id)].sort().join('\n');
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The static model plus what only live traffic knows: overlay.liveNodes and one link per liveOnly entry
 * (pack "live", no evidence, seen and not worked out, same id as the LiveOnlyLink). Returns the input object when there is nothing
 * to add; never mutates it. Draw with the result; run checks on the static model.
 */
export function mergeLiveGraph(model: SystemModel, overlay: LiveOverlay | undefined): SystemModel {
  if (!overlay || (!overlay.liveNodes.length && !overlay.liveOnly.length)) return model;
  const ids = new Set(model.nodes.map((n) => n.id));
  const added: SystemNode[] = [];
  for (const n of overlay.liveNodes) {
    if (ids.has(n.id)) continue;
    ids.add(n.id);
    added.push({ ...n, pack: LIVE_PACK });
  }
  const nodes = added.map((n) => (n.parent && !ids.has(n.parent) ? { ...n, parent: undefined } : n));
  const linkIds = new Set(model.links.map((l) => l.id));
  const links: SystemLink[] = [];
  for (const l of overlay.liveOnly) {
    if (linkIds.has(l.id) || !ids.has(l.from) || !ids.has(l.to)) continue;
    linkIds.add(l.id);
    links.push({ id: l.id, kind: l.kind, from: l.from, to: l.to, pack: LIVE_PACK, evidence: [], confidence: 'declared', attrs: { liveOnly: true } });
  }
  if (!nodes.length && !links.length) return model;
  return { ...model, nodes: [...model.nodes, ...nodes].sort(byId), links: [...model.links, ...links].sort(byId) };
}

// ------------------------------------------------------------------ detail helpers

export function observationKey(o: Observation): string {
  return [
    o.ts,
    o.source.collector,
    o.source.service,
    o.source.instance ?? '',
    o.kind,
    o.method ?? '',
    o.host ?? '',
    o.route ?? o.path ?? '',
    o.status ?? '',
    o.durationMs ?? '',
    o.spanId ?? '',
    o.attrs?.function ?? '',
  ].join('|');
}

/**
 * Recent observations that certainly belong to these links: the ones carrying a trace id the overlay lists
 * for them, plus the sample of a live-only link. Never matched by guessing host or path.
 */
export function linkSamples(overlay: LiveOverlay, linkIds: readonly string[], recent: readonly Observation[], limit = 10): Observation[] {
  const traces = new Set<string>();
  const picked: Observation[] = [];
  for (const id of linkIds) {
    for (const t of overlay.links[id]?.traces ?? []) traces.add(t);
    const extra = overlay.liveOnly.find((l) => l.id === id);
    if (extra) {
      for (const t of extra.traces ?? []) traces.add(t);
      picked.push(extra.sample);
    }
  }
  for (const o of recent) if (o.traceId && traces.has(o.traceId)) picked.push(o);
  const unique = new Map<string, Observation>();
  for (const o of picked) unique.set(observationKey(o), o);
  return [...unique.values()].sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0)).slice(0, limit);
}

export type StatusTone = 'ok' | 'warn' | 'err';

export function statusTone(status: number | string): StatusTone {
  const code = Number(status);
  if (Number.isFinite(code) && String(status) !== '') return code >= 500 ? 'err' : code >= 400 ? 'warn' : 'ok';
  return status === 'ok' ? 'ok' : 'err';
}

export interface StatusBar {
  status: string;
  count: number;
  /** Share of the largest bar, 0..1. */
  fraction: number;
  tone: StatusTone;
}

/** Histogram rows: status codes ascending, then error names. */
export function statusBars(statuses: Record<string, number> | undefined): StatusBar[] {
  const entries = Object.entries(statuses ?? {}).filter(([, v]) => v > 0);
  const max = entries.reduce((m, [, v]) => Math.max(m, v), 0);
  return entries
    .sort(([a], [b]) => {
      const x = Number(a);
      const y = Number(b);
      if (Number.isFinite(x) && Number.isFinite(y)) return x - y;
      if (Number.isFinite(x)) return -1;
      if (Number.isFinite(y)) return 1;
      return a < b ? -1 : a > b ? 1 : 0;
    })
    .map(([status, count]) => ({ status, count, fraction: count / max, tone: statusTone(status) }));
}

export function coverageText(c: CoverageSpan | undefined): string {
  if (!c) return 'not observable: live traffic does not watch this kind of link';
  const by = c.by.length ? ` (${c.by.join(', ')})` : '';
  if (c.level === 'exact') return `fully observable${by}`;
  const why = c.why ? `: ${c.why}` : '';
  return c.level === 'partial' ? `partly observable${why}${by}` : `not observable${why}${by}`;
}
