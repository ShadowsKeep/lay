import { describe, expect, it } from 'vitest';
import type { EntitySummary, IssueView, ModelDiff } from '../../../src/model/api';
import { changeRows, changeSections, countText, versionName } from './view';

const one = (id: string, kind = 'function'): EntitySummary => ({ id, kind: kind as EntitySummary['kind'], name: id.split(/[/#:]/).pop()!, file: 'src/a.ts', line: 4 });
const issue = (line: number, severity: string) => ({ id: `i${line}`, kind: 'missing-export', severity, message: `m${line}`, file: 'src/a.ts', line, col: 2, scopeSummary: one('file:src/a.ts', 'file') }) as unknown as IssueView;
const link = (id: string) => ({ relationId: id, kind: 'calls' as const, from: one('sym:src/a.ts#from'), to: one('sym:src/b.ts#to'), evidence: [{ file: 'src/a.ts', line: 8, col: 1, text: 'to()' }] });

const diff: ModelDiff = {
  base: { source: 'main', generatedAt: '' },
  head: { source: 'working tree', generatedAt: '' },
  entities: {
    added: [one('file:src/new.ts', 'file'), one('sym:src/a.ts#fresh')],
    removed: [one('sym:src/a.ts#old')],
    changed: [{ entity: one('sym:src/a.ts#same'), fields: ['signature', 'hash'], before: 'same()', after: 'same(a)' }, { entity: one('file:src/a.ts', 'file'), fields: ['hash'] }],
  },
  relations: { added: [link('one')], removed: [link('two'), link('three')] },
  structureEdges: [
    { from: one('chunk:web', 'chunk'), to: one('chunk:billing', 'chunk'), before: 0, after: 3 },
    { from: one('chunk:api', 'chunk'), to: one('chunk:legacy', 'chunk'), before: 5, after: 0 },
    { from: one('chunk:api', 'chunk'), to: one('chunk:web', 'chunk'), before: 5, after: 6 },
  ],
  issues: { added: [issue(9, 'warn'), issue(3, 'error')], removed: [issue(5, 'error')] },
  stats: {} as ModelDiff['stats'],
};

describe('what changed', () => {
  const sections = changeSections(diff);
  const of = (id: string) => sections.find((s) => s.id === id)!;

  it('has everything in a section, the problems first', () => {
    expect(sections.map((s) => [s.title, s.rows.length])).toEqual([
      ['Newly Broken', 2],
      ['Fixed', 1],
      ['Links between Folders', 3],
      ['Files and Folders', 2],
      ['Functions and Types', 3],
      ['Links in the Code', 3],
    ]);
  });

  it('counts what came, what went and what is different, in that order', () => {
    expect(countText(of('code'))).toBe('1 added, 1 removed, 1 changed');
    expect(countText(of('links'))).toBe('1 added, 2 removed');
    expect(countText(of('folders'))).toBe('1 added, 1 removed, 1 changed');
    expect(countText(of('broken'))).toBe('2 problems');
    expect(countText(of('fixed'))).toBe('1 problem');
  });

  it('shows the worst problem first, and no code for one that is gone', () => {
    expect(of('broken').rows.map((r) => [r.text, r.tone, r.sites?.length])).toEqual([['m3', 'error', 1], ['m9', 'warn', 1]]);
    expect(of('fixed').rows[0]).toMatchObject({ text: 'm5', gone: true });
    expect(of('fixed').rows[0].sites).toBeUndefined();
  });

  it('marks each as Git does, and says what is different', () => {
    expect(of('folders').rows.map((r) => [r.text, r.to, r.mark, r.about])).toEqual([
      ['web', 'billing', 'A', '3 links'],
      ['api', 'legacy', 'D', '5 links before'],
      ['api', 'web', 'M', '5 links before, 6 now'],
    ]);
    expect(of('code').rows.map((r) => [r.text, r.mark, r.gone ?? false])).toEqual([['fresh', 'A', false], ['old', 'D', true], ['same', 'M', false]]);
    expect(of('code').rows[2]).toMatchObject({ about: 'signature and code', before: 'same()', after: 'same(a)' });
  });

  it('shows the code of a new link, and none of one that is gone', () => {
    expect(of('links').rows.map((r) => [r.mark, r.about, r.sites?.length ?? 0])).toEqual([['A', 'calls', 1], ['D', 'calls', 0], ['D', 'calls', 0]]);
  });

  it('leads from what is gone to what is still there, and says where it was', () => {
    const [, two] = of('links').rows;
    expect(two).toMatchObject({ entity: 'sym:src/a.ts#from', gone: true, was: [{ at: 'src/a.ts:8', text: 'to()' }] });
    expect(of('fixed').rows[0]).toMatchObject({ entity: 'file:src/a.ts', was: [{ at: 'src/a.ts:5' }] });
    expect(of('code').rows[1].entity).toBeUndefined();
    expect(of('code').rows[1]).toMatchObject({ path: 'src/a.ts:4', was: [{ at: 'src/a.ts:4' }] });
    const without = changeSections({ ...diff, entities: { ...diff.entities, removed: [one('sym:src/a.ts#from')] } });
    expect(without.find((s) => s.id === 'links')!.rows[1].entity).toBeUndefined();
  });

  it('is one list, of which sections can be folded', () => {
    expect(changeRows(sections, new Set())).toHaveLength(6 + 14);
    const rows = changeRows(sections, new Set(['broken', 'links']));
    expect(rows).toHaveLength(6 + 9);
    expect(rows[0]).toMatchObject({ section: { id: 'broken' }, open: false });
  });

  it('does not call a new note broken: it has a section of its own, when there is one', () => {
    const noted = changeSections({ ...diff, issues: { added: [issue(3, 'error'), issue(7, 'info')], removed: [] } });
    expect(noted.slice(0, 3).map((s) => [s.title, s.rows.map((r) => r.text)])).toEqual([['Newly Broken', ['m3']], ['New Notes', ['m7']], ['Fixed', []]]);
    expect(countText(noted[1])).toBe('1 note');
  });

  it('names a version as people do', () => {
    expect(versionName('git:HEAD')).toBe('The last commit');
    expect(versionName('git:main')).toBe('main');
    expect(versionName('working tree')).toBe('your files now');
    expect(versionName('')).toBe('your files now');
    expect(versionName('v0.6.0')).toBe('v0.6.0');
  });

  it('does not say that nothing broke when the older scan did not look', () => {
    const { issues: _, ...older } = diff;
    expect(changeSections(older as ModelDiff).map((s) => s.id)).toEqual(['folders', 'files', 'code', 'links']);
  });
});
