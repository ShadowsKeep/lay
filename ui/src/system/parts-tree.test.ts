import { describe, expect, it } from 'vitest';
import type { SystemNode } from '../../../src/system/types';
import { IDS, model, twentyModel } from './fixture';
import { buildFacts } from './focus';
import { buildIndex } from './graph';
import { hitsIn, treeRows, type TreeData } from './parts-tree';

const data = (m = twentyModel()): TreeData => {
  const index = buildIndex(m);
  return { model: m, index, facts: buildFacts(m, index) };
};
const show = (rows: ReturnType<typeof treeRows>) => rows.map((r) => `${'  '.repeat(r.depth)}${r.title}${r.count === undefined ? '' : ` ${r.count}`}${r.hit ? ' *' : ''}`);
const none = new Set<string>();

describe('the parts tree of a small project', () => {
  it('has its parts by what they are, open', () => {
    const rows = treeRows(data(), none, '');
    expect(rows.filter((r) => !r.part).map((r) => r.title)).toEqual(['Runs', 'Stores', 'Outside services', 'Apps and config files']);
    expect(rows.filter((r) => r.part).map((r) => r.part).sort()).toEqual(twentyModel().nodes.map((n) => n.id).sort());
    expect(rows.every((r) => r.part || r.open)).toBe(true);
  });

  it('folds and opens', () => {
    const [runs] = treeRows(data(), none, '');
    const rows = treeRows(data(), new Set([runs.key]), '');
    expect(rows[0]).toMatchObject({ title: 'Runs', open: false });
    expect(rows[1].title).toBe('Stores');
  });

  it('keeps the rows above a match, also of a folded one', () => {
    const [runs] = treeRows(data(), none, '');
    const rows = treeRows(data(), new Set([runs.key]), 'intake');
    expect(show(rows)).toEqual(['Runs 1', '  intake-shippo *']);
    expect(hitsIn(rows)).toEqual([IDS.F_INTAKE]);
    expect(treeRows(data(), none, 'nothing like this')).toEqual([]);
  });
});

describe('the parts tree of a large project', () => {
  const nodes: SystemNode[] = [
    { id: 'app:one', kind: 'app', name: 'one', pack: 'code', file: 'one/package.json' },
    { id: 'app:two', kind: 'app', name: 'two', pack: 'code', file: 'two/package.json' },
    ...Array.from({ length: 70 }, (_, i) => ({ id: `fn:${i}`, kind: 'function', name: `run${i}`, pack: 'code', parent: 'app:one', file: `one/${i}.ts` })),
    { id: 'env:.env', kind: 'config', name: '.env', pack: 'env' },
    { id: 'http:external:x.com', kind: 'external', name: 'x.com', pack: 'http' },
  ];
  const large = data(model({ nodes }));

  it('starts with the apps, folded', () => {
    expect(show(treeRows(large, none, '')).slice(0, 2)).toEqual(['one 70', 'two']);
    const open = treeRows(large, new Set(['app:one']), '');
    expect(show(open).slice(0, 3)).toEqual(['one 70', '  Runs 70', '    run0']);
    expect(open[0]).toMatchObject({ part: 'app:one', open: true });
  });

  it('puts what is in no app under a row of its own', () => {
    const rows = treeRows(large, new Set(['none']), '');
    expect(show(rows)).toEqual(['one 70', 'two', 'Not in an app 2', '  Outside services 1', '    x.com', '  Apps and config files 1', '    .env']);
  });

  it('has every part once', () => {
    const all = treeRows(large, none, '').filter((r) => r.open === false).map((r) => r.key);
    expect(treeRows(large, new Set(all), '').flatMap((r) => r.part ?? []).sort()).toEqual(nodes.map((n) => n.id).sort());
  });
});
