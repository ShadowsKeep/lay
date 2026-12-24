/**
 * Problems in the code: pure helpers shared by the pages, the maps and the list of files.
 * The lists of kinds are kept here too (src/model is imported type-only).
 * Older models and servers may leave fields out: these count as zero.
 */
import type { EntitySummary, IssueCounts, IssueView } from '../../src/model/api';
import type { EntityKind, IssueKind, IssueSeverity } from '../../src/model/types';
import { baseName, compareStrings } from './util';

export const ISSUE_KINDS: readonly IssueKind[] = [
  'unresolved-import',
  'missing-export',
  'unresolved-name',
  'missing-member',
  'call-mismatch',
  'undeclared-dependency',
  'rule-violation',
  'import-cycle',
  'orphan-file',
  'unused-export',
];

export const SEVERITIES: readonly IssueSeverity[] = ['error', 'warn', 'info'];

/** What the Problems page shows at first. */
export const DEFAULT_SEVERITIES: readonly IssueSeverity[] = ['error', 'warn'];

export function isSeverity(s: string): s is IssueSeverity {
  return (SEVERITIES as readonly string[]).includes(s);
}

/** Severity rank for sorting: error 0, warn 1, info 2, unknown 3. */
export function severityRank(sev: string): number {
  const i = (SEVERITIES as readonly string[]).indexOf(sev);
  return i >= 0 ? i : SEVERITIES.length;
}

function count(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

/** Missing / malformed counts are zeros. */
export function normCounts(c: Partial<IssueCounts> | null | undefined): IssueCounts {
  if (!c || typeof c !== 'object') return { error: 0, warn: 0, info: 0 };
  return { error: count(c.error), warn: count(c.warn), info: count(c.info) };
}

export function totalCounts(c: Partial<IssueCounts> | null | undefined): number {
  const n = normCounts(c);
  return n.error + n.warn + n.info;
}

/** Badge for a node / row: red when it has errors, amber when it has only warnings, none otherwise. */
export function badgeFor(c: Partial<IssueCounts> | null | undefined): { level: 'error' | 'warn'; count: number } | null {
  const n = normCounts(c);
  if (n.error > 0) return { level: 'error', count: n.error };
  if (n.warn > 0) return { level: 'warn', count: n.warn };
  return null;
}

/** "2 errors · 1 warn" (info only when asked), empty when nothing. */
export function countsLabel(c: Partial<IssueCounts> | null | undefined, withInfo = false): string {
  const n = normCounts(c);
  const parts: string[] = [];
  if (n.error) parts.push(`${n.error} error${n.error === 1 ? '' : 's'}`);
  if (n.warn) parts.push(`${n.warn} warn`);
  if (withInfo && n.info) parts.push(`${n.info} info`);
  return parts.join(' · ');
}

function kindOfId(id: string): EntityKind {
  if (id.startsWith('file:')) return 'file';
  if (id.startsWith('chunk:')) return 'chunk';
  if (id.startsWith('package:')) return 'package';
  if (id.startsWith('project:')) return 'project';
  if (id.startsWith('ext:')) return 'external';
  return 'function';
}

/** A short name for something of which only the id is known. */
export function nameOfId(id: string): string {
  const hash = id.indexOf('#');
  if (id.startsWith('sym:') && hash >= 0) return id.slice(hash + 1);
  const colon = id.indexOf(':');
  const rest = colon >= 0 ? id.slice(colon + 1) : id;
  return baseName(rest) || rest || id;
}

/** Related entity of an issue (the module lacking the export, the class lacking the member…), if any. */
export function issueRelated(i: Partial<IssueView>): EntitySummary | null {
  const s = i.relatedSummary;
  if (s && typeof s.id === 'string' && s.id) return s;
  if (typeof i.related !== 'string' || !i.related) return null;
  return { id: i.related, kind: kindOfId(i.related), name: nameOfId(i.related) };
}

/** Drop malformed entries (no id / file) so rendering never trips on bad data. */
export function cleanIssues(list: unknown): IssueView[] {
  if (!Array.isArray(list)) return [];
  return list.filter(
    (i): i is IssueView => !!i && typeof i === 'object' && typeof (i as IssueView).id === 'string' && typeof (i as IssueView).file === 'string',
  );
}

/** Stable client-side order matching the server: severity, file, line, col, id. */
export function compareIssueViews(a: IssueView, b: IssueView): number {
  return (
    severityRank(a.severity) - severityRank(b.severity) ||
    compareStrings(a.file, b.file) ||
    (a.line ?? 0) - (b.line ?? 0) ||
    (a.col ?? 0) - (b.col ?? 0) ||
    compareStrings(a.id, b.id)
  );
}

/** Note shown when the analyzer skipped the typecheck pass (strictly `enabled === false`). */
export function typecheckOffNote(tc: { enabled?: boolean; reason?: string } | null | undefined): string | null {
  if (!tc || tc.enabled !== false) return null;
  const reason = typeof tc.reason === 'string' && tc.reason.trim() ? tc.reason.trim() : '';
  return reason ? `typecheck off: ${reason}` : 'typecheck off';
}
