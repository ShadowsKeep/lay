import { describe, expect, it } from 'vitest';
import type { IssueView } from '../../src/model/api';
import type { IssueKind, IssueSeverity } from '../../src/model/types';
import { edgePath, issuesPath } from './api';
import {
  ISSUE_KINDS,
  badgeFor,
  cleanIssues,
  compareIssueViews,
  countsLabel,
  groupIssues,
  hasBadge,
  issueEvidence,
  issueLocation,
  issueRelated,
  issueScope,
  normCounts,
  normalizeIssueKinds,
  toggleIssueKind,
  toggleSeverity,
  totalCounts,
  typecheckOffNote,
} from './issues';
import { EXTERNALS_GROUP, isSyntheticNode } from './util';

function iv(
  file: string,
  line: number,
  kind: IssueKind,
  severity: IssueSeverity,
  extra: Partial<IssueView> = {},
): IssueView {
  const scope = `file:${file}`;
  return {
    id: `${kind}|${file}|${scope}|t|0`,
    kind,
    severity,
    message: `${kind} at ${file}:${line}`,
    file,
    line,
    col: 1,
    text: 'x',
    scope,
    target: 't',
    source: 'syntax',
    scopeSummary: { id: scope, kind: 'file', name: file.split('/').pop() ?? file, file, line: 1 },
    ...extra,
  };
}

describe('issue counts', () => {
  it('treats missing or malformed counts as zero', () => {
    expect(normCounts(undefined)).toEqual({ error: 0, warn: 0, info: 0 });
    expect(normCounts(null)).toEqual({ error: 0, warn: 0, info: 0 });
    expect(normCounts({ error: 2 })).toEqual({ error: 2, warn: 0, info: 0 });
    expect(normCounts({ error: -1, warn: Number.NaN, info: '3' as unknown as number })).toEqual({ error: 0, warn: 0, info: 0 });
    expect(totalCounts({ error: 1, warn: 2, info: 3 })).toBe(6);
  });

  it('badges errors red, warn-only amber, nothing for info-only or empty', () => {
    expect(badgeFor({ error: 3, warn: 5, info: 1 })).toEqual({ level: 'error', count: 3 });
    expect(badgeFor({ error: 0, warn: 2, info: 9 })).toEqual({ level: 'warn', count: 2 });
    expect(badgeFor({ error: 0, warn: 0, info: 9 })).toBeNull();
    expect(badgeFor(undefined)).toBeNull();
    expect(hasBadge({ warn: 1 })).toBe(true);
    expect(hasBadge({ info: 1 })).toBe(false);
  });

  it('labels counts', () => {
    expect(countsLabel({ error: 1, warn: 2, info: 3 })).toBe('1 error · 2 warn');
    expect(countsLabel({ error: 2, warn: 0, info: 3 }, true)).toBe('2 errors · 3 info');
    expect(countsLabel(undefined)).toBe('');
  });
});

describe('filters', () => {
  it('never empties the severity filter (empty would mean "all" on the server)', () => {
    expect(toggleSeverity(['error', 'warn'], 'warn')).toEqual(['error']);
    expect(toggleSeverity(['error'], 'error')).toEqual(['error']);
    expect(toggleSeverity(['warn'], 'info')).toEqual(['warn', 'info']);
    expect(toggleSeverity(['info', 'error'], 'warn')).toEqual(['error', 'warn', 'info']);
  });

  it('keeps kind filters canonical and deduped', () => {
    expect(normalizeIssueKinds(['unused-export', 'bogus', 'unresolved-import', 'unused-export'])).toEqual([
      'unresolved-import',
      'unused-export',
    ]);
    expect(toggleIssueKind(['unused-export'], 'missing-export')).toEqual(['missing-export', 'unused-export']);
    expect(toggleIssueKind(['missing-export', 'unused-export'], 'missing-export')).toEqual(['unused-export']);
    expect(ISSUE_KINDS).toHaveLength(10);
  });
});

describe('issue display helpers', () => {
  it('formats locations and evidence defensively', () => {
    expect(issueLocation({ file: 'src/a.ts', line: 12, col: 5 })).toBe('src/a.ts:12:5');
    expect(issueLocation({ file: 'src/a.ts' })).toBe('src/a.ts');
    expect(issueEvidence({ file: 'src/a.ts', line: 0, text: undefined })).toEqual({ file: 'src/a.ts', line: 1, col: 1, text: '' });
  });

  it('falls back to a summary built from the scope / related id', () => {
    const i = iv('src/a.ts', 3, 'missing-member', 'error', {
      scope: 'sym:src/a.ts#UserService.load',
      scopeSummary: undefined as unknown as IssueView['scopeSummary'],
      related: 'sym:src/svc.ts#UserService',
    });
    expect(issueScope(i)).toMatchObject({ id: 'sym:src/a.ts#UserService.load', name: 'UserService.load' });
    expect(issueRelated(i)).toMatchObject({ id: 'sym:src/svc.ts#UserService', name: 'UserService' });
    expect(issueRelated(iv('src/a.ts', 1, 'orphan-file', 'info'))).toBeNull();
    expect(issueScope({ scope: 'file:src/x/b.ts' })).toMatchObject({ kind: 'file', name: 'b.ts' });
  });

  it('drops malformed issues', () => {
    expect(cleanIssues(undefined)).toEqual([]);
    expect(cleanIssues([null, 1, { id: 'x' }, iv('a.ts', 1, 'orphan-file', 'info')])).toHaveLength(1);
  });

  it('reports typecheck-off only when enabled is strictly false', () => {
    expect(typecheckOffNote({ enabled: false, reason: 'node_modules missing' })).toBe('typecheck off: node_modules missing');
    expect(typecheckOffNote({ enabled: false })).toBe('typecheck off');
    expect(typecheckOffNote({ enabled: true })).toBeNull();
    expect(typecheckOffNote(undefined)).toBeNull();
    expect(typecheckOffNote({} as { enabled: boolean })).toBeNull();
  });
});

describe('groupIssues', () => {
  const list = [
    iv('src/b.ts', 4, 'unresolved-import', 'error'),
    iv('src/a.ts', 9, 'missing-export', 'error'),
    iv('src/c.ts', 2, 'import-cycle', 'warn'),
    iv('src/a.ts', 1, 'unused-export', 'info'),
    iv('src/b.ts', 7, 'unresolved-import', 'error'),
  ].sort(compareIssueViews);

  it('groups by kind in ISSUE_KINDS order, keeping input order inside a group', () => {
    const g = groupIssues(list, 'kind');
    expect(g.map((x) => x.key)).toEqual(['unresolved-import', 'missing-export', 'import-cycle', 'unused-export']);
    expect(g[0].issues.map((i) => i.line)).toEqual([4, 7]);
    expect(g[0].counts).toEqual({ error: 2, warn: 0, info: 0 });
  });

  it('groups by file, worst severity first then path', () => {
    const g = groupIssues(list, 'file');
    expect(g.map((x) => x.key)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(g[0].counts).toEqual({ error: 1, warn: 0, info: 1 });
    const infoOnly = groupIssues([iv('a/z.ts', 1, 'orphan-file', 'info'), iv('b/y.ts', 1, 'import-cycle', 'warn')], 'file');
    expect(infoOnly.map((x) => x.key)).toEqual(['b/y.ts', 'a/z.ts']);
  });

  it('is deterministic regardless of input order', () => {
    const shuffled = [list[3], list[0], list[4], list[2], list[1]].sort(compareIssueViews);
    expect(groupIssues(shuffled, 'kind')).toEqual(groupIssues(list, 'kind'));
    expect(groupIssues(shuffled, 'file')).toEqual(groupIssues(list, 'file'));
  });
});

describe('api paths', () => {
  it('builds /api/issues queries (empty filters omitted)', () => {
    expect(issuesPath({ severity: ['error', 'warn'], kind: [], scope: 'chunk:src/a b', q: '', limit: 300, offset: 0 })).toBe(
      '/issues?severity=error%2Cwarn&scope=chunk%3Asrc%2Fa%20b&limit=300&offset=0',
    );
    expect(issuesPath({})).toBe('/issues');
    // the "all severities" facet names every severity instead of trusting the server default
    expect(issuesPath({ severity: ['error', 'warn', 'info'], kind: ['missing-export', 'unused-export'], limit: 1 })).toBe(
      '/issues?severity=error%2Cwarn%2Cinfo&kind=missing-export%2Cunused-export&limit=1',
    );
  });

  it('always sends expanded (even empty) and root to /api/edge for exact-frontier totals', () => {
    expect(edgePath('chunk:a', 'chunk:b', { kinds: ['imports'], externals: false, hideTests: true, expanded: [], root: 'project:.' })).toBe(
      '/edge?from=chunk%3Aa&to=chunk%3Ab&kinds=imports&externals=false&hideTests=true&expanded=&root=project%3A.',
    );
    expect(edgePath('a', 'b', { expanded: ['chunk:x', 'chunk:y'] })).toBe('/edge?from=a&to=b&expanded=chunk%3Ax%2Cchunk%3Ay');
    // the Map's limit travels too, so the edge is lifted onto the same parts the Map drew (0 = no limit is sent as well)
    expect(edgePath('a', 'b', { maxNodes: 250, expanded: [] })).toBe('/edge?from=a&to=b&maxNodes=250&expanded=');
    expect(edgePath('a', 'b', { maxNodes: 0 })).toBe('/edge?from=a&to=b&maxNodes=0');
    expect(edgePath('a', 'b', {})).toBe('/edge?from=a&to=b');
  });
});

describe('synthetic aggregate nodes', () => {
  it('uses the synthetic flag, with the exact externals id as fallback (no prefix guessing)', () => {
    expect(isSyntheticNode({ id: 'whatever', synthetic: true })).toBe(true);
    expect(isSyntheticNode({ id: EXTERNALS_GROUP })).toBe(true);
    expect(isSyntheticNode({ id: 'group:other' })).toBe(false);
    expect(isSyntheticNode({ id: 'chunk:group' })).toBe(false);
    expect(isSyntheticNode(undefined)).toBe(false);
  });
});
