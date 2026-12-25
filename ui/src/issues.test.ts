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
  issueRelated,
  normCounts,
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
  });

  it('labels counts', () => {
    expect(countsLabel({ error: 1, warn: 2, info: 3 })).toBe('1 error, 2 warnings');
    expect(countsLabel({ error: 2, warn: 0, info: 3 }, true)).toBe('2 errors, 3 notes');
    expect(countsLabel(undefined)).toBe('');
  });
});

describe('issue display helpers', () => {
  it('falls back to a summary built from the related id', () => {
    const i = iv('src/a.ts', 3, 'missing-member', 'error', {
      related: 'sym:src/svc.ts#UserService',
    });
    expect(issueRelated(i)).toMatchObject({ id: 'sym:src/svc.ts#UserService', name: 'UserService' });
    expect(issueRelated(iv('src/a.ts', 1, 'orphan-file', 'info'))).toBeNull();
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

describe('compareIssueViews', () => {
  it('puts the worst first, then goes by place, whatever the order was', () => {
    const list = [iv('src/a.ts', 1, 'unused-export', 'info'), iv('src/b.ts', 4, 'unresolved-import', 'error'), iv('src/a.ts', 9, 'missing-export', 'error'), iv('src/c.ts', 2, 'import-cycle', 'warn')];
    const places = (l: IssueView[]) => l.sort(compareIssueViews).map((i) => `${i.file}:${i.line}`);
    expect(places([...list])).toEqual(['src/a.ts:9', 'src/b.ts:4', 'src/c.ts:2', 'src/a.ts:1']);
    expect(places([...list].reverse())).toEqual(places([...list]));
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
