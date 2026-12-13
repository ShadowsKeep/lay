/**
 * What the sources could have seen. Silence only means something where coverage is 'exact', so every rule
 * here errs toward 'partial'.
 */
import { compareStrings } from '../model/types.js';
import type { SystemLink, SystemModel, SystemNode } from '../system/types.js';
import { attrString, type SystemGraph } from './graph.js';
import {
  DEFAULT_MIN_COVERAGE,
  LINK_OBSERVERS,
  type CoverageClaim,
  type CoverageSpan,
  type LinkCoverage,
  type LiveOverlay,
  type NodeCoverage,
  type ResolvedWindow,
  type RuntimeKind,
} from './types.js';

export type Interval = [number, number];

export function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Interval[] = [];
  for (const [from, to] of sorted) {
    const last = out[out.length - 1];
    if (last && from <= last[1] + 1000) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

export function intersectIntervals(a: Interval[], b: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [a1, a2] of a) {
    for (const [b1, b2] of b) {
      const from = Math.max(a1, b1);
      const to = Math.min(a2, b2);
      if (from < to) out.push([from, to]);
    }
  }
  return mergeIntervals(out);
}

export const totalMs = (intervals: Interval[]): number => intervals.reduce((sum, [a, b]) => sum + (b - a), 0);

export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 120) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours <= 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

interface Claimant {
  claim: CoverageClaim;
  interval: Interval;
  /** Reporter's own code (nested packages excluded). */
  scope: ReadonlySet<string>;
  served: ReadonlySet<string>;
}

const EMPTY: ReadonlySet<string> = new Set();
const OUTBOUND = ['http-out', 'navigation', 'data-read', 'data-write', 'connect'];
const RUNS = ['function-run', 'job'];
const SCREEN_KINDS: ReadonlySet<string> = new Set(['screen', 'layout', 'component']);
const SERVER_KINDS: ReadonlySet<string> = new Set(['endpoint', 'function']);
const NORMALIZED_AWAY = 'declared path is altered by normalization';

const sees = (claim: CoverageClaim, kinds: readonly string[]): boolean => claim.sees.some((k) => kinds.includes(k));

/** Function claims that list their subjects cover only those. */
function lists(claim: CoverageClaim, node: SystemNode | undefined): boolean {
  if (!claim.functions && !claim.functionIds) return true;
  if (node?.kind !== 'function') return true;
  const id = attrString(node, 'universalIdentifier');
  return (id !== undefined && !!claim.functionIds?.includes(id)) || !!claim.functions?.includes(node.name);
}

export class Coverage {
  private readonly claimants: Claimant[] = [];
  private readonly windowMs: number;
  private readonly screenPackages = new Map<string, boolean>();

  constructor(
    private readonly graph: SystemGraph,
    claims: CoverageClaim[],
    window: ResolvedWindow,
    private readonly minCoverage: number = DEFAULT_MIN_COVERAGE,
  ) {
    const from = Date.parse(window.from);
    const to = Date.parse(window.to);
    this.windowMs = Math.max(1, to - from);
    for (const claim of claims) {
      const start = Math.max(from, Date.parse(claim.from));
      const end = Math.min(to, Date.parse(claim.to));
      if (!(start <= end)) continue;
      const reporter = graph.resolveReporter(claim.service);
      // A reporter that cannot be placed still shows up in `by`, but covers nothing.
      const id = reporter?.id;
      this.claimants.push({
        claim,
        interval: [start, end],
        scope: id ? graph.ownScope(id) : EMPTY,
        served: id ? graph.ownServed(id) : EMPTY,
      });
    }
  }

  /** `required`: groups that must all cover the same time (browser and server). Each group is a union. */
  private span(required: Claimant[][], limit?: string): CoverageSpan {
    const all = required.flat();
    const by = [...new Set(all.map((c) => c.claim.collector as string))].sort(compareStrings);
    if (!all.length) return { level: 'none', exact: [], by, why: 'no source covers this' };
    let exact: Interval[] | undefined;
    for (const group of required) {
      const own = mergeIntervals(group.filter((c) => c.claim.completeness === 'exact').map((c) => c.interval));
      exact = exact === undefined ? own : intersectIntervals(exact, own);
    }
    exact = limit ? [] : (exact ?? []);
    const covered = totalMs(exact);
    const span: CoverageSpan = {
      level: covered >= this.minCoverage * this.windowMs ? 'exact' : 'partial',
      exact: exact.map(([a, b]) => [new Date(a).toISOString(), new Date(b).toISOString()]),
      by,
    };
    if (span.level === 'exact') return span;
    if (limit) span.why = limit;
    else if (covered > 0) span.why = `source active ${formatDuration(covered)} of ${formatDuration(this.windowMs)}`;
    else if (required.length > 1 && required.some((g) => !g.length)) span.why = 'only one of browser and server is covered';
    else if (all.every((c) => c.claim.completeness !== 'exact')) {
      span.why = `only ${[...new Set(all.map((c) => c.claim.completeness))].sort(compareStrings).join(' / ')} sources`;
    } else span.why = 'browser and server were not active at the same time';
    return span;
  }

  private inScreenPackage(id: string): boolean {
    let value = this.screenPackages.get(id);
    if (value === undefined) this.screenPackages.set(id, (value = this.graph.screenPackage(id)));
    return value;
  }

  /** Split outbound claims by the runtime the code at `from` runs in. */
  private byRuntime(from: SystemNode, claimants: Claimant[]): Claimant[][] {
    if (!this.inScreenPackage(from.id)) return [claimants];
    const of = (runtimes: RuntimeKind[]): Claimant[] => claimants.filter((c) => c.claim.runtime !== undefined && runtimes.includes(c.claim.runtime));
    if (SCREEN_KINDS.has(from.kind)) return [of(['browser', 'mobile'])];
    if (SERVER_KINDS.has(from.kind)) return [of(['server'])];
    const mobile = of(['mobile']);
    // An Expo app: its screens are what calls out.
    if (mobile.length) return [mobile];
    return [of(['browser']), of(['server'])];
  }

  private guard(...ids: string[]): string | undefined {
    return ids.some((id) => this.graph.endpointsById.get(id)?.survivesNormalization === false) ? NORMALIZED_AWAY : undefined;
  }

  link(link: SystemLink): LinkCoverage | undefined {
    const observers = Object.hasOwn(LINK_OBSERVERS, link.kind) ? LINK_OBSERVERS[link.kind] : undefined;
    if (!observers) return undefined;
    if (link.kind === 'connects' && link.attrs?.protocol !== 'http' && link.attrs?.protocol !== 'https') return undefined;
    const from = this.graph.nodes.get(link.from);
    const to = this.graph.nodes.get(link.to);
    if (!from || !to) return undefined;
    const external = from.kind === 'external';

    const atTo = this.claimants.filter((c) => c.served.has(to.id) && sees(c.claim, observers.atTo) && lists(c.claim, to));
    // An endpoint's own side of a link is what its server receives.
    const endpointFrom = from.kind === 'endpoint' && (link.kind === 'webhook' || link.kind === 'triggers');
    const atFrom = this.claimants.filter((c) =>
      endpointFrom ? c.served.has(from.id) && c.claim.sees.includes('http-in') : c.scope.has(from.id) && sees(c.claim, observers.atFrom),
    );

    // externalOnly sources prove absence only for senders outside the system.
    const usable = (list: Claimant[]): Claimant[] =>
      external ? list : list.map((c) => (c.claim.externalOnly && c.claim.completeness === 'exact' ? { ...c, claim: { ...c.claim, completeness: 'lower-bound' as const } } : c));

    let groups: Claimant[][];
    if (link.kind === 'http' && !external) {
      // Absence is proven by watching the caller; a quiet server does not tell who did not call.
      groups = this.byRuntime(from, usable(atFrom));
      if (!groups.flat().length && atTo.length) groups = [atTo.map((c) => ({ ...c, claim: { ...c.claim, completeness: 'lower-bound' as const } }))];
    } else if (atTo.length || external) {
      groups = [usable([...atTo, ...atFrom.filter((c) => !atTo.includes(c))])];
    } else {
      groups = this.byRuntime(from, usable(atFrom));
    }
    return { linkId: link.id, ...this.span(groups, this.guard(link.from, link.to)) };
  }

  links(system: SystemModel): LiveOverlay['coverage']['links'] {
    const out: LiveOverlay['coverage']['links'] = {};
    for (const link of [...system.links].sort((a, b) => compareStrings(a.id, b.id))) {
      const coverage = this.link(link);
      if (coverage) out[link.id] = coverage;
    }
    return out;
  }

  nodes(): LiveOverlay['coverage']['nodes'] {
    const inbound = new Map<string, Claimant[]>();
    const outbound = new Map<string, Claimant[]>();
    const runs = new Map<string, Claimant[]>();
    const note = (map: Map<string, Claimant[]>, id: string, claimant: Claimant): void => {
      const list = map.get(id);
      if (list) list.push(claimant);
      else map.set(id, [claimant]);
    };
    for (const c of this.claimants) {
      if (c.claim.sees.includes('http-in')) for (const id of c.served) note(inbound, id, c);
      if (sees(c.claim, OUTBOUND)) for (const id of c.scope) note(outbound, id, c);
      if (sees(c.claim, RUNS)) {
        for (const id of c.served) if (this.graph.nodes.get(id)?.kind === 'function' && lists(c.claim, this.graph.nodes.get(id))) note(runs, id, c);
      }
    }
    const out: Record<string, NodeCoverage> = {};
    const ids = [...new Set([...inbound.keys(), ...outbound.keys(), ...runs.keys()])].sort(compareStrings);
    for (const id of ids) {
      const node = this.graph.nodes.get(id);
      if (!node) continue;
      const out_ = outbound.get(id) ?? [];
      out[id] = {
        nodeId: id,
        inbound: this.span([inbound.get(id) ?? []], this.guard(id)),
        outbound: this.span(out_.length ? this.byRuntime(node, out_) : [out_]),
        runs: this.span([runs.get(id) ?? []]),
      };
    }
    return out;
  }
}
