/** Overlay live traffic on the System model. Pure and deterministic: same input, same output. */
import { compareStrings } from '../model/types.js';
import { Attributor, REJECTED_STATUSES, type Effect, type Subject, type Weight } from './attribute.js';
import { Coverage } from './coverage.js';
import { applyDoubts, type Doubt } from './doubt.js';
import { SystemGraph } from './graph.js';
import { liveIssues } from './issues.js';
import { isIgnoredByConfig, type Ignorable } from './sources/ingest.js';
import {
  CALLER_HOSTS,
  DURATION_BOUNDS_MS,
  LIVE_VERSION,
  type LinkBasis,
  type LinkLiveStats,
  type LiveBucket,
  type LiveOnlyLink,
  type LiveOverlay,
  type LiveStats,
  type LiveWhereResponse,
  type MatchInput,
  type MatchOverlay,
  type NodeLiveStats,
  type Observation,
  type UnmatchedGroup,
} from './types.js';

export { matchPathPattern } from './patterns.js';

/** What was called or run, rather than the line to it. */
const AT_ITS_NODE: ReadonlySet<string> = new Set(['http-in', 'function-run', 'job']);

/** Where one call belongs, by the rules of the overlay. */
export function whereOnMap({ system, snapshot, config = {} }: Omit<MatchInput, 'now'>, call: Subject): LiveWhereResponse {
  const { effects, unmatched } = new Attributor(new SystemGraph(system, config), snapshot.buckets).attribute(call);
  if (unmatched) return { reason: unmatched.reason };
  const nodes = effects.filter((e) => e.type === 'node').map((e) => e.nodeId);
  const links = effects.flatMap((e) => (e.type === 'link' ? [e.linkId] : e.type === 'liveOnly' ? [liveOnlyId(e)] : []));
  const [id] = AT_ITS_NODE.has(call.kind) ? [...nodes, ...links] : [...links, ...nodes];
  return id === undefined ? {} : { id };
}

const liveOnlyId = (e: Extract<Effect, { type: 'liveOnly' }>): string => `live|${e.kind}|${e.from}|${e.to}`;

const MAX_TRACES = 8;
const BASES: readonly LinkBasis[] = ['direct', 'derived', 'shared'];

/** An amount of traffic: one bucket or one observation, possibly reduced to part of itself. */
interface Measure {
  count: number;
  errors: number;
  timed: number;
  maxMs: number;
  hist: number[];
  statuses: Record<string, number>;
  first: string;
  last: string;
}

function statusCount(statuses: Record<string, number>, keep: (status: number) => boolean): number {
  return Object.entries(statuses).reduce((n, [code, count]) => n + (keep(Number(code)) ? count : 0), 0);
}

/** The part of a bucket an effect takes (see Weight). Undefined when nothing is left. */
function measureOf(bucket: LiveBucket, weight: Weight): Measure | undefined {
  const dropped = (code: number): boolean => (weight === 'handled' ? REJECTED_STATUSES.has(code) : weight === 'found' && code === 404);
  const removed = weight === 'all' ? 0 : statusCount(bucket.statuses, dropped);
  const count = bucket.count - removed;
  if (count <= 0) return undefined;
  const share = count / bucket.count;
  const scale = (n: number): number => (removed ? Math.round(n * share) : n);
  return {
    count,
    errors: Math.min(bucket.errors, count),
    timed: scale(bucket.timed),
    maxMs: bucket.maxMs,
    hist: bucket.hist.map(scale),
    statuses: removed ? Object.fromEntries(Object.entries(bucket.statuses).filter(([code]) => !dropped(Number(code)))) : bucket.statuses,
    first: bucket.firstTs,
    last: bucket.lastTs,
  };
}

interface Part {
  basis: LinkBasis;
  note?: string;
  /** kind|collector: two witnesses of the same traffic must not be added up. */
  key: string;
  connect: boolean;
  service: string;
  collector: string;
  measure: Measure;
}

function sum(parts: Part[]): Measure {
  const total: Measure = { count: 0, errors: 0, timed: 0, maxMs: 0, hist: new Array<number>(DURATION_BOUNDS_MS.length + 1).fill(0), statuses: {}, first: '', last: '' };
  for (const { measure: m } of parts) {
    total.count += m.count;
    total.errors += m.errors;
    total.timed += m.timed;
    total.maxMs = Math.max(total.maxMs, m.maxMs);
    m.hist.forEach((v, i) => (total.hist[i] = (total.hist[i] ?? 0) + v));
    for (const [code, n] of Object.entries(m.statuses)) total.statuses[code] = (total.statuses[code] ?? 0) + n;
  }
  return total;
}

/** The witness that saw the most (contract F). */
function loudest(parts: Part[]): Measure {
  const byKey = new Map<string, Part[]>();
  for (const part of parts) {
    const list = byKey.get(part.key);
    if (list) list.push(part);
    else byKey.set(part.key, [part]);
  }
  let best: Measure | undefined;
  for (const key of [...byKey.keys()].sort(compareStrings)) {
    const total = sum(byKey.get(key)!);
    if (!best || total.count > best.count || (total.count === best.count && total.timed > best.timed)) best = total;
  }
  return best ?? sum([]);
}

function quantile(m: Measure, q: number): number | undefined {
  if (!m.timed) return undefined;
  const target = Math.max(1, Math.ceil(q * m.timed));
  let seen = 0;
  for (let i = 0; i < m.hist.length; i++) {
    seen += m.hist[i]!;
    if (seen >= target) return DURATION_BOUNDS_MS[i] ?? m.maxMs;
  }
  return m.maxMs;
}

interface Summary extends LiveStats {
  basis: LinkBasis;
  note?: string;
}

function summarize(parts: Part[]): Summary {
  const calls = parts.filter((p) => !p.connect);
  const basis = BASES.find((b) => calls.some((p) => p.basis === b)) ?? BASES.find((b) => parts.some((p) => p.basis === b)) ?? 'direct';
  const counted = calls.filter((p) => p.basis === basis);
  const main = loudest(counted);
  const connects = loudest(parts.filter((p) => p.connect)).count;
  const stats: Summary = { count: main.count, errors: main.errors, statuses: {}, sources: [], services: [], basis };
  if (connects) stats.connects = connects;
  const firsts = parts.map((p) => p.measure.first).sort(compareStrings);
  const lasts = parts.map((p) => p.measure.last).sort(compareStrings);
  if (firsts.length) stats.firstSeen = firsts[0]!;
  if (lasts.length) stats.lastSeen = lasts[lasts.length - 1]!;
  const p50 = quantile(main, 0.5);
  const p95 = quantile(main, 0.95);
  if (p50 !== undefined) stats.p50Ms = p50;
  if (p95 !== undefined) stats.p95Ms = p95;
  if (main.timed) stats.maxMs = main.maxMs;
  stats.statuses = Object.fromEntries(Object.entries(main.statuses).sort(([a], [b]) => compareStrings(a, b)));
  stats.sources = [...new Set(parts.map((p) => p.collector))].sort(compareStrings);
  stats.services = [...new Set(parts.map((p) => p.service))].sort(compareStrings);
  const note = counted.find((p) => p.note)?.note;
  const extra = calls.filter((p) => p.basis !== basis);
  const notes = [basis === 'direct' ? undefined : note, extra.length ? `plus ${sum(extra).count} calls seen that only might be this link` : undefined];
  if (notes.some(Boolean)) stats.note = notes.filter(Boolean).join('; ');
  return stats;
}

function liveStats(summary: Summary): LiveStats {
  const { basis: _basis, note: _note, ...stats } = summary;
  return stats;
}

interface Trace {
  id: string;
  ts: string;
}

function observationOf(bucket: LiveBucket): Observation {
  const observation = {
    ts: bucket.lastTs,
    source: { collector: bucket.collector, service: bucket.service, ...(bucket.runtime ? { runtime: bucket.runtime } : {}) },
    kind: bucket.kind,
  } as Observation;
  for (const key of ['method', 'scheme', 'host', 'port', 'route', 'path'] as const) {
    if (bucket[key] !== undefined) Object.assign(observation, { [key]: bucket[key] });
  }
  const codes = Object.keys(bucket.statuses).sort(compareStrings);
  const status = Number(codes[0]);
  if (Number.isInteger(status)) observation.status = status;
  else if (codes[0]) observation.error = codes[0];
  observation.ok = bucket.errors < bucket.count;
  if (bucket.attrs) observation.attrs = { ...bucket.attrs };
  observation.count = bucket.count;
  return observation;
}

interface Group {
  group: UnmatchedGroup;
  rank: number;
}

/** Which sample explains an unmatched group best: a known webhook sender, then anything but a 404. */
function sampleRank(o: Observation): number {
  const caller = o.attrs?.caller;
  if (caller && Object.hasOwn(CALLER_HOSTS, caller)) return 2;
  return o.status === 404 ? 0 : 1;
}

export const matchOverlay: MatchOverlay = ({ system, snapshot, config = {}, now }) => {
  const graph = new SystemGraph(system, config);
  const attributor = new Attributor(graph, snapshot.buckets);

  const links = new Map<string, Part[]>();
  const nodes = new Map<string, Part[]>();
  const liveOnly = new Map<string, { kind: string; from: string; to: string; parts: Part[]; sample: Observation }>();
  const unmatched = new Map<string, Group>();
  const totals = { observations: 0, attributed: 0, unmatched: 0, ignored: 0 };
  const doubts: Doubt[] = [];

  const ignorable = (s: Subject): Ignorable => ({
    service: s.service,
    ...(s.host !== undefined ? { host: s.host } : {}),
    ...((s.route ?? s.path) !== undefined ? { path: (s.route ?? s.path)! } : {}),
  });
  const push = (map: Map<string, Part[]>, key: string, part: Part): void => {
    const list = map.get(key);
    if (list) list.push(part);
    else map.set(key, [part]);
  };

  for (const bucket of snapshot.buckets) {
    totals.observations += bucket.count;
    if (isIgnoredByConfig(ignorable(bucket), config.ignore)) {
      totals.ignored += bucket.count;
      continue;
    }
    const result = attributor.attribute(bucket);
    if (result.doubts) doubts.push(...result.doubts);
    if (result.unmatched) totals.unmatched += bucket.count;
    else totals.attributed += bucket.count;

    for (const effect of result.effects) {
      const measure = measureOf(bucket, effect.type === 'node' ? 'all' : effect.weight);
      if (!measure) continue;
      const part: Part = {
        basis: effect.type === 'link' ? effect.basis : 'direct',
        key: `${bucket.kind}|${bucket.collector}`,
        connect: bucket.kind === 'connect',
        service: bucket.service,
        collector: bucket.collector,
        measure,
      };
      if (effect.type === 'link') {
        if (effect.note) part.note = effect.note;
        push(links, effect.linkId, part);
      } else if (effect.type === 'node') push(nodes, effect.nodeId, part);
      else {
        const id = liveOnlyId(effect);
        const sample = observationOf(bucket);
        const entry = liveOnly.get(id);
        if (!entry) liveOnly.set(id, { kind: effect.kind, from: effect.from, to: effect.to, parts: [part], sample });
        else {
          entry.parts.push(part);
          if (sample.ts > entry.sample.ts) entry.sample = sample;
        }
      }
    }

    if (result.unmatched) {
      const { reason, candidates } = result.unmatched;
      const path = bucket.route ?? bucket.path;
      const key = JSON.stringify([reason, bucket.kind, bucket.service, bucket.method ?? '', bucket.host ?? '', path ?? '']);
      const sample = observationOf(bucket);
      const rank = sampleRank(sample);
      let entry = unmatched.get(key);
      if (!entry) {
        const group: UnmatchedGroup = { reason, kind: bucket.kind, service: bucket.service, count: 0, lastSeen: bucket.lastTs, sample };
        if (bucket.method) group.method = bucket.method;
        if (bucket.host) group.host = bucket.host;
        if (path !== undefined) group.path = path;
        if (candidates) group.candidates = candidates;
        unmatched.set(key, (entry = { group, rank }));
      } else if (rank > entry.rank || (rank === entry.rank && sample.ts > entry.group.sample.ts)) {
        entry.group.sample = sample;
        entry.rank = rank;
      }
      entry.group.count += bucket.count;
      if (bucket.lastTs > entry.group.lastSeen) entry.group.lastSeen = bucket.lastTs;
    }
  }

  // Trace ids (and newer samples) come from the ring, attributed the same way.
  const linkTraces = new Map<string, Trace[]>();
  const onlyTraces = new Map<string, Trace[]>();
  const spread = new Map<string, Set<string>>();
  // Ties in time are broken by content, so the order of arrival never shows.
  const ring = [...snapshot.recent].sort((a, b) => compareStrings(a.ts, b.ts) || compareStrings(JSON.stringify(a), JSON.stringify(b)));
  for (const o of ring) {
    const subject: Subject = { ...o, service: o.source.service };
    if (isIgnoredByConfig(ignorable(subject), config.ignore)) continue;
    for (const effect of attributor.attribute(subject).effects) {
      if (effect.type === 'node') continue;
      if (effect.type === 'link' && effect.weight === 'handled' && o.status !== undefined && REJECTED_STATUSES.has(o.status)) continue;
      const id = effect.type === 'link' ? effect.linkId : liveOnlyId(effect);
      if (effect.type === 'liveOnly') {
        const entry = liveOnly.get(id);
        if (entry && o.ts >= entry.sample.ts) entry.sample = o;
      }
      if (!o.traceId) continue;
      const map = effect.type === 'link' ? linkTraces : onlyTraces;
      const list = map.get(id);
      if (list) list.push({ id: o.traceId, ts: o.ts });
      else map.set(id, [{ id: o.traceId, ts: o.ts }]);
      const seen = spread.get(o.traceId);
      if (seen) seen.add(id);
      else spread.set(o.traceId, new Set([id]));
    }
  }
  /** Traces that cross the most links first, so end-to-end correlation survives the cap. */
  const traceIds = (list: Trace[] | undefined): string[] | undefined => {
    if (!list) return undefined;
    const newest = new Map<string, string>();
    for (const t of list) if (t.ts > (newest.get(t.id) ?? '')) newest.set(t.id, t.ts);
    return [...newest.keys()]
      .sort((a, b) => spread.get(b)!.size - spread.get(a)!.size || compareStrings(newest.get(b)!, newest.get(a)!) || compareStrings(a, b))
      .slice(0, MAX_TRACES);
  };

  const linkStats: Record<string, LinkLiveStats> = {};
  for (const id of [...links.keys()].sort(compareStrings)) {
    const stats: LinkLiveStats = { linkId: id, ...summarize(links.get(id)!) };
    const traces = traceIds(linkTraces.get(id));
    if (traces) stats.traces = traces;
    linkStats[id] = stats;
  }

  const nodeStats: Record<string, NodeLiveStats> = {};
  for (const id of [...nodes.keys()].sort(compareStrings)) {
    const stats = liveStats(summarize(nodes.get(id)!));
    nodeStats[id] = { nodeId: id, invocations: stats.count, ...stats };
  }

  const only: LiveOnlyLink[] = [...liveOnly.keys()].sort(compareStrings).map((id) => {
    const entry = liveOnly.get(id)!;
    const link: LiveOnlyLink = { id, from: entry.from, to: entry.to, kind: entry.kind, stats: liveStats(summarize(entry.parts)), sample: entry.sample };
    const traces = traceIds(onlyTraces.get(id));
    if (traces) link.traces = traces;
    return link;
  });

  const referenced = new Set(only.flatMap((l) => [l.from, l.to]));
  const coverage = new Coverage(graph, snapshot.claims, snapshot.window, config.minCoverage);
  const covered = { nodes: coverage.nodes(), links: coverage.links(system) };
  applyDoubts(graph, system, covered, doubts);

  const overlay: Omit<LiveOverlay, 'issues'> = {
    version: LIVE_VERSION,
    generatedAt: now,
    revision: snapshot.revision,
    window: { ...snapshot.window },
    links: linkStats,
    nodes: nodeStats,
    liveNodes: [...attributor.liveNodes.values()].filter((n) => referenced.has(n.id)).sort((a, b) => compareStrings(a.id, b.id)),
    liveOnly: only,
    coverage: covered,
    unmatched: [...unmatched.keys()].sort(compareStrings).map((k) => unmatched.get(k)!.group),
    totals,
  };
  return { ...overlay, issues: liveIssues(system, overlay, config) };
};
