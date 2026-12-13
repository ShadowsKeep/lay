/**
 * `lay test --live`: check the user map's live assertions against what was seen. Passing needs proof;
 * failing needs proof of absence (exact coverage); everything else is "unobservable".
 */
import { compareStrings, type Evidence } from '../model/types.js';
import { mapTestReport } from '../system/packs/map/report.js';
import type { SystemLink, SystemModel } from '../system/types.js';
import { formatDuration, intersectIntervals, totalMs, type Interval } from './coverage.js';
import { SystemGraph } from './graph.js';
import { matchOverlay } from './match.js';
import { isRecord } from './normalize.js';
import { resolveWindow } from './store.js';
import {
  DEFAULT_MIN_COVERAGE,
  LIVE_VERSION,
  WINDOW_PRESETS,
  type CoverageSpan,
  type LinkBasis,
  type LiveAssertionResult,
  type LiveAssertionStatus,
  type LiveConfig,
  type LiveFlowSpec,
  type LiveMapFinding,
  type LiveOverlay,
  type LiveStore,
  type LiveTestFile,
  type LiveTestOptions,
  type LiveTestReport,
  type LiveTestReportFn,
  type ResolvedWindow,
  type WindowPreset,
} from './types.js';

const MAX_HOPS = 3;
const FILE_NODE_PREFIX = 'map:file:';
/** Kinds that only traffic of the same kind can prove. */
const OWN_KINDS: ReadonlySet<string> = new Set(['reads', 'writes', 'navigates']);

const isPreset = (value: unknown): value is WindowPreset => typeof value === 'string' && Object.hasOwn(WINDOW_PRESETS, value);

/** Flows as the map pack publishes them: JSON strings on its file nodes. */
export function flowsOf(system: SystemModel): LiveFlowSpec[] {
  const out: LiveFlowSpec[] = [];
  for (const node of [...system.nodes].sort((a, b) => compareStrings(a.id, b.id))) {
    if (!node.id.startsWith(FILE_NODE_PREFIX)) continue;
    const raw: unknown = node.attrs?.liveFlows;
    for (const item of Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []) {
      let value: unknown = item;
      try {
        if (typeof item === 'string') value = JSON.parse(item);
      } catch {
        continue;
      }
      for (const spec of Array.isArray(value) ? value : [value]) {
        if (!isRecord(spec) || typeof spec.name !== 'string' || !Array.isArray(spec.steps)) continue;
        const steps = spec.steps.filter((s): s is string => typeof s === 'string');
        if (steps.length < 2) continue;
        const flow: LiveFlowSpec = {
          name: spec.name,
          file: typeof spec.file === 'string' ? spec.file : node.id.slice(FILE_NODE_PREFIX.length),
          line: typeof spec.line === 'number' ? spec.line : 1,
          steps,
        };
        if (isPreset(spec.within)) flow.within = spec.within;
        if (typeof spec.minCount === 'number') flow.minCount = spec.minCount;
        if (spec.correlate === true) flow.correlate = true;
        out.push(flow);
      }
    }
  }
  return out;
}

/** Links the user map asks live proof for. A confirmed one is merged into the detected link, so go by attrs. */
export function liveAssertionLinks(system: SystemModel, all = false): SystemLink[] {
  return system.links.filter((l) => l.attrs?.intended === true && (all || l.attrs.live === true || !!l.attrs.liveWithin || !!l.attrs.liveMinCount));
}

interface Traffic {
  count: number;
  errors: number;
  connects: number;
  lastSeen?: string;
  traces: Set<string>;
  linkIds: string[];
}

const noTraffic = (): Traffic => ({ count: 0, errors: 0, connects: 0, traces: new Set(), linkIds: [] });

type Seen = Record<LinkBasis, Traffic>;

interface Pair {
  from: string;
  to: string;
  kind?: string;
  anyKind: boolean;
  optional: boolean;
  within?: WindowPreset;
  minCount?: number;
  missing?: boolean;
  linkId?: string;
}

interface Verdict {
  status: LiveAssertionStatus;
  message: string;
  observed: number;
  errors: number;
  lastSeen?: string;
  basis?: LinkBasis;
  traces: Set<string>;
}

const calls = (n: number): string => `${n} call${n === 1 ? '' : 's'}`;

class Checker {
  private readonly graph: SystemGraph;
  private readonly now: number;
  private readonly windowMs: number;
  private readonly minCoverage: number;

  constructor(
    system: SystemModel,
    private readonly overlay: LiveOverlay,
    window: ResolvedWindow,
    private readonly options: LiveTestOptions,
  ) {
    this.graph = new SystemGraph(system);
    this.now = Date.parse(window.to);
    this.windowMs = this.now - Date.parse(window.from);
    this.minCoverage = options.minCoverage ?? DEFAULT_MIN_COVERAGE;
  }

  private kindFits(declared: string | undefined, seen: string): boolean {
    if (declared === undefined || declared === 'reaches') return true;
    return OWN_KINDS.has(declared) ? seen === declared : !OWN_KINDS.has(seen);
  }

  private static take(into: Traffic, stats: { count: number; errors: number; connects?: number; lastSeen?: string }, traces: string[] | undefined, id: string): void {
    into.count += stats.count;
    into.errors += stats.errors;
    into.connects += stats.connects ?? 0;
    if (stats.lastSeen && (!into.lastSeen || stats.lastSeen > into.lastSeen)) into.lastSeen = stats.lastSeen;
    for (const trace of traces ?? []) into.traces.add(trace);
    into.linkIds.push(id);
  }

  /** Everything seen from inside `from` to inside `to`, by basis. */
  private between(pair: Pair, from: ReadonlySet<string>, to: ReadonlySet<string>): Seen {
    const seen: Seen = { direct: noTraffic(), derived: noTraffic(), shared: noTraffic() };
    for (const link of this.staticLinks()) {
      const stats = this.overlay.links[link.id];
      if (stats && from.has(link.from) && to.has(link.to) && this.kindFits(pair.kind, link.kind)) {
        Checker.take(seen[stats.basis], stats, stats.traces, link.id);
      }
    }
    for (const link of this.overlay.liveOnly) {
      if (from.has(link.from) && to.has(link.to) && this.kindFits(pair.kind, link.kind)) Checker.take(seen.direct, link.stats, link.traces, link.id);
    }
    return seen;
  }

  private links_?: SystemLink[];
  private staticLinks(): SystemLink[] {
    return (this.links_ ??= [...this.graph.linksFrom.values()].flat().sort((a, b) => compareStrings(a.id, b.id)));
  }

  /** Static paths of at most MAX_HOPS non-map links. */
  private paths(from: ReadonlySet<string>, to: ReadonlySet<string>): SystemLink[][] {
    const out: SystemLink[][] = [];
    const walk = (node: string, path: SystemLink[], visited: Set<string>): void => {
      for (const link of this.graph.linksFrom.get(node) ?? []) {
        if (out.length >= 500 || visited.has(link.to)) continue;
        const next = [...path, link];
        if (to.has(link.to)) out.push(next);
        else if (next.length < MAX_HOPS) walk(link.to, next, new Set([...visited, link.to]));
      }
    };
    for (const start of [...from].sort(compareStrings)) walk(start, [], new Set([start]));
    return out;
  }

  /** A route whose every hop carried traffic: as strong as its weakest hop. */
  private viaPath(paths: SystemLink[][]): Seen {
    const seen: Seen = { direct: noTraffic(), derived: noTraffic(), shared: noTraffic() };
    const rank: LinkBasis[] = ['direct', 'derived', 'shared'];
    for (const path of paths) {
      if (path.length < 2) continue;
      const hops = path.map((l) => this.overlay.links[l.id]);
      if (hops.some((h) => !h || (!h.count && !h.connects))) continue;
      const basis = rank[Math.max(...hops.map((h) => rank.indexOf(h!.basis)))]!;
      const count = Math.min(...hops.map((h) => h!.count));
      const into = seen[basis];
      if (count < into.count) continue;
      const lastSeen = hops.map((h) => h!.lastSeen!).sort(compareStrings)[0]!;
      seen[basis] = {
        count,
        errors: Math.max(...hops.map((h) => h!.errors)),
        connects: count ? 0 : 1,
        lastSeen,
        traces: hops.map((h) => new Set(h!.traces)).reduce((a, b) => new Set([...a].filter((t) => b.has(t)))),
        linkIds: path.map((l) => l.id),
      };
    }
    return seen;
  }

  /** Was the period watched well enough that silence means "it did not happen"? */
  private absence(span: CoverageSpan | undefined, periodMs: number): { proven: boolean; why: string } {
    if (!span) return { proven: false, why: 'no source covers this' };
    const exact: Interval[] = span.exact.map(([a, b]) => [Date.parse(a), Date.parse(b)]);
    const covered = totalMs(intersectIntervals(exact, [[this.now - periodMs, this.now]]));
    if (covered >= this.minCoverage * periodMs) return { proven: true, why: '' };
    return {
      proven: false,
      why: span.why ?? (covered ? `source active ${formatDuration(covered)} of the last ${formatDuration(periodMs)}` : 'no source covers this period'),
    };
  }

  /**
   * Traffic is per process: when the one that contains `from` was seen reaching `to`, the call may well have
   * been made by `from`, which therefore cannot be said to be quiet.
   */
  private holder(pair: Pair, from: ReadonlySet<string>, to: ReadonlySet<string>, periodMs: number): string | undefined {
    const seen = [
      ...this.staticLinks().map((l) => ({ kind: l.kind, from: l.from, to: l.to, stats: this.overlay.links[l.id] })),
      ...this.overlay.liveOnly.map((l) => ({ kind: l.kind, from: l.from, to: l.to, stats: l.stats })),
    ];
    for (const { kind, stats, ...ends } of seen) {
      // Only calls a piece of code makes: what triggers or sends to it is told apart by other means.
      if (kind === 'triggers' || kind === 'webhook' || !stats?.lastSeen || Date.parse(stats.lastSeen) < this.now - periodMs) continue;
      if (!to.has(ends.to) || from.has(ends.from) || !this.kindFits(pair.kind, kind)) continue;
      for (const service of stats.services) {
        const process = this.graph.resolveReporter(service)?.id;
        if (process && this.graph.served(process).has(pair.from)) {
          return `"${this.name(process)}" was seen making this call; traffic cannot tell whether "${this.name(pair.from)}" did`;
        }
      }
    }
    return undefined;
  }

  private proveAbsence(pair: Pair, from: ReadonlySet<string>, to: ReadonlySet<string>, paths: SystemLink[][], periodMs: number): { proven: boolean; why: string } {
    const holder = this.holder(pair, from, to, periodMs);
    if (holder) return { proven: false, why: holder };
    const own = pair.linkId ? this.overlay.coverage.links[pair.linkId] : undefined;
    if (own) return this.absence(own, periodMs);
    const direct = this.staticLinks().filter((l) => from.has(l.from) && to.has(l.to) && this.kindFits(pair.kind, l.kind));
    const coverage = this.overlay.coverage;
    if (!pair.anyKind && direct.length) {
      let why = '';
      for (const link of direct) {
        const result = this.absence(coverage.links[link.id], periodMs);
        if (!result.proven) why = result.why;
      }
      return { proven: !why, why };
    }
    if (pair.anyKind && paths.length) {
      // Absent only if every route has a hop that was watched and stayed quiet.
      for (const path of paths) {
        let broken = false;
        let why = '';
        for (const hop of path) {
          const stats = this.overlay.links[hop.id];
          if (stats && (stats.count || stats.connects)) continue;
          const result = this.absence(coverage.links[hop.id], periodMs);
          if (result.proven) broken = true;
          else why = result.why;
        }
        if (!broken) return { proven: false, why: why || 'a route between them carried traffic, but not provably this connection' };
      }
      return { proven: true, why: '' };
    }
    const source = this.graph.nodes.get(pair.from);
    if (source?.kind === 'external') return this.absence(coverage.nodes[pair.to]?.inbound, periodMs);
    if (source?.kind === 'scheduler' || source?.kind === 'object') return this.absence(coverage.nodes[pair.to]?.runs, periodMs);
    return this.absence(coverage.nodes[pair.from]?.outbound, periodMs);
  }

  check(pair: Pair): Verdict {
    const from = this.graph.scope(pair.from);
    const to = this.graph.scope(pair.to);
    let seen = this.between(pair, from, to);
    const nothing = (s: Seen): boolean => !s.direct.linkIds.length && !s.derived.linkIds.length && !s.shared.linkIds.length;
    const paths = pair.anyKind ? this.paths(from, to) : [];
    let viaPath = false;
    if (pair.anyKind && nothing(seen)) {
      seen = this.viaPath(paths);
      viaPath = !nothing(seen);
    }

    const minCount = pair.minCount ?? 1;
    const withinMs = pair.within ? WINDOW_PRESETS[pair.within] : undefined;
    const periodMs = withinMs ?? this.windowMs;
    // Direct and derived traffic can describe the same calls, so they are not added.
    const useDirect = seen.direct.count > 0 || this.options.strict;
    const proof = useDirect ? seen.direct : seen.derived;
    const basis: LinkBasis = useDirect ? 'direct' : 'derived';
    const fresh = !!proof.lastSeen && Date.parse(proof.lastSeen) >= this.now - periodMs;
    const found: Pick<Verdict, 'observed' | 'errors' | 'traces'> & Partial<Verdict> = {
      observed: proof.count,
      errors: proof.errors,
      traces: proof.traces,
      ...(proof.lastSeen ? { lastSeen: proof.lastSeen } : {}),
      ...(proof.count ? { basis } : {}),
    };
    const verdict = (status: LiveAssertionStatus, message: string): Verdict => ({ ...found, status, message });
    const note = `${viaPath ? ' over several hops' : ''}${pair.missing ? '; static analysis found no such connection' : ''}`;

    if (proof.count >= minCount && fresh) {
      // A pass resting on inference says so: lay chose this link, the traffic did not name it.
      const inferred = basis === 'derived' ? '; inferred, not identified by the traffic itself (--strict rejects this)' : '';
      return verdict('pass', `${calls(proof.count)}, last at ${proof.lastSeen}${note}${inferred}`);
    }

    const weak: string[] = [];
    if (seen.shared.count) weak.push(`${calls(seen.shared.count)} that could belong to another link`);
    if (this.options.strict && seen.derived.count) weak.push(`${calls(seen.derived.count)} only inferred (strict)`);
    const connects = seen.direct.connects + seen.derived.connects + seen.shared.connects;
    if (connects && !proof.count) weak.push(`${connects} connection${connects === 1 ? '' : 's'} with no request seen`);
    if (weak.length) {
      found.observed = seen.shared.count || seen.derived.count;
      found.basis = seen.shared.count ? 'shared' : seen.derived.count ? 'derived' : basis;
      const last = seen.shared.lastSeen ?? seen.derived.lastSeen ?? seen.direct.lastSeen;
      if (last) found.lastSeen = last;
      return verdict('unobservable', `saw ${weak.join(' and ')}; not proof of this link`);
    }

    const got = proof.count ? `saw ${calls(proof.count)}${fresh ? '' : `, none in the last ${pair.within}`}` : 'no traffic';
    const need = minCount > 1 ? `, needs ${minCount}` : '';
    if (pair.optional && !proof.count) return verdict('skip', `optional link, no traffic${note}`);
    if (withinMs !== undefined && withinMs > this.windowMs) {
      return verdict('unobservable', `${got}${need}; the window (${formatDuration(this.windowMs)}) is shorter than ${pair.within}`);
    }
    const result = this.proveAbsence(pair, from, to, paths, periodMs);
    if (result.proven) return verdict('fail', `${got}${need} although the last ${pair.within ?? formatDuration(periodMs)} was fully watched${note}`);
    return verdict('unobservable', `${got}${need}; ${result.why}`);
  }

  name(id: string): string {
    return this.graph.nodes.get(id)?.name ?? id;
  }
}

/** The evidence in a lay file: what the report points at. */
function mapEvidence(system: SystemModel): (link: SystemLink) => Evidence | undefined {
  const files = new Set(system.nodes.filter((n) => n.id.startsWith(FILE_NODE_PREFIX)).map((n) => n.id.slice(FILE_NODE_PREFIX.length)));
  return (link) => link.evidence.find((e) => files.has(e.file)) ?? link.evidence.find((e) => /(^|[./])lay\.[cm]?[tj]s$/.test(e.file)) ?? link.evidence[0];
}

export const liveTestReport: LiveTestReportFn = (system, overlay, window, options = {}) => {
  const checker = new Checker(system, overlay, window, options);
  const at = mapEvidence(system);
  const results: LiveAssertionResult[] = [];
  const result = (type: 'link' | 'flow', file: string, line: number, label: string, verdict: Verdict): LiveAssertionResult => {
    const out: LiveAssertionResult = { type, file, line, label, status: verdict.status, message: verdict.message, observed: verdict.observed, errors: verdict.errors };
    if (verdict.lastSeen) out.lastSeen = verdict.lastSeen;
    if (verdict.basis) out.basis = verdict.basis;
    return out;
  };

  for (const link of liveAssertionLinks(system, options.all)) {
    const attrs = link.attrs ?? {};
    const pair: Pair = {
      from: link.from,
      to: link.to,
      kind: link.kind,
      anyKind: attrs.anyKind === true || link.kind === 'reaches',
      optional: attrs.optional === true,
      missing: attrs.status === 'missing',
      linkId: link.id,
    };
    if (pair.anyKind) delete pair.kind;
    if (isPreset(attrs.liveWithin)) pair.within = attrs.liveWithin;
    if (typeof attrs.liveMinCount === 'number') pair.minCount = attrs.liveMinCount;
    const evidence = at(link);
    const label = `${checker.name(link.from)} -> ${checker.name(link.to)}${pair.kind ? ` (${pair.kind})` : ''}`;
    const out = result('link', evidence?.file ?? '.', evidence?.line ?? 1, label, checker.check(pair));
    out.linkId = link.id;
    if (pair.within) out.within = pair.within;
    if (pair.minCount) out.minCount = pair.minCount;
    results.push(out);
  }

  for (const flow of options.flows ?? flowsOf(system)) {
    const verdicts: Array<{ label: string; verdict: Verdict }> = [];
    for (let i = 0; i + 1 < flow.steps.length; i++) {
      const pair: Pair = { from: flow.steps[i]!, to: flow.steps[i + 1]!, anyKind: true, optional: false };
      if (flow.within) pair.within = flow.within;
      if (flow.minCount) pair.minCount = flow.minCount;
      verdicts.push({ label: `${checker.name(pair.from)} -> ${checker.name(pair.to)}`, verdict: checker.check(pair) });
    }
    const worst =
      verdicts.find((v) => v.verdict.status === 'fail') ?? verdicts.find((v) => v.verdict.status === 'unobservable');
    const correlated = verdicts.map((v) => v.verdict.traces).reduce((a, b) => new Set([...a].filter((t) => b.has(t)))).size > 0;
    let status: LiveAssertionStatus = worst ? worst.verdict.status : 'pass';
    let message = worst ? `${worst.label}: ${worst.verdict.message}` : `all ${verdicts.length} steps seen`;
    if (status === 'pass' && flow.correlate && !correlated) {
      status = 'unobservable';
      message = 'every step was seen, but no single trace id runs through all of them';
    }
    const out = result('flow', flow.file, flow.line, `flow "${flow.name}"`, {
      status,
      message,
      observed: Math.min(...verdicts.map((v) => v.verdict.observed)),
      errors: verdicts.reduce((n, v) => n + v.verdict.errors, 0),
      traces: new Set(),
    });
    out.correlated = correlated;
    if (flow.within) out.within = flow.within;
    if (flow.minCount) out.minCount = flow.minCount;
    results.push(out);
  }

  return assemble(overlay.generatedAt, window, results, options);
};

function assemble(generatedAt: string, window: ResolvedWindow, results: LiveAssertionResult[], options: LiveTestOptions): LiveTestReport {
  const byFile = new Map<string, LiveAssertionResult[]>();
  for (const result of results) {
    const list = byFile.get(result.file);
    if (list) list.push(result);
    else byFile.set(result.file, [result]);
  }
  const count = (list: LiveAssertionResult[], status: LiveAssertionStatus): number => list.filter((r) => r.status === status).length;
  const files: LiveTestFile[] = [...byFile.keys()].sort(compareStrings).map((file) => {
    const assertions = byFile.get(file)!.sort((a, b) => a.line - b.line || compareStrings(a.label, b.label));
    return {
      file,
      assertions,
      passed: count(assertions, 'pass'),
      failed: count(assertions, 'fail'),
      unobservable: count(assertions, 'unobservable'),
      skipped: count(assertions, 'skip'),
    };
  });
  const failed = count(results, 'fail');
  const unobservable = count(results, 'unobservable');
  return {
    version: LIVE_VERSION,
    generatedAt,
    window: { ...window },
    files,
    passed: count(results, 'pass'),
    failed,
    unobservable,
    skipped: count(results, 'skip'),
    ok: failed === 0 && (!options.requireObservable || unobservable === 0),
  };
}

export interface StoreReportOptions extends LiveTestOptions {
  config?: LiveConfig;
  /** Explicit window for every assertion. Without it each assertion is judged over its own liveWithin. */
  window?: string;
  now: string;
}

/**
 * A live run is a test of the map, so it cannot pass where the map cannot be tested: no map file, a map with
 * no checkable connection, a name nothing has, or nothing to assert. A connection that is only missing from
 * the code does not count here: traffic decides that.
 */
function withMapFindings(system: SystemModel, report: LiveTestReport): LiveTestReport {
  const problems: LiveMapFinding[] = [];
  const warnings: LiveMapFinding[] = [];
  const project = (label: string, message: string): LiveMapFinding => ({ file: '.', line: 1, label, message });
  const pack = system.packs.find((p) => p.name === 'map');
  const tested = mapTestReport(system);
  if (pack?.reason === 'disabled in lay.config.json') problems.push(project('map', 'the map pack is disabled in the config, so there is nothing to check with'));
  else if (tested.noMapFiles) problems.push(project('map', 'no lay.ts or *.lay.ts map files and no @lay comments, so nothing was tested'));
  for (const file of tested.files) {
    for (const a of file.assertions) {
      const finding = { file: file.file, line: a.line, label: a.label, message: a.message ?? a.label };
      // "(map pack)" is the pack having crashed
      if (a.status === 'fail' && (a.unchecked || file.file === '(map pack)')) problems.push(finding);
      else if (a.status === 'warn') warnings.push(finding);
    }
  }
  const results = report.files.flatMap((f) => f.assertions);
  if (!problems.length && !results.some((r) => r.status !== 'skip')) {
    problems.push(
      project(
        'live assertions',
        results.length
          ? 'Every live assertion is optional and had no traffic, so nothing was tested.'
          : 'No live assertions, so nothing was tested. Add `live: true` (or { within, minCount }) to a link or flow in lay.ts, or run with --all.',
      ),
    );
  }
  return {
    ...report,
    ok: report.ok && !problems.length,
    ...(problems.length ? { problems } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

/**
 * The report straight from a store. Without an explicit window every assertion is judged over exactly its
 * own period, so liveMinCount counts only calls within liveWithin.
 */
export function liveReportFromStore(system: SystemModel, store: LiveStore, options: StoreReportOptions): LiveTestReport {
  const { config, window: spec, now, ...testOptions } = options;
  if (testOptions.minCoverage === undefined && config?.minCoverage !== undefined) testOptions.minCoverage = config.minCoverage;
  const run = (label: string): LiveTestReport => {
    const window = resolveWindow(label, now);
    const overlay = matchOverlay({ system, snapshot: store.snapshot(window), now, ...(config ? { config } : {}) });
    return liveTestReport(system, overlay, window, testOptions);
  };
  if (spec !== undefined) return withMapFindings(system, run(spec));

  const periods = [
    ...liveAssertionLinks(system, testOptions.all).map((l) => l.attrs?.liveWithin),
    ...(testOptions.flows ?? flowsOf(system)).map((f) => f.within),
  ].filter(isPreset);
  const widest = periods.sort((a, b) => WINDOW_PRESETS[b] - WINDOW_PRESETS[a])[0] ?? '1h';
  const base = run(widest);
  const reports = new Map<WindowPreset, LiveTestReport>([[widest, base]]);
  const results = base.files.flatMap((f) => f.assertions).map((assertion) => {
    const own = assertion.within;
    if (!own || own === widest) return assertion;
    let report = reports.get(own);
    if (!report) reports.set(own, (report = run(own)));
    return (
      report.files.flatMap((f) => f.assertions).find((a) => a.file === assertion.file && a.line === assertion.line && a.label === assertion.label) ?? assertion
    );
  });
  return withMapFindings(system, assemble(base.generatedAt, base.window, results, testOptions));
}

export function formatLiveTestReport(report: LiveTestReport): string {
  const lines = [`live test: window ${report.window.label} (${report.window.from} to ${report.window.to})`];
  const tag: Record<LiveAssertionStatus, string> = { pass: 'pass', fail: 'FAIL', unobservable: 'unobservable', skip: 'skip' };
  for (const file of report.files) {
    lines.push('', file.file);
    for (const a of file.assertions) lines.push(`  ${tag[a.status].padEnd(12)}  ${a.line}: ${a.label}`, `${' '.repeat(16)}${a.message}`);
  }
  const findings: Array<[string, LiveMapFinding[] | undefined]> = [
    ['map problems (these fail the run)', report.problems],
    ['map warnings', report.warnings],
  ];
  for (const [title, list] of findings) {
    if (!list?.length) continue;
    lines.push('', title);
    for (const f of list) lines.push(`  ${f.file === '.' ? '' : `${f.file}:${f.line}: `}${f.label}`, `      ${f.message}`);
  }
  const problems = report.problems?.length ? `, ${report.problems.length} map problem${report.problems.length === 1 ? '' : 's'}` : '';
  lines.push('', `${report.passed} passed, ${report.failed} failed, ${report.unobservable} unobservable, ${report.skipped} skipped${problems}`);
  return `${lines.join('\n')}\n`;
}
