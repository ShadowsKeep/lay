/**
 * Broken links (issues): pure helpers shared by the Broken tab, Map, Tree, Inspector, Diff and header.
 * UI-local copies of the issue kind / severity lists (src/model is imported type-only).
 * Everything here is defensive: old models / servers may omit issue fields, which count as zero.
 */
import type { EntitySummary, IssueCounts, IssueView } from '../../src/model/api';
import type { EntityKind, Evidence, IssueKind, IssueSeverity } from '../../src/model/types';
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

/** Default Broken tab severity filter. */
export const DEFAULT_SEVERITIES: readonly IssueSeverity[] = ['error', 'warn'];

/** Kinds that only exist when the analyzer ran the TypeScript checker. */
export const TYPECHECK_KINDS: readonly IssueKind[] = ['unresolved-name', 'missing-member', 'call-mismatch'];

export const SEVERITY_GLYPH: Record<IssueSeverity, string> = {
  error: '●',
  warn: '▲',
  info: '○',
};

export const SEVERITY_LABEL: Record<IssueSeverity, string> = {
  error: 'error',
  warn: 'warn',
  info: 'info',
};

export const ISSUE_KIND_HINT: Record<IssueKind, string> = {
  'unresolved-import': 'import whose target file cannot be found',
  'missing-export': 'imported name the target module does not export',
  'unresolved-name': 'identifier that resolves to nothing (typecheck)',
  'missing-member': 'property or method that does not exist on the type (typecheck)',
  'call-mismatch': 'wrong argument count / type, or not callable (typecheck)',
  'undeclared-dependency': 'package not declared in the nearest package.json',
  'rule-violation': 'relation forbidden by lay.rules.json',
  'import-cycle': 'file-level import cycle',
  'orphan-file': 'file nothing imports',
  'unused-export': 'exported symbol nothing uses',
};

export function isIssueKind(s: string): s is IssueKind {
  return (ISSUE_KINDS as readonly string[]).includes(s);
}

export function isSeverity(s: string): s is IssueSeverity {
  return (SEVERITIES as readonly string[]).includes(s);
}

export function severityGlyph(sev: string): string {
  return isSeverity(sev) ? SEVERITY_GLYPH[sev] : '·';
}

/** Severity rank for sorting: error 0, warn 1, info 2, unknown 3. */
export function severityRank(sev: string): number {
  const i = (SEVERITIES as readonly string[]).indexOf(sev);
  return i >= 0 ? i : SEVERITIES.length;
}

function count(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

export const ZERO_COUNTS: IssueCounts = Object.freeze({ error: 0, warn: 0, info: 0 }) as IssueCounts;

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

/** True if a node / row has error or warn issues (info is never badged). */
export function hasBadge(c: Partial<IssueCounts> | null | undefined): boolean {
  return badgeFor(c) !== null;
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

/** Toggle a severity in a filter set, never leaving it empty (an empty filter would mean "all"). */
export function toggleSeverity(cur: readonly IssueSeverity[], sev: IssueSeverity): IssueSeverity[] {
  const set = new Set(cur);
  if (set.has(sev)) {
    if (set.size <= 1) return SEVERITIES.filter((s) => set.has(s));
    set.delete(sev);
  } else {
    set.add(sev);
  }
  return SEVERITIES.filter((s) => set.has(s));
}

/** Canonical (ISSUE_KINDS) order, unknown kinds dropped, deduped. */
export function normalizeIssueKinds(kinds: readonly string[]): IssueKind[] {
  const set = new Set(kinds);
  return ISSUE_KINDS.filter((k) => set.has(k));
}

export function toggleIssueKind(cur: readonly IssueKind[], kind: IssueKind): IssueKind[] {
  return cur.includes(kind) ? normalizeIssueKinds(cur.filter((k) => k !== kind)) : normalizeIssueKinds([...cur, kind]);
}

/** "src/a.ts:12:5" */
export function issueLocation(i: { file?: string; line?: number; col?: number }): string {
  const file = typeof i.file === 'string' ? i.file : '?';
  const line = typeof i.line === 'number' && i.line > 0 ? `:${i.line}` : '';
  const col = line && typeof i.col === 'number' && i.col > 0 ? `:${i.col}` : '';
  return `${file}${line}${col}`;
}

/** The issue site as an Evidence (same shape the evidence components consume). */
export function issueEvidence(i: { file?: string; line?: number; col?: number; text?: string }): Evidence {
  return {
    file: typeof i.file === 'string' ? i.file : '',
    line: typeof i.line === 'number' && i.line > 0 ? i.line : 1,
    col: typeof i.col === 'number' && i.col > 0 ? i.col : 1,
    text: typeof i.text === 'string' ? i.text : '',
  };
}

function kindOfId(id: string): EntityKind {
  if (id.startsWith('file:')) return 'file';
  if (id.startsWith('chunk:')) return 'chunk';
  if (id.startsWith('package:')) return 'package';
  if (id.startsWith('project:')) return 'project';
  if (id.startsWith('ext:')) return 'external';
  return 'function';
}

function nameOfId(id: string): string {
  const hash = id.indexOf('#');
  if (id.startsWith('sym:') && hash >= 0) return id.slice(hash + 1);
  const colon = id.indexOf(':');
  const rest = colon >= 0 ? id.slice(colon + 1) : id;
  return baseName(rest) || rest || id;
}

/** Scope entity of an issue: the server summary, or a best-effort one built from the id. */
export function issueScope(i: Partial<IssueView>): EntitySummary | null {
  const s = i.scopeSummary;
  if (s && typeof s.id === 'string' && s.id) return s;
  if (typeof i.scope !== 'string' || !i.scope) return null;
  return { id: i.scope, kind: kindOfId(i.scope), name: nameOfId(i.scope), file: i.file, line: i.line };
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

export interface IssueGroup {
  /** The kind name or the file path. */
  key: string;
  issues: IssueView[];
  counts: IssueCounts;
}

function tally(list: readonly IssueView[]): IssueCounts {
  const c = { error: 0, warn: 0, info: 0 };
  for (const i of list) if (isSeverity(i.severity)) c[i.severity]++;
  return c;
}

function worst(c: IssueCounts): number {
  return c.error ? 0 : c.warn ? 1 : c.info ? 2 : 3;
}

/**
 * Group a (server-sorted) issue list. Within a group the input order is kept.
 * - by kind: groups in ISSUE_KINDS order, unknown kinds last by name.
 * - by file: worst severity first, then file path (compareStrings).
 */
export function groupIssues(list: readonly IssueView[], by: 'kind' | 'file'): IssueGroup[] {
  const map = new Map<string, IssueView[]>();
  for (const i of list) {
    const key = by === 'kind' ? String(i.kind) : String(i.file);
    const g = map.get(key);
    if (g) g.push(i);
    else map.set(key, [i]);
  }
  const groups: IssueGroup[] = [...map.entries()].map(([key, issues]) => ({ key, issues, counts: tally(issues) }));
  if (by === 'kind') {
    const rank = (k: string) => {
      const i = (ISSUE_KINDS as readonly string[]).indexOf(k);
      return i >= 0 ? i : ISSUE_KINDS.length;
    };
    groups.sort((a, b) => rank(a.key) - rank(b.key) || compareStrings(a.key, b.key));
  } else {
    groups.sort((a, b) => worst(a.counts) - worst(b.counts) || compareStrings(a.key, b.key));
  }
  return groups;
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
