import { describe, expect, it } from 'vitest';
import type { IssueView } from '../../../src/model/api';
import type { SystemIssue } from '../../../src/system/types';
import { insideOf, kindName, missingOf, narrowed, notChecked, type Problem, problemFiles, problemKinds, problemsOf, shownProblems } from './problems';

const code = (file: string, line: number, severity: string, message = 'm', extra = {}) => ({ id: `${file}${line}${message}`, kind: 'unresolved-import', severity, message, file, line, col: 3, text: 'x', scope: `file:${file}`, target: 't', scopeSummary: { id: `file:${file}` }, ...extra }) as unknown as IssueView;
const part = (file: string, line: number, severity: string, message = 'p') => ({ id: `p${file}${line}`, kind: 'env/undeclared', pack: 'env', severity, message, file, line, col: 1, text: 'y', node: 'n', target: 't' }) as SystemIssue;

describe('the list of problems', () => {
  const all = problemsOf([code('b/two.ts', 9, 'warn'), code('a/one.ts', 5, 'warn'), code('a/one.ts', 7, 'error')], [part('.env', 2, 'info'), part('a/one.ts', 1, 'warn')]);

  it('is by file: files with errors first, then by path, and the worst one of a file first', () => {
    expect(problemFiles(all).map((f) => [f.file, f.items.map((p) => `${p.severity} ${p.line}`)])).toEqual([
      ['a/one.ts', ['error 7', 'warn 1', 'warn 5']],
      ['b/two.ts', ['warn 9']],
      ['.env', ['info 2']],
    ]);
  });

  it('says of each where it comes from, and what it is about', () => {
    const of = (line: number, file: string) => all.find((p) => p.line === line && p.file === file) as Problem;
    expect(of(7, 'a/one.ts')).toMatchObject({ source: 'unresolved-import', entity: 'file:a/one.ts' });
    expect(of(1, 'a/one.ts')).toMatchObject({ source: 'env/undeclared', part: 'n' });
  });

  it('is one row for the same thing at the same place, and keeps what both know', () => {
    const twice = problemsOf([code('a.ts', 1, 'warn', 'No such file')], [{ ...part('a.ts', 1, 'warn', 'No such file'), col: 3 }]);
    expect(twice).toHaveLength(1);
    expect(twice[0]).toMatchObject({ entity: 'file:a.ts', part: 'n' });
  });

  it('can be narrowed by words and by how bad it is', () => {
    const on = { error: true, warn: true, info: true };
    expect(shownProblems(all, '', { ...on, warn: false }).map((p) => p.severity)).toEqual(['error', 'info']);
    expect(shownProblems(all, 'one.ts env', on).map((p) => p.line)).toEqual([1]);
    expect(shownProblems(all, '!env', on)).toHaveLength(3);
  });
});

describe('the Problems page', () => {
  const inSystem = (file: string, line: number, severity: string, kind: string, scope?: string) => ({ ...part(file, line, severity, `${kind} ${line}`), kind, scope }) as SystemIssue;
  const all = problemsOf(
    [
      code('src/a.ts', 5, 'error', 'gone', { kind: 'unresolved-import' }),
      code('src/a.ts', 9, 'warn', 'cycle', { kind: 'import-cycle' }),
      code('src/deep/b.ts', 2, 'info', 'orphan', { kind: 'orphan-file' }),
      code('src/deep/b.ts', 7, 'warn', 'wrong', { kind: 'call-mismatch', scopeSummary: { id: 'sym:src/deep/b.ts#Shop.open' } }),
    ],
    [inSystem('src/deep/b.ts', 3, 'warn', 'http/unknown-endpoint', 'sym:src/deep/b.ts#load'), inSystem('.env', 1, 'info', 'env/undeclared')],
  );
  const every = { severities: ['error', 'warn', 'info'] as const, kindsOff: [], q: '', scopeId: null };
  const lines = (list: readonly Problem[]) => list.map((p) => `${p.file}:${p.line}`);

  it('leads from a problem between the parts to the code it is in', () => {
    expect(all.find((p) => p.source === 'http/unknown-endpoint')).toMatchObject({ entity: 'sym:src/deep/b.ts#load', part: 'n' });
  });

  it('keeps the number that TypeScript gives, and what the problem is about', () => {
    const [p] = problemsOf([code('a.ts', 1, 'error', 'm', { kind: 'missing-export', code: 2305, relatedSummary: { id: 'file:b.ts', name: 'b.ts', kind: 'file' } })], []);
    expect(p).toMatchObject({ source: 'missing-export', code: 2305, other: { id: 'file:b.ts', name: 'b.ts' } });
  });

  it('hides what is switched off, and still counts it', () => {
    const r = narrowed(all, { ...every, severities: ['error', 'warn'], kindsOff: ['import-cycle'] });
    expect(lines(r.shown)).toEqual(['src/a.ts:5', 'src/deep/b.ts:7', 'src/deep/b.ts:3']);
    // how bad: without the ones of a kind that is off. Kinds: without the ones that are not bad enough
    expect(r.bySeverity).toEqual({ error: 1, warn: 2, info: 2 });
    expect(r.byKind).toEqual([
      ['unresolved-import', 1, 0],
      ['import-cycle', 1, 0],
      ['http/unknown-endpoint', 1, 0],
      ['call-mismatch', 1, 0],
      // none that is shown, and one that is switched off
      ['env/undeclared', 0, 1],
      ['orphan-file', 0, 1],
    ]);
  });

  it('stays inside the thing that was picked: a folder, a file, or a class and what is in it', () => {
    const at = (scopeId: string) => lines(narrowed(all, { ...every, scopeId }).shown);
    expect(at('project:.')).toHaveLength(6);
    expect(at('chunk:src/deep')).toEqual(['src/deep/b.ts:2', 'src/deep/b.ts:7', 'src/deep/b.ts:3']);
    expect(at('chunk:src/de')).toEqual([]);
    expect(at('file:src/a.ts')).toEqual(['src/a.ts:5', 'src/a.ts:9']);
    expect(at('sym:src/deep/b.ts#Shop')).toEqual(['src/deep/b.ts:7']);
    expect(at('sym:src/deep/b.ts#Sho')).toEqual([]);
    expect(at('ext:left-pad')).toEqual([]);
    expect(insideOf(all[0], 'package:src')).toBe(true);
  });

  it('can be by kind: the worst kinds first, each with a name a person would use', () => {
    expect(problemKinds(all).map((g) => [g.kind, g.items.length])).toEqual([
      ['unresolved-import', 1],
      ['import-cycle', 1],
      ['http/unknown-endpoint', 1],
      ['call-mismatch', 1],
      ['env/undeclared', 1],
      ['orphan-file', 1],
    ]);
    expect(kindName('unresolved-import')).toBe('Import not found');
    expect(kindName('http/unknown-endpoint')).toBe('Unknown endpoint');
    expect(kindName('something-new')).toBe('Something new');
    // the same rule of two frameworks stands twice in the list of kinds
    expect(['next/unknown-route', 'astro/unknown-route', 'expo-router/unknown-route'].map(kindName)).toEqual(['Unknown route (Next.js)', 'Unknown route (Astro)', 'Unknown route (Expo Router)']);
    expect(['map/unparsable', 'compose/unparsable'].map(kindName)).toEqual(['Your map, not readable', 'Compose file, not readable']);
  });

  it('says what was not looked for, and why', () => {
    expect(notChecked({ typecheck: { enabled: true }, dependenciesInstalled: true }, [])).toEqual([]);
    expect(notChecked({ typecheck: { enabled: false, reason: 'too many files' }, dependenciesInstalled: false }, ['no such folder'])).toEqual([
      'Types were not checked (too many files), so unknown names, unknown properties and wrong calls are not in this list.',
      'The packages are not installed, so what they contain is not known.',
      'lay.rules.json: no such folder',
    ]);
    expect(notChecked(null, ['lay.rules.json: rules[1] ("half a rule"): "to" must be a non-empty string (rule skipped)', 'lay.rules.json: rules[0]: is wrong', 'lay.rules.json is not valid JSON: x'])).toEqual([
      'lay.rules.json: rule 2 ("half a rule"): "to" must be a non-empty string (rule skipped)',
      'lay.rules.json: rule 1: is wrong',
      'lay.rules.json is not valid JSON: x',
    ]);
    expect(notChecked(null, [])).toEqual([]);
  });
});

describe('what a problem was made from', () => {
  const of = (list: Problem[]) => list.find((p) => p.file === 'compose.yml')!.from;
  it('stays the same for one between the parts when only the code was read again', () => {
    const between = [part('compose.yml', 3, 'warn')];
    expect(of(problemsOf([], between))).toBeDefined();
    expect(of(problemsOf([code('a.ts', 1, 'warn')], between))).toBe(of(problemsOf([code('a.ts', 1, 'warn')], between)));
    expect(of(problemsOf([], between))).not.toBe(of(problemsOf([], [part('compose.yml', 3, 'warn')])));
  });
});

describe('a list with only one half of the problems', () => {
  it('says which half is still being read, or could not be read', () => {
    expect(missingOf({ read: true }, { read: true })).toEqual([]);
    expect(missingOf({ read: false }, { read: true })).toEqual(['Problems in the code are not here yet. Still reading...']);
    expect(missingOf({ read: true }, { read: false, error: 'the disk is busy' })).toEqual(['Problems between the parts could not be read: the disk is busy']);
    // an old list stays, and is called that
    expect(missingOf({ read: true, error: 'the disk is busy' }, { read: true })).toHaveLength(1);
  });
});
