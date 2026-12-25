/**
 * Connection checks: the System view doubles as an end-to-end test of how the system is wired.
 *
 *  - The USER MAP (pack "map", typically a lay.ts / map file declaring the intended architecture) is
 *    treated as a test spec: every intended link is a test case — `attrs.status === 'confirmed'` passes,
 *    `'missing'` fails, anything else is "not verified". A map that applied but declares NO connections
 *    fails (it checks nothing), as does a map pack that errored, and a map-declared node with no links.
 *  - The SYSTEM as a whole fails when packs found nodes but zero links ("no connections"), and warns
 *    when the only links are structural (contains/defines: nothing actually talks to anything).
 *  - Isolated nodes (no runtime link on them or any descendant) are reported separately at low
 *    severity: on a real repo they can be numerous and must not bury the map verdict.
 *
 * Pure and deterministic: same SystemModel in, same report out. Single source of truth for the
 * checks panel, the map's node flags and the "only issues" filter.
 */
import type { Evidence, PackRunInfo, SystemLink, SystemModel, SystemNode } from '../../../src/system/types';
import { many } from '../util';
import {
  MAP_PACK,
  STRUCTURAL_LINK_KINDS,
  buildIndex,
  descendantsOf,
  isIntended,
  linkStatus,
  type NodeFlag,
  type Severity,
  type SysIndex,
} from './graph';

export type CheckOutcome = 'pass' | 'fail' | 'warn' | 'skip';

export type CheckRule =
  | 'map/pack-error'
  | 'map/no-connections'
  | 'map/link'
  | 'map/assertion'
  | 'map/warning'
  | 'map/unconnected-node'
  | 'system/no-connections'
  | 'system/structural-only'
  | 'system/isolated';

export interface CheckItem {
  /** Stable id: `${rule}|${subject}`. */
  id: string;
  rule: CheckRule;
  outcome: CheckOutcome;
  severity: Severity;
  title: string;
  detail?: string;
  /** Node to focus when the item is clicked. */
  node?: string;
  link?: string;
  /** Declaration site when known (map link evidence, map node file:line). */
  where?: { file: string; line?: number };
  evidence: Evidence[];
}

export interface MapSummary {
  /** A map pack ran, or intended links / map nodes exist. */
  present: boolean;
  applied: boolean;
  pack?: PackRunInfo;
  /** Files the map was declared in (pack origin, link evidence, node files), sorted. */
  files: string[];
  nodes: number;
  intended: number;
  confirmed: number;
  missing: number;
  unverified: number;
  /** The counts above are the map's assertions (what `lay test` runs), not just its links. */
  assertions?: boolean;
}

/** One result the map pack stored on a "map:file:" node (same data as `lay test`). */
interface Assertion {
  file: string;
  line: number;
  label: string;
  /** 'warn' is shown but is not an assertion: it neither counts nor fails. */
  status: 'pass' | 'fail' | 'skip' | 'warn';
  message?: string;
}

const MAP_FILE_PREFIX = 'map:file:';

function assertionsOf(nodes: readonly SystemNode[]): Assertion[] {
  const out: Assertion[] = [];
  for (const n of nodes) {
    const raw = n.id.startsWith(MAP_FILE_PREFIX) ? n.attrs?.results : undefined;
    if (!Array.isArray(raw)) continue;
    for (const text of raw) {
      try {
        const a = JSON.parse(text) as Partial<Assertion>;
        if (typeof a.label !== 'string' || (a.status !== 'pass' && a.status !== 'fail' && a.status !== 'skip' && a.status !== 'warn')) continue;
        out.push({ file: n.file ?? n.id.slice(MAP_FILE_PREFIX.length), line: a.line ?? 1, label: a.label, status: a.status, ...(a.message ? { message: a.message } : {}) });
      } catch {
        /* not a result */
      }
    }
  }
  return out;
}

export type Verdict = 'pass' | 'fail' | 'warn' | 'none';

export interface CheckReport {
  map: MapSummary;
  /** Headline checks (map + whole-system), failures first. Drives the verdict. */
  items: CheckItem[];
  /** Low-severity isolated-node findings (not part of the verdict). */
  isolated: CheckItem[];
  counts: Record<CheckOutcome, number>;
  verdict: Verdict;
  /** Flags per node id for the map (red/amber markers, "only issues"). */
  nodeFlags: Map<string, NodeFlag[]>;
}

const OUTCOME_RANK: Record<CheckOutcome, number> = { fail: 0, warn: 1, skip: 2, pass: 3 };

function sortItems(items: CheckItem[]): CheckItem[] {
  return items.sort((a, b) => OUTCOME_RANK[a.outcome] - OUTCOME_RANK[b.outcome] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function nameOf(index: SysIndex, id: string): string {
  return index.byId.get(id)?.name || id;
}

function addFlag(map: Map<string, NodeFlag[]>, id: string, flag: NodeFlag): void {
  const list = map.get(id) ?? [];
  if (!list.some((f) => f.rule === flag.rule && f.message === flag.message)) list.push(flag);
  map.set(id, list);
}

/** Run every check over a SystemModel. */
export function runChecks(model: SystemModel, index: SysIndex = buildIndex(model)): CheckReport {
  const items: CheckItem[] = [];
  const isolated: CheckItem[] = [];
  const nodeFlags = new Map<string, NodeFlag[]>();
  const links = [...(model.links ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const nodes = [...index.byId.values()];

  // ---------------------------------------------------------------- user map
  const pack = (model.packs ?? []).find((p) => p && p.name === MAP_PACK);
  const intended = links.filter(isIntended);
  const mapNodes = nodes.filter((n) => n.pack === MAP_PACK);
  const files = new Set<string>();
  if (pack?.origin) files.add(pack.origin);
  for (const l of intended) for (const ev of l.evidence ?? []) if (ev?.file) files.add(ev.file);
  for (const n of mapNodes) if (n.file) files.add(n.file);
  // A confirmed link carries the code line that satisfied it too; the map files are the declaring ones.
  const declared = mapNodes.filter((n) => n.id.startsWith(MAP_FILE_PREFIX) && n.file).map((n) => n.file as string);
  const mapFiles = [...(declared.length ? new Set(declared) : files)].sort();
  const mapLabel = mapFiles.length ? mapFiles.join(', ') : 'lay.ts';
  const map: MapSummary = {
    present: !!pack?.applied || !!pack?.error || intended.length > 0 || mapNodes.length > 0,
    applied: !!pack?.applied || intended.length > 0 || mapNodes.length > 0,
    pack,
    files: mapFiles,
    nodes: mapNodes.length,
    intended: intended.length,
    confirmed: 0,
    missing: 0,
    unverified: 0,
  };

  if (pack?.error) {
    items.push({
      id: `map/pack-error|${MAP_PACK}`,
      rule: 'map/pack-error',
      outcome: 'fail',
      severity: 'error',
      title: `${mapLabel} could not be read`,
      detail: pack.error,
      where: pack.origin ? { file: pack.origin } : undefined,
      evidence: [],
    });
  }

  // Unknown names and broken flows have no link to show: the stored assertions are the full verdict.
  const results = assertionsOf(mapNodes);
  // Strict-mode and unreadable-property warnings: listed with the map's results, as `lay test` lists them.
  for (const w of results.filter((a) => a.status === 'warn')) {
    items.push({
      id: `map/warning|${w.file}|${w.line}|${w.label}|${w.message ?? ''}`,
      rule: 'map/warning',
      outcome: 'warn',
      severity: 'warn',
      title: w.label,
      ...(w.message ? { detail: w.message } : {}),
      where: { file: w.file, line: w.line },
      evidence: [],
    });
  }
  const assertions = results.filter((a) => a.status !== 'warn');
  if (assertions.length) {
    map.assertions = true;
    map.intended = assertions.length;
    for (const a of assertions) {
      const link = intended.find((l) => l.evidence?.some((ev) => ev.file === a.file && ev.line === a.line) && (a.status !== 'fail' || linkStatus(l) === 'missing'));
      if (a.status === 'pass') map.confirmed++;
      else if (a.status === 'fail') map.missing++;
      else map.unverified++;
      items.push({
        id: `map/assertion|${a.file}|${a.line}|${a.label}`,
        rule: 'map/assertion',
        outcome: a.status as CheckOutcome,
        severity: a.status === 'fail' ? 'error' : 'info',
        title: a.label,
        ...(a.message && a.status !== 'pass' ? { detail: a.message } : {}),
        ...(link ? { link: link.id, node: link.from } : {}),
        where: { file: a.file, line: a.line },
        evidence: [],
      });
    }
  }

  if (!assertions.length && map.applied && intended.length === 0 && !(pack && pack.links > 0)) {
    const first = mapNodes.find((n) => n.file);
    items.push({
      id: `map/no-connections|${mapLabel}`,
      rule: 'map/no-connections',
      outcome: 'fail',
      severity: 'error',
      title: `${mapLabel} declares no connections`,
      detail:
        `It names ${many(mapNodes.length || pack?.nodes || 0, 'part')} and no connection, so there is nothing to test. ` +
        'Write down the connections you expect (from → to, kind): each one is then looked for in the code.',
      where: first?.file ? { file: first.file, line: first.line } : pack?.origin ? { file: pack.origin } : undefined,
      node: mapNodes[0]?.id,
      evidence: [],
    });
    for (const n of mapNodes)
      addFlag(nodeFlags, n.id, { rule: 'map/no-connections', severity: 'error', message: `${mapLabel} declares no connections` });
  }

  for (const l of intended) {
    const st = linkStatus(l);
    const title = `${nameOf(index, l.from)} → ${nameOf(index, l.to)} (${l.kind})`;
    const ev = l.evidence ?? [];
    const where = ev[0] ? { file: ev[0].file, line: ev[0].line } : undefined;
    if (assertions.length) {
      // counted and listed above; only the red markers come from the links
      if (st === 'missing') {
        const msg = `missing ${l.kind}: ${title}`;
        addFlag(nodeFlags, l.from, { rule: 'map/link', severity: 'error', message: msg });
        addFlag(nodeFlags, l.to, { rule: 'map/link', severity: 'error', message: msg });
      }
    } else if (st === 'confirmed') {
      map.confirmed++;
      items.push({ id: `map/link|${l.id}`, rule: 'map/link', outcome: 'pass', severity: 'info', title, link: l.id, node: l.from, where, evidence: ev });
    } else if (st === 'missing') {
      map.missing++;
      items.push({
        id: `map/link|${l.id}`,
        rule: 'map/link',
        outcome: 'fail',
        severity: 'error',
        title,
        detail: 'declared in the map but not found in the code',
        link: l.id,
        node: l.from,
        where,
        evidence: ev,
      });
      const msg = `missing ${l.kind}: ${title}`;
      addFlag(nodeFlags, l.from, { rule: 'map/link', severity: 'error', message: msg });
      addFlag(nodeFlags, l.to, { rule: 'map/link', severity: 'error', message: msg });
    } else {
      map.unverified++;
      items.push({
        id: `map/link|${l.id}`,
        rule: 'map/link',
        outcome: 'skip',
        severity: 'info',
        title,
        detail: 'not verified (the map pack reported no status)',
        link: l.id,
        node: l.from,
        where,
        evidence: ev,
      });
    }
  }

  // ---------------------------------------------------------------- connectivity
  const touched = new Set<string>(); // nodes with a runtime (non-structural) link
  const touchedAny = new Set<string>(); // nodes with any link
  for (const l of links) {
    touchedAny.add(l.from);
    touchedAny.add(l.to);
    if (!STRUCTURAL_LINK_KINDS.has(l.kind)) {
      touched.add(l.from);
      touched.add(l.to);
    }
  }
  const subtreeHas = (set: Set<string>) => {
    const memo = new Map<string, boolean>();
    const has = (id: string): boolean => {
      const m = memo.get(id);
      if (m !== undefined) return m;
      memo.set(id, false); // cycle guard
      let r = set.has(id);
      if (!r) for (const c of index.children.get(id) ?? []) if (has(c)) r = true;
      memo.set(id, r);
      return r;
    };
    return has;
  };
  const hasAny = subtreeHas(touchedAny);
  const hasRuntime = subtreeHas(touched);

  // Map nodes with no connections at all (when the map does declare some connections elsewhere).
  if (intended.length > 0 || (pack && pack.links > 0)) {
    for (const n of mapNodes) {
      // a "map:file:" node holds a map file's results; it is not part of the architecture
      if (n.id.startsWith(MAP_FILE_PREFIX) || hasAny(n.id)) continue;
      items.push({
        id: `map/unconnected-node|${n.id}`,
        rule: 'map/unconnected-node',
        outcome: 'fail',
        severity: 'error',
        title: `${n.name || n.id} has no connections`,
        detail: 'declared in the map, but nothing links to or from it (in the map or the code)',
        node: n.id,
        where: n.file ? { file: n.file, line: n.line } : undefined,
        evidence: [],
      });
      addFlag(nodeFlags, n.id, { rule: 'map/unconnected-node', severity: 'error', message: 'declared in the map but has no connections' });
    }
  }

  if (nodes.length > 0 && links.length === 0) {
    items.push({
      id: 'system/no-connections|*',
      rule: 'system/no-connections',
      outcome: 'fail',
      severity: 'error',
      title: 'no connections found',
      detail: `${many(nodes.length, 'part')} and no link: no pack found anything that connects them`,
      evidence: [],
    });
  } else if (links.length > 0 && touched.size === 0) {
    items.push({
      id: 'system/structural-only|*',
      rule: 'system/structural-only',
      outcome: 'warn',
      severity: 'warn',
      title: 'no runtime connections',
      detail: `${many(links.length, 'link')}, all of the kinds ${[...STRUCTURAL_LINK_KINDS].join(', ')}: nothing calls, triggers, reads or writes anything`,
      evidence: [],
    });
  } else if (links.length > 0) {
    const runtime = links.filter((l) => !STRUCTURAL_LINK_KINDS.has(l.kind)).length;
    items.push({
      id: 'system/no-connections|*',
      rule: 'system/no-connections',
      outcome: 'pass',
      severity: 'info',
      title: `${many(touched.size, 'part')} connected by ${many(runtime, 'link')}`,
      evidence: [],
    });
  }

  // Isolated nodes: topmost node of a subtree without any runtime link (skip whole-system failure: it says it all).
  if (links.length > 0) {
    for (const n of nodes) {
      if (n.pack === MAP_PACK) continue; // map nodes are judged above
      if (hasRuntime(n.id)) continue;
      const p = index.parent.get(n.id);
      if (p && !hasRuntime(p)) continue; // an isolated ancestor already reports this subtree
      const inside = descendantsOf(index, n.id).length;
      isolated.push({
        id: `system/isolated|${n.id}`,
        rule: 'system/isolated',
        outcome: 'warn',
        severity: 'info',
        title: `${n.name || n.id} has no connections`,
        detail: inside ? `no link to or from it, or the ${many(inside, 'part')} in it` : 'no link to or from it',
        node: n.id,
        where: n.file ? { file: n.file, line: n.line } : undefined,
        evidence: [],
      });
      addFlag(nodeFlags, n.id, { rule: 'system/isolated', severity: 'info', message: 'no connections' });
    }
  }

  sortItems(items);
  sortItems(isolated);
  const counts: Record<CheckOutcome, number> = { pass: 0, fail: 0, warn: 0, skip: 0 };
  for (const it of items) counts[it.outcome]++;
  const verdict: Verdict = counts.fail ? 'fail' : counts.warn ? 'warn' : counts.pass ? 'pass' : 'none';
  return { map, items, isolated, counts, verdict, nodeFlags };
}

/** "3 connections: 2 found, 1 not found", or how its checks went when the map pack reported them. */
export function mapCounts(m: MapSummary): string {
  const some = (n: number, word: string) => (n ? [`${n} ${word}`] : []);
  const [found, missing, open] = m.assertions ? ['passed', 'failed', 'skipped'] : ['found', 'not found', 'not checked'];
  const parts = [...some(m.confirmed, found), ...some(m.missing, missing), ...some(m.unverified, open)];
  return `${many(m.intended, m.assertions ? 'check' : 'connection')}${parts.length ? `: ${parts.join(', ')}` : ''}`;
}

/** The line above the list: what lay.ts says, or what one is for. */
export function mapLine(m: MapSummary): string {
  return m.present
    ? `${m.files.join(', ') || 'lay.ts'}: ${mapCounts(m)}`
    : 'There is no lay.ts in this project. It says which connections you expect, and this page then tests them.';
}

export const unconnected = (n: number): string => `${many(n, 'part')} without a connection`;

/** Plain-text report (runner style), e.g. for copying into a bug or a CI log. */
export function formatReport(report: CheckReport): string {
  const mark: Record<CheckOutcome, string> = { pass: '✓', fail: '✗', warn: '!', skip: '-' };
  const lines: string[] = [];
  lines.push(mapLine(report.map));
  for (const it of report.items) {
    const loc = it.where ? `  [${it.where.file}${it.where.line ? `:${it.where.line}` : ''}]` : '';
    lines.push(`${mark[it.outcome]} ${it.title}${it.detail ? ` — ${it.detail}` : ''}${loc}`);
  }
  if (report.isolated.length) lines.push(`! ${unconnected(report.isolated.length)}`);
  const c = report.counts;
  lines.push(`${report.verdict.toUpperCase()}: ${c.pass} passed, ${c.fail} failed, ${many(c.warn, 'warning')}, ${c.skip} not checked`);
  return lines.join('\n');
}

/** Exposed for tests / tooling: nodes never touched by any link. */
export function unlinkedNodes(model: SystemModel): SystemNode[] {
  const touched = new Set<string>();
  for (const l of model.links ?? []) {
    touched.add((l as SystemLink).from);
    touched.add((l as SystemLink).to);
  }
  return [...(model.nodes ?? [])].filter((n) => !touched.has(n.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
}
