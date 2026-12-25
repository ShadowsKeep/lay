import { describe, expect, it } from 'vitest';
import type { Model } from '../src/model/types.js';
import {
  EXTERNALS_GROUP_ID,
  ModelIndex,
  NotFoundError,
  SEARCH_SCORES,
  aggregate,
  camelHumpMatch,
  cycles,
  edgeDetail,
  entityDetail,
  findPaths,
  flow,
  meta,
  relationDetail,
  search,
  splitHumps,
  summarize,
  table,
  tree,
} from '../src/query/index.js';
import type { FlowNode } from '../src/model/api.js';
import { P, ext, fileId, sampleModel, sym } from './helpers/sample-model.js';

const ix = new ModelIndex(sampleModel());
const ids = <T extends { id: string }>(xs: T[]): string[] => xs.map((x) => x.id);

function expectNotFound(fn: () => unknown, id: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(NotFoundError);
    expect((err as NotFoundError).name).toBe('NotFoundError');
    expect((err as NotFoundError).id).toBe(id);
    return;
  }
  throw new Error(`expected NotFoundError for ${id}`);
}

describe('ModelIndex', () => {
  it('looks up entities and summaries', () => {
    expect(ix.get(sym(P.USERS, 'fetchUser'))?.kind).toBe('function');
    expect(ix.get('nope')).toBeUndefined();
    expect(ix.summary(sym(P.USERS, 'fetchUser'))).toEqual({
      id: sym(P.USERS, 'fetchUser'),
      kind: 'function',
      name: 'fetchUser',
      file: P.USERS,
      line: 20,
      exported: true,
    });
    expectNotFound(() => ix.summary('sym:nope#x'), 'sym:nope#x');
  });

  it('orders children: packages, chunks, files, then symbols by line', () => {
    expect(ids(ix.children('project:.'))).toEqual(['package:packages/shared', 'chunk:src', 'chunk:test']);
    expect(ids(ix.children('chunk:src'))).toEqual([
      'chunk:src/api',
      'chunk:src/hooks',
      'chunk:src/state',
      'chunk:src/ui/components',
      'file:src/index.ts',
    ]);
    expect(ids(ix.children(fileId(P.USERS)))).toEqual(['Role', 'UserRole', 'User', 'fetchUser', 'displayName'].map((n) => sym(P.USERS, n)));
    expect(ids(ix.children(sym(P.CLIENT, 'ApiError')))).toEqual([sym(P.CLIENT, 'ApiError.constructor'), sym(P.CLIENT, 'ApiError.isClientError')]);
    expectNotFound(() => ix.children('chunk:missing'), 'chunk:missing');
  });

  it('walks ancestors nearest first', () => {
    expect(ids(ix.ancestors(sym(P.CLIENT, 'ApiError.isClientError')))).toEqual([
      sym(P.CLIENT, 'ApiError'),
      fileId(P.CLIENT),
      'chunk:src/api',
      'chunk:src',
      'project:.',
    ]);
    expect(ix.ancestors('project:.')).toEqual([]);
    expect(ix.ancestors(ext('react'))).toEqual([]);
  });

  it('indexes relations in and out, filtered by kind', () => {
    const out = ix.out(sym(P.USERS, 'fetchUser'));
    expect(out.map((r) => r.id)).toEqual([...out.map((r) => r.id)].sort());
    expect(ix.out(sym(P.USERS, 'fetchUser'), ['calls']).map((r) => r.to)).toEqual([sym(P.CLIENT, 'fetchJson')]);
    expect(ix.in(sym(P.USERS, 'fetchUser'), ['calls']).map((r) => r.from)).toEqual([sym(P.USE_USER, 'useUser'), sym(P.INDEX, 'main')]);
    expect(ix.in('nope')).toEqual([]);
    const rid = `renders|${sym(P.USER_CARD, 'UserCard')}|${sym(P.BUTTON, 'Button')}`;
    expect(ix.relation(rid)?.evidence[0]).toMatchObject({ file: P.USER_CARD, line: 16 });
  });

  it('lists descendants depth-first in children order', () => {
    expect(ix.descendantsOf('chunk:src/state')).toEqual([
      fileId(P.EVENTS),
      sym(P.EVENTS, 'Listener'),
      sym(P.EVENTS, 'EventBus'),
      sym(P.EVENTS, 'EventBus.subscribe'),
      sym(P.EVENTS, 'EventBus.unsubscribe'),
      sym(P.EVENTS, 'EventBus.emit'),
      fileId(P.STORE),
      sym(P.STORE, 'Disposable'),
      sym(P.STORE, 'Store'),
      sym(P.STORE, 'Store.current'),
      sym(P.STORE, 'Store.setUser'),
      sym(P.STORE, 'Store.dispose'),
      sym(P.STORE, 'createStore'),
    ]);
    expect(ix.descendantsOf(sym(P.USERS, 'fetchUser'))).toEqual([]);
    expectNotFound(() => ix.descendantsOf('x'), 'x');
  });

  it('computes stats, fan-in/out and test membership', () => {
    expect(ix.stats('chunk:src')).toEqual({ files: 8, symbols: 28, loc: 10 + 25 + 31 + 12 + 26 + 21 + 12 + 21 });
    expect(ix.stats(fileId(P.CLIENT))).toEqual({ files: 1, symbols: 6, loc: 25 });
    expect(ix.isTest('chunk:test')).toBe(true);
    expect(ix.isTest(fileId(P.TEST))).toBe(true);
    expect(ix.isTest('chunk:src')).toBe(false);
    expect(ix.isTest('project:.')).toBe(false);
    expect(ix.fanIn(sym(P.USERS, 'User'))).toBe(6);
  });

  it('counts for a folder the files outside it that use something in it, and what it uses itself', () => {
    const of = (id: string) => {
      const inside = new Set([id, ...ix.descendantsOf(id)]);
      const file = (x: string) => ix.fileEntityOf(ix.get(x)!)?.id ?? x;
      const ends = ix.relations().filter((r) => r.kind !== 'exports');
      return [new Set(ends.filter((r) => inside.has(r.to) && !inside.has(r.from)).map((r) => file(r.from))).size, new Set(ends.filter((r) => inside.has(r.from) && !inside.has(r.to)).map((r) => file(r.to))).size];
    };
    expect([ix.fanIn('chunk:src/state'), ix.fanOut('chunk:src/state')]).toEqual(of('chunk:src/state'));
    expect(ix.fanIn('chunk:src/api')).toBe(of('chunk:src/api')[0]);
    expect(ix.fanIn('chunk:src/api')).toBeGreaterThan(0);
    expect(ix.fanIn('project:.')).toBe(0);
  });

  it('counts what a class builds on as something that it uses', () => {
    const m = sampleModel();
    const [a, b] = [sym(P.STORE, 'Store'), sym(P.CLIENT, 'ApiError')];
    const before = new ModelIndex(m).fanIn(b);
    m.relations.push({ id: `extends|${a}|${b}`, kind: 'extends', from: a, to: b, evidence: [{ file: P.STORE, line: 1, col: 1, text: 'class' }] });
    expect(new ModelIndex(m).fanIn(b)).toBe(before + 1);
  });
});

describe('meta', () => {
  it('says whether the served scan is still being read again, and not by default', () => {
    expect(meta(ix, { revision: 0, watching: true, hasDiff: false, refreshing: true }).refreshing).toBe(true);
    expect(meta(ix, { revision: 0, watching: true, hasDiff: false }).refreshing).toBe(false);
  });

  it('reports counts, relation counts and passthrough fields', () => {
    const m = meta(ix, { revision: 7, watching: true, hasDiff: false });
    expect(m).toMatchObject({
      rootName: 'sample-app',
      root: '/fixtures/sample-app',
      source: 'git:main',
      toolVersion: '0.1.0',
      revision: 7,
      watching: true,
      hasDiff: false,
    });
    expect(m.counts).toMatchObject({ project: 1, package: 1, chunk: 6, file: 10, external: 3, relations: ix.model.relations.length });
    expect(Object.keys(m.counts)[0]).toBe('project');
    expect(Object.keys(m.counts).at(-1)).toBe('relations');
    expect(Object.keys(m.relationCounts)).toEqual(['imports', 'exports', 'calls', 'references', 'renders', 'extends', 'implements']);
    expect(m.relationCounts.renders).toBe(1);
    expect(m.diagnostics).toHaveLength(1);
    // v0.2: 8 analyzer issues + 1 import cycle (warn) + 2 unused exports (info).
    expect(m.issueCounts).toEqual({ error: 6, warn: 3, info: 2 });
    expect(m.typecheck).toEqual({ enabled: true, files: 10, ms: 120 });
    expect(m.dependenciesInstalled).toBe(true);
    expect(m.hasRules).toBe(false);
  });
});

describe('tree', () => {
  it('lists the project children with counts', () => {
    const nodes = tree(ix);
    expect(ids(nodes)).toEqual(['package:packages/shared', 'chunk:src', 'chunk:test']);
    // issues: error + warn rolled up (6 analyzer errors; the call-mismatch warn + the store<->events cycle warn).
    expect(nodes[1]).toEqual({ id: 'chunk:src', kind: 'chunk', name: 'src', files: 8, symbols: 28, loc: 158, hasChildren: true, issues: { error: 6, warn: 2, info: 0 } });
  });

  it('lists symbols of a file with flags', () => {
    const nodes = tree(ix, fileId(P.CLIENT));
    expect(nodes.map((n) => n.name)).toEqual(['BASE_URL', 'ApiError', 'fetchJson', 'loadToken']);
    expect(nodes[1]).toMatchObject({ kind: 'class', symbols: 2, hasChildren: true, exported: true });
    expect(nodes[2]).toMatchObject({ hasChildren: false, tags: ['async'] });
    expectNotFound(() => tree(ix, 'chunk:nope'), 'chunk:nope');
  });
});

describe('search', () => {
  it('ranks exact name first', () => {
    const hits = search(ix, 'fetchUser');
    expect(hits[0].entity.id).toBe(sym(P.USERS, 'fetchUser'));
    expect(hits[0].score).toBe(SEARCH_SCORES.exactNameCase);
    expect(hits[0].context).toBe(P.USERS);
  });

  it('matches camel-hump initials (case-insensitive) and rejects near misses', () => {
    expect(search(ix, 'fU')[0].entity.id).toBe(sym(P.USERS, 'fetchUser'));
    expect(search(ix, 'fU')[0].score).toBe(SEARCH_SCORES.camelHump);
    expect(search(ix, 'fetUs')[0].entity.id).toBe(sym(P.USERS, 'fetchUser'));
    expect(search(ix, 'fx').map((h) => h.entity.id)).not.toContain(sym(P.USERS, 'fetchUser'));
    expect(camelHumpMatch('fu', ['fetch', 'user'])).toBe(true);
    expect(camelHumpMatch('fetus', ['fetch', 'user'])).toBe(true);
    expect(camelHumpMatch('fs', ['fetch', 'user', 'settings'])).toBe(true);
    expect(camelHumpMatch('us', ['fetch', 'user'])).toBe(false);
    expect(camelHumpMatch('fetchx', ['fetch', 'user'])).toBe(false);
    expect(splitHumps('HTTPServer')).toEqual(['HTTP', 'Server']);
    expect(splitHumps('use2FA_token')).toEqual(['use', '2', 'FA', 'token']);
  });

  it('orders tiers exact > prefix > camel > substring > subsequence', () => {
    const hits = search(ix, 'user', { limit: 100 });
    expect(hits[0]).toMatchObject({ entity: { id: sym(P.USERS, 'User') }, score: SEARCH_SCORES.exactName });
    const scores = hits.map((h) => h.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    const useUser = hits.find((h) => h.entity.id === sym(P.USE_USER, 'useUser'));
    expect(useUser?.score).toBe(SEARCH_SCORES.substring);
    const sub = search(ix, 'dspn').find((h) => h.entity.id === sym(P.USERS, 'displayName'));
    expect(sub?.score).toBe(SEARCH_SCORES.subsequence);
  });

  it('breaks ties by kind priority then id', () => {
    const hits = search(ix, 'use', { limit: 100 }).filter((h) => h.score === SEARCH_SCORES.prefix);
    expect(hits.slice(0, 4).map((h) => h.entity.id)).toEqual([
      sym(P.USER_CARD, 'UserCard'), // component
      sym(P.USE_USER, 'useUser'), // hook
      sym(P.USERS, 'User'), // interface (id order)
      sym(P.USER_CARD, 'UserCardProps'),
    ]);
  });

  it('supports kinds, limit, exact ids, path matches and method context', () => {
    expect(search(ix, 'user', { kinds: ['file'] }).every((h) => h.entity.kind === 'file')).toBe(true);
    expect(search(ix, 'e', { limit: 3 })).toHaveLength(3);
    expect(search(ix, fileId(P.USERS))[0]).toMatchObject({ entity: { id: fileId(P.USERS) }, score: SEARCH_SCORES.exactId });
    const path = search(ix, 'api/users');
    expect(path.map((h) => h.entity.id)).toEqual([fileId(P.USERS)]);
    expect(path[0].score).toBe(SEARCH_SCORES.path);
    expect(search(ix, 'setUser')[0]).toMatchObject({ entity: { id: sym(P.STORE, 'Store.setUser') }, context: `${P.STORE}#Store` });
    expect(search(ix, 'Store.setUser')[0].score).toBe(SEARCH_SCORES.exactNameCase);
    expect(search(ix, '   ')).toEqual([]);
    expect(search(ix, 'fetch user')[0].entity.id).toBe(sym(P.USERS, 'fetchUser'));
    expect(search(ix, 'user fetch')[0].entity.id).toBe(sym(P.USERS, 'fetchUser'));
    expect(search(ix, 'fetch nosuchword')).toEqual([]);
    expect(search(ix, 'react')[0]).toMatchObject({ entity: { id: ext('react') }, context: 'external' });
  });
});

describe('entityDetail / relationDetail', () => {
  it('groups relations by kind order, out before in, items by evidence count', () => {
    const d = entityDetail(ix, sym(P.USERS, 'fetchUser'));
    expect(d.entity.id).toBe(sym(P.USERS, 'fetchUser'));
    expect(d.relations.map((g) => `${g.kind}/${g.direction}`)).toEqual(['exports/in', 'calls/out', 'calls/in', 'references/out', 'references/in']);
    const refsOut = d.relations[3];
    expect(refsOut.total).toBe(3);
    expect(refsOut.items.map((i) => i.other.id)).toEqual([sym(P.USERS, 'User'), sym(P.CLIENT, 'ApiError'), sym(P.CLIENT, 'ApiError.isClientError')]);
    expect(refsOut.items[0]).toMatchObject({ evidenceCount: 2, attrs: { typeOnly: true } });
    expect(ids(d.ancestors)).toEqual([fileId(P.USERS), 'chunk:src/api', 'chunk:src', 'project:.']);
    expect(d.children).toEqual([]);
    expect(d.fanIn).toBe(3);
    expect(d.fanOut).toBe(4);
  });

  it('caps evidence previews at 5 and keeps the full count', () => {
    const d = entityDetail(ix, fileId(P.TEST));
    const callsOut = d.relations.find((g) => g.kind === 'calls' && g.direction === 'out')!;
    const vitest = callsOut.items.find((i) => i.other.id === ext('vitest'))!;
    expect(vitest.evidenceCount).toBe(5);
    expect(vitest.evidence).toHaveLength(5);
    expect(callsOut.items[0].other.id).toBe(ext('vitest'));
  });

  it('describes the externals group and rejects unknown ids', () => {
    const g = entityDetail(ix, EXTERNALS_GROUP_ID);
    expect(ids(g.children)).toEqual([ext('node:fs'), ext('react'), ext('vitest')]);
    expectNotFound(() => entityDetail(ix, 'sym:x#y'), 'sym:x#y');
  });

  it('returns a relation with full evidence and both ends', () => {
    const rid = `calls|${fileId(P.TEST)}|${ext('vitest')}`;
    const d = relationDetail(ix, rid);
    expect(d.relation.evidence.map((e) => e.line)).toEqual([4, 5, 6, 9, 10]);
    expect(d.from.id).toBe(fileId(P.TEST));
    expect(d.to).toEqual({ id: ext('vitest'), kind: 'external', name: 'vitest' });
    expectNotFound(() => relationDetail(ix, 'calls|a|b'), 'calls|a|b');
  });
});

describe('aggregate', () => {
  it('lifts relations to the top-level frontier (exports excluded by default)', () => {
    const g = aggregate(ix, { expanded: [] });
    expect(g.root).toBe('project:.');
    expect(ids(g.nodes)).toEqual(['package:packages/shared', 'chunk:src', 'chunk:test']);
    expect(g.nodes.every((n) => n.container === undefined && !n.expanded && n.expandable)).toBe(true);
    expect(g.edges).toEqual([
      {
        id: 'chunk:src->package:packages/shared',
        from: 'chunk:src',
        to: 'package:packages/shared',
        kinds: { imports: 1, calls: 1 },
        weight: 2,
        evidenceCount: 2,
        mutual: false,
      },
      {
        id: 'chunk:test->chunk:src',
        from: 'chunk:test',
        to: 'chunk:src',
        kinds: { imports: 1, calls: 1, references: 2 },
        weight: 4,
        evidenceCount: 4,
        mutual: false,
      },
    ]);
    const src = g.nodes.find((n) => n.id === 'chunk:src')!;
    expect(src).toMatchObject({ degreeIn: 1, degreeOut: 1, files: 8, symbols: 28 });
  });

  it('draws expanded nodes as containers with nested children', () => {
    const g = aggregate(ix, { expanded: ['chunk:src', 'chunk:src/state', 'stale:id'] });
    expect(ids(g.nodes)).toEqual([
      'package:packages/shared',
      'chunk:src',
      'chunk:src/api',
      'chunk:src/hooks',
      'chunk:src/state',
      fileId(P.EVENTS),
      fileId(P.STORE),
      'chunk:src/ui/components',
      fileId(P.INDEX),
      'chunk:test',
    ]);
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    expect(byId.get('chunk:src')).toMatchObject({ expanded: true });
    expect(byId.get('chunk:src/api')?.container).toBe('chunk:src');
    expect(byId.get(fileId(P.STORE))?.container).toBe('chunk:src/state');
    const e = new Map(g.edges.map((x) => [x.id, x]));
    expect(e.get(`${fileId(P.EVENTS)}->${fileId(P.STORE)}`)).toMatchObject({ weight: 3, mutual: true, kinds: { imports: 1, references: 2 } });
    expect(e.get(`${fileId(P.STORE)}->${fileId(P.EVENTS)}`)).toMatchObject({ weight: 3, mutual: true, kinds: { imports: 1, calls: 1, extends: 1 } });
    expect(e.get(`chunk:src/hooks->chunk:src/api`)).toMatchObject({ weight: 3, kinds: { imports: 1, calls: 1, references: 1 } });
    expect(e.get(`${fileId(P.STORE)}->chunk:src/api`)).toMatchObject({ weight: 4 });
    expect(e.get(`chunk:test->chunk:src/api`)).toMatchObject({ weight: 4 });
    expect(e.has('chunk:src->package:packages/shared')).toBe(false);
    expect(e.get('chunk:src/api->package:packages/shared')).toMatchObject({ weight: 2 });
    expect(g.edges.map((x) => x.id)).toEqual([...g.edges.map((x) => x.id)].sort());
    for (const ed of g.edges) {
      expect(ed.weight).toBe(Object.values(ed.kinds).reduce((a, b) => a + (b ?? 0), 0));
    }
  });

  it('shows externals inside a synthetic group', () => {
    const g = aggregate(ix, { expanded: [], externals: true });
    expect(ids(g.nodes)).toEqual(['package:packages/shared', 'chunk:src', 'chunk:test', EXTERNALS_GROUP_ID, ext('node:fs'), ext('react'), ext('vitest')]);
    const group = g.nodes.find((n) => n.id === EXTERNALS_GROUP_ID)!;
    expect(group).toMatchObject({ kind: 'external', expanded: true, expandable: false, synthetic: true });
    expect(g.nodes.filter((n) => n.synthetic).map((n) => n.id)).toEqual([EXTERNALS_GROUP_ID]);
    expect(g.nodes.find((n) => n.id === ext('react'))).toMatchObject({ container: EXTERNALS_GROUP_ID, degreeIn: 1 });
    const e = new Map(g.edges.map((x) => [x.id, x]));
    expect(e.get(`chunk:src->${ext('react')}`)).toMatchObject({ weight: 5, kinds: { imports: 2, calls: 2, references: 1 } });
    expect(e.get(`chunk:src->${ext('node:fs')}`)).toMatchObject({ weight: 2 });
    expect(e.get(`chunk:test->${ext('vitest')}`)).toMatchObject({ weight: 2, evidenceCount: 6 });
  });

  it('draws no line when no kind of link is asked for', () => {
    expect(aggregate(ix, { expanded: ['chunk:src'] }).edges.length).toBeGreaterThan(0);
    expect(aggregate(ix, { expanded: ['chunk:src'], kinds: [] }).edges).toEqual([]);
  });

  it('hides tests, filters kinds, honours root and validates root', () => {
    const hidden = aggregate(ix, { expanded: [], hideTests: true });
    expect(ids(hidden.nodes)).toEqual(['package:packages/shared', 'chunk:src']);
    const m = sampleModel();
    const extraTest = m.entities.find((e) => e.id === fileId(P.BUTTON))!;
    extraTest.tags = ['test'];
    const local = new ModelIndex(m);
    const withTests = aggregate(local, { expanded: [] }).nodes.find((n) => n.id === 'chunk:src')!;
    const noTests = aggregate(local, { expanded: [], hideTests: true }).nodes.find((n) => n.id === 'chunk:src')!;
    expect([withTests.files, withTests.symbols, withTests.loc]).toEqual([8, 28, 158]);
    expect([noTests.files, noTests.symbols, noTests.loc]).toEqual([7, 26, 146]);
    expect(local.stats('project:.', { excludeTests: true })).toEqual({ files: 8, symbols: 28, loc: 152 });
    expect(hidden.edges.map((x) => x.id)).toEqual(['chunk:src->package:packages/shared']);

    const imports = aggregate(ix, { expanded: [], kinds: ['imports'] });
    expect(imports.edges.map((x) => [x.id, x.weight])).toEqual([
      ['chunk:src->package:packages/shared', 1],
      ['chunk:test->chunk:src', 1],
    ]);

    const rooted = aggregate(ix, { root: 'chunk:src', expanded: [] });
    expect(rooted.root).toBe('chunk:src');
    expect(ids(rooted.nodes)).toEqual(['chunk:src/api', 'chunk:src/hooks', 'chunk:src/state', 'chunk:src/ui/components', fileId(P.INDEX)]);
    expect(rooted.edges.some((x) => x.from === 'chunk:test' || x.to === 'package:packages/shared')).toBe(false);
    expectNotFound(() => aggregate(ix, { root: 'chunk:nope', expanded: [] }), 'chunk:nope');
  });

  it('keeps container-to-own-child edges (only coinciding ends are dropped)', () => {
    const m = sampleModel();
    m.relations.push({
      id: `references|${fileId(P.INDEX)}|${sym(P.INDEX, 'main')}`,
      kind: 'references',
      from: fileId(P.INDEX),
      to: sym(P.INDEX, 'main'),
      evidence: [{ file: P.INDEX, line: 6, col: 23, text: 'export async function main(userId: string): Promise<void> {' }],
    });
    const local = new ModelIndex(m);
    const collapsed = aggregate(local, { expanded: ['chunk:src'] });
    expect(collapsed.edges.some((x) => x.from === x.to)).toBe(false);
    const g = aggregate(local, { expanded: ['chunk:src', fileId(P.INDEX)] });
    expect(g.nodes.find((n) => n.id === sym(P.INDEX, 'main'))?.container).toBe(fileId(P.INDEX));
    expect(g.edges.find((x) => x.id === `${fileId(P.INDEX)}->${sym(P.INDEX, 'main')}`)).toMatchObject({ weight: 1 });
    // file-level imports stay on the expanded file container
    expect(g.edges.find((x) => x.id === `${fileId(P.INDEX)}->chunk:src/state`)?.kinds).toEqual({ imports: 1 });
    expect(g.edges.find((x) => x.id === `${sym(P.INDEX, 'main')}->chunk:src/state`)?.kinds).toEqual({ calls: 2 });
  });
});

describe('edgeDetail', () => {
  it('returns the underlying relations of an aggregate edge', () => {
    for (const expanded of [[], ['chunk:src'], ['chunk:src', 'chunk:src/state']]) {
      const g = aggregate(ix, { expanded, externals: true });
      for (const ed of g.edges) {
        const d = edgeDetail(ix, ed.from, ed.to, { externals: true });
        expect(d.total, ed.id).toBe(ed.weight);
        expect(d.relations.reduce((n, r) => n + r.relation.evidence.length, 0), ed.id).toBe(ed.evidenceCount);
      }
    }
  });

  it('matches aggregate weights exactly when given the expanded set (expanded files carry own relations)', () => {
    const expanded = ['chunk:src', fileId(P.INDEX), 'chunk:src/state', fileId(P.STORE), sym(P.STORE, 'Store')];
    for (const opts of [{}, { externals: true }, { externals: true, hideTests: true }, { kinds: ['calls' as const] }]) {
      const g = aggregate(ix, { expanded, ...opts });
      for (const ed of g.edges) {
        const d = edgeDetail(ix, ed.from, ed.to, { ...opts, expanded });
        expect(d.total, ed.id).toBe(ed.weight);
        expect(d.relations.reduce((n, r) => n + r.relation.evidence.length, 0), ed.id).toBe(ed.evidenceCount);
      }
    }
    // The repro: index.ts is expanded, so its edge to chunk:src/state carries only the file-level import.
    const repro = ['chunk:src', fileId(P.INDEX)];
    const g = aggregate(ix, { expanded: repro });
    expect(g.edges.find((x) => x.id === `${fileId(P.INDEX)}->chunk:src/state`)?.weight).toBe(1);
    expect(edgeDetail(ix, fileId(P.INDEX), 'chunk:src/state', { expanded: repro }).total).toBe(1);
    // Contract mode (no expanded) counts the whole subtree: documented over-count.
    expect(edgeDetail(ix, fileId(P.INDEX), 'chunk:src/state', {}).total).toBe(3);
    // root-scoped request
    const rooted = aggregate(ix, { root: 'chunk:src', expanded: ['chunk:src/state'] });
    for (const ed of rooted.edges) expect(edgeDetail(ix, ed.from, ed.to, { root: 'chunk:src', expanded: ['chunk:src/state'] }).total).toBe(ed.weight);
  });

  it('sorts by evidence count and resolves summaries', () => {
    const d = edgeDetail(ix, 'chunk:src', EXTERNALS_GROUP_ID, { externals: true });
    expect(d.from.id).toBe('chunk:src');
    expect(d.to).toEqual({ id: EXTERNALS_GROUP_ID, kind: 'external', name: 'Outside packages' });
    expect(d.total).toBe(7);
    expect(d.relations[0].relation.id).toBe(`calls|${sym(P.USE_USER, 'useUser')}|${ext('react')}`);
    const counts = d.relations.map((r) => r.relation.evidence.length);
    expect([...counts].sort((a, b) => b - a)).toEqual(counts);
    expect(edgeDetail(ix, 'chunk:test', 'chunk:src', { hideTests: true }).total).toBe(0);
    expect(edgeDetail(ix, 'chunk:test', 'chunk:src', { kinds: ['references'] }).total).toBe(2);
    expectNotFound(() => edgeDetail(ix, 'chunk:x', 'chunk:src', {}), 'chunk:x');
  });
});

describe('flow', () => {
  const names = (n: FlowNode): string[] => n.children.map((c) => c.entity.name);

  it('builds a callee tree in source order with evidence on each edge', () => {
    const f = flow(ix, { id: sym(P.INDEX, 'main'), direction: 'out' });
    expect(f.entity.id).toBe(sym(P.INDEX, 'main'));
    expect(f.via).toBeUndefined();
    expect(names(f)).toEqual(['createStore', 'fetchUser', 'setUser']);
    expect(f.children[1].via).toMatchObject({ kind: 'calls', evidence: [{ file: P.INDEX, line: 8 }] });
    expect(names(f.children[1])).toEqual(['fetchJson']);
    expect(names(f.children[1].children[0])).toEqual(['ApiError']);
    expect(names(f.children[2])).toEqual(['emit']);
  });

  it('marks truncation at the depth limit', () => {
    const f = flow(ix, { id: sym(P.INDEX, 'main'), direction: 'out', depth: 1 });
    expect(f.children[1]).toMatchObject({ truncated: true, children: [] });
    expect(f.children[2].truncated).toBe(true);
  });

  it('builds caller trees', () => {
    const f = flow(ix, { id: sym(P.USERS, 'fetchUser'), direction: 'in', kinds: ['calls'] });
    expect(f.children.map((c) => c.entity.id)).toEqual([sym(P.USE_USER, 'useUser'), sym(P.INDEX, 'main')]);
    expect(f.children[0].children.map((c) => c.entity.id)).toEqual([sym(P.USER_CARD, 'UserCard')]);
  });

  it('marks cycles instead of expanding them', () => {
    const f = flow(ix, { id: fileId(P.STORE), direction: 'out', kinds: ['imports'], depth: 5 });
    const events = f.children.find((c) => c.entity.id === fileId(P.EVENTS))!;
    expect(events.children).toHaveLength(1);
    expect(events.children[0]).toMatchObject({ entity: { id: fileId(P.STORE) }, cycle: true, children: [] });
    expectNotFound(() => flow(ix, { id: 'x', direction: 'out' }), 'x');
  });
});

describe('findPaths', () => {
  it('finds the shortest directed path with evidence', () => {
    const r = findPaths(ix, sym(P.INDEX, 'main'), sym(P.CLIENT, 'fetchJson'));
    expect(r.paths).toHaveLength(1);
    expect(r.paths[0].map((s) => s.entity.id)).toEqual([sym(P.INDEX, 'main'), sym(P.USERS, 'fetchUser'), sym(P.CLIENT, 'fetchJson')]);
    expect(r.paths[0][0].via).toBeUndefined();
    expect(r.paths[0][1].via).toMatchObject({ kind: 'calls', evidence: [{ file: P.INDEX, line: 8 }] });
  });

  it('returns every shortest path up to max, deterministically', () => {
    const r = findPaths(ix, sym(P.USER_CARD, 'UserCard'), sym(P.USERS, 'User'));
    expect(r.paths.map((p) => p.map((s) => s.entity.name))).toEqual([
      ['UserCard', 'displayName', 'User'],
      ['UserCard', 'useUser', 'User'],
    ]);
    expect(findPaths(ix, sym(P.USER_CARD, 'UserCard'), sym(P.USERS, 'User'), { max: 1 }).paths).toHaveLength(1);
    const files = findPaths(ix, fileId(P.INDEX), fileId(P.EVENTS), { kinds: ['imports'] });
    expect(files.paths.map((p) => p.map((s) => s.entity.id))).toEqual([[fileId(P.INDEX), fileId(P.STORE), fileId(P.EVENTS)]]);
  });

  it('handles no path, same node and unknown ids', () => {
    expect(findPaths(ix, sym(P.CLIENT, 'fetchJson'), sym(P.INDEX, 'main')).paths).toEqual([]);
    expect(findPaths(ix, sym(P.INDEX, 'main'), sym(P.INDEX, 'main')).paths).toEqual([[{ entity: ix.summary(sym(P.INDEX, 'main')) }]]);
    expectNotFound(() => findPaths(ix, 'a', sym(P.INDEX, 'main')), 'a');
  });

  it('goes through any number of steps', () => {
    const n = 20_000;
    const file = (i: number) => `file:f${i}.ts`;
    const chain = new ModelIndex({
      ...ix.model,
      entities: Array.from({ length: n }, (_, i) => ({ id: file(i), kind: 'file' as const, name: `f${i}.ts`, file: `f${i}.ts` })),
      relations: Array.from({ length: n - 1 }, (_, i) => ({ id: `r${i}`, kind: 'imports' as const, from: file(i), to: file(i + 1), evidence: [] })),
      issues: [],
    });
    const { paths } = findPaths(chain, file(0), file(n - 1));
    expect([paths.length, paths[0]?.length, paths[0]?.at(-1)?.entity.id]).toEqual([1, n, file(n - 1)]);
  });

  it('gives the first ones by name when there are more than asked for', () => {
    const file = (name: string) => `file:${name}.ts`;
    const names = ['a', 'm1', 'm2', 'm3', 'n1', 'n2', 'z'];
    const steps = [...['m1', 'm2', 'm3'].flatMap((m) => [['a', m], [m, 'n1'], [m, 'n2']]), ['n1', 'z'], ['n2', 'z']];
    const grid = new ModelIndex({
      ...ix.model,
      entities: names.map((name) => ({ id: file(name), kind: 'file' as const, name: `${name}.ts`, file: `${name}.ts` })),
      relations: steps.map(([from, to]) => ({ id: `${from}-${to}`, kind: 'imports' as const, from: file(from), to: file(to), evidence: [] })),
      issues: [],
    });
    const found = (max: number) => findPaths(grid, file('a'), file('z'), { max }).paths.map((p) => p.map((s) => s.entity.name.replace('.ts', '')).join(' '));
    expect(found(4)).toEqual(['a m1 n1 z', 'a m1 n2 z', 'a m2 n1 z', 'a m3 n1 z']);
    expect(found(100)).toEqual(['a m1 n1 z', 'a m1 n2 z', 'a m2 n1 z', 'a m2 n2 z', 'a m3 n1 z', 'a m3 n2 z']);
  });
});

describe('summarize', () => {
  it('summarizes a chunk', () => {
    const s = summarize(ix, 'chunk:src/api');
    expect(s.entity.id).toBe('chunk:src/api');
    expect(s.contents).toEqual({ function: 4, class: 1, method: 2, interface: 1, type: 1, enum: 1, variable: 1 });
    expect(s.files).toBe(2);
    expect(s.loc).toBe(56);
    expect(s.publicSurface.map((p) => [p.entity.name, p.outsideUsers])).toEqual([
      ['User', 4],
      ['fetchUser', 3],
      ['displayName', 2],
      ['Role', 1],
    ]);
    expect(ids(s.unusedExports)).toEqual([sym(P.CLIENT, 'loadToken'), sym(P.USERS, 'UserRole')]);
    expect(s.dependsOn.map((d) => [d.entity.id, d.weight])).toEqual([
      [ext('node:fs'), 2],
      ['package:packages/shared', 2],
    ]);
    expect(s.dependsOn[1].kinds).toEqual({ imports: 1, calls: 1 });
    expect(s.dependedOnBy.map((d) => [d.entity.id, d.weight])).toEqual([
      ['chunk:src/state', 4],
      ['chunk:test', 4],
      ['chunk:src/hooks', 3],
      ['chunk:src/ui/components', 2],
      [fileId(P.INDEX), 2],
    ]);
    expect(s.hotspots.slice(0, 5).map((h) => [h.entity.name, h.fanIn])).toEqual([
      ['User', 6],
      ['Role', 3],
      ['fetchUser', 3],
      ['ApiError', 2],
      ['displayName', 2],
    ]);
    expect(s.entryPoints).toEqual([]);
    expect(s.cycles).toEqual([]);
    expect(s.externals).toEqual([{ entity: { id: ext('node:fs'), kind: 'external', name: 'node:fs' }, weight: 2 }]);
  });

  it('summarizes the project', () => {
    const s = summarize(ix, 'project:.');
    expect(s.files).toBe(10);
    expect(s.dependsOn.map((d) => [d.entity.id, d.weight])).toEqual([
      [ext('react'), 5],
      [ext('node:fs'), 2],
      [ext('vitest'), 2],
    ]);
    expect(s.dependedOnBy).toEqual([]);
    expect(ids(s.entryPoints)).toEqual([fileId(P.SHARED), fileId(P.INDEX)]);
    expect(ids(s.unusedExports)).toEqual([sym(P.CLIENT, 'loadToken'), sym(P.USERS, 'UserRole')]);
    expect(s.cycles).toHaveLength(1);
    expect(s.publicSurface).toEqual([]);
  });

  it('summarizes a symbol with sibling-level dependencies', () => {
    const s = summarize(ix, sym(P.USERS, 'fetchUser'));
    expect(s.publicSurface).toEqual([{ entity: ix.summary(sym(P.USERS, 'fetchUser')), outsideUsers: 3 }]);
    expect(s.dependsOn.map((d) => [d.entity.id, d.weight, d.kinds])).toEqual([
      [fileId(P.CLIENT), 3, { calls: 1, references: 2 }],
      [sym(P.USERS, 'User'), 1, { references: 1 }],
    ]);
    expect(s.dependedOnBy.map((d) => [d.entity.id, d.weight])).toEqual([
      ['chunk:src/hooks', 1],
      ['chunk:test', 1],
      [fileId(P.INDEX), 1],
    ]);
    expect(summarize(ix, 'chunk:src/state').cycles).toHaveLength(1);
    expectNotFound(() => summarize(ix, 'chunk:x'), 'chunk:x');
    expect(summarize(ix, EXTERNALS_GROUP_ID).externals.map((x) => x.entity.id)).toEqual([ext('react'), ext('node:fs'), ext('vitest')]);
  });
});

describe('table', () => {
  it('sorts symbols by fan-in (desc by default) with id tie-break', () => {
    const t = table(ix, { kind: 'symbol', sort: 'fanIn' });
    expect(t.total).toBe(30);
    expect(t.rows[0]).toMatchObject({ entity: { id: sym(P.USERS, 'User') }, fanIn: 6, context: P.USERS });
    const fanIns = t.rows.map((r) => r.fanIn);
    expect([...fanIns].sort((a, b) => b - a)).toEqual(fanIns);
  });

  it('sorts names without regard to capitals', () => {
    const names = table(ix, { kind: 'symbol', sort: 'name', limit: 100 }).rows.map((r) => r.entity.name.toLowerCase());
    expect(names).toEqual([...names].sort());
    expect(table(ix, { kind: 'file', sort: 'name' }).rows.map((r) => r.entity.name).slice(0, 3)).toEqual(['Button.tsx', 'client.ts', 'events.ts']);
  });

  it('sorts by name asc, filters by kind/parent/q, paginates', () => {
    const files = table(ix, { kind: 'file', sort: 'name' });
    expect(files.rows.map((r) => r.entity.name)).toEqual([
      'Button.tsx',
      'client.ts',
      'events.ts',
      'index.ts',
      'index.ts',
      'store.ts',
      'UserCard.tsx',
      'users.test.ts',
      'users.ts',
      'useUser.ts',
    ]);
    expect(files.rows[3].entity.id).toBe(fileId(P.SHARED));
    expect(files.rows[3].context).toBe('packages/shared');
    expect(files.rows.find((r) => r.entity.id === fileId(P.TEST))?.tags).toEqual(['test']);

    const api = table(ix, { parent: 'chunk:src/api', kind: 'symbol' });
    expect(api.total).toBe(11);
    const page = table(ix, { parent: 'chunk:src/api', kind: 'symbol', sort: 'name', limit: 3, offset: 3 });
    expect(page.total).toBe(11);
    expect(page.rows.map((r) => r.entity.name)).toEqual(api.rows.slice(3, 6).map((r) => r.entity.name));
    const q = table(ix, { kind: 'symbol', q: 'USER' });
    expect(q.rows.every((r) => (r.entity.name + r.entity.file).toLowerCase().includes('user'))).toBe(true);
    const method = table(ix, { q: 'isClientError' }).rows[0];
    expect(method.context).toBe(`${P.CLIENT}#ApiError`);
    expect(table(ix, { kind: 'structure', sort: 'kind' }).rows[0].entity.kind).toBe('project');
    expect(table(ix, { kind: 'chunk', sort: 'loc', dir: 'asc' }).rows[0].loc).toBeLessThanOrEqual(table(ix, { kind: 'chunk', sort: 'loc', dir: 'asc' }).rows[1].loc);
    const exported = table(ix, { kind: 'type', sort: 'exported' });
    expect(exported.rows.map((r) => r.entity.exported)).toEqual([true, false]);
    expectNotFound(() => table(ix, { parent: 'chunk:nope' }), 'chunk:nope');
  });
});

describe('cycles', () => {
  it('finds the store <-> events import cycle with a concrete loop', () => {
    expect(cycles(ix)).toEqual([
      {
        files: [ix.summary(fileId(P.EVENTS)), ix.summary(fileId(P.STORE))],
        loop: [`imports|${fileId(P.EVENTS)}|${fileId(P.STORE)}`, `imports|${fileId(P.STORE)}|${fileId(P.EVENTS)}`],
      },
    ]);
  });

  it('reports self-imports and longer loops', () => {
    const m: Model = sampleModel();
    const ev = (file: string) => [{ file, line: 1, col: 1, text: 'import' }];
    const imp = (a: string, b: string) => ({ id: `imports|${fileId(a)}|${fileId(b)}`, kind: 'imports' as const, from: fileId(a), to: fileId(b), evidence: ev(a) });
    m.relations.push(imp(P.TEST, P.TEST), imp(P.BUTTON, P.SHARED), imp(P.SHARED, P.CLIENT), imp(P.CLIENT, P.BUTTON));
    const c = cycles(new ModelIndex(m));
    expect(c.map((x) => x.files.map((f) => f.id))).toEqual([
      [fileId(P.SHARED), fileId(P.CLIENT), fileId(P.BUTTON)],
      [fileId(P.EVENTS), fileId(P.STORE)],
      [fileId(P.TEST)],
    ]);
    expect(c[0].loop).toEqual([
      `imports|${fileId(P.SHARED)}|${fileId(P.CLIENT)}`,
      `imports|${fileId(P.CLIENT)}|${fileId(P.BUTTON)}`,
      `imports|${fileId(P.BUTTON)}|${fileId(P.SHARED)}`,
    ]);
    expect(c[2].loop).toEqual([`imports|${fileId(P.TEST)}|${fileId(P.TEST)}`]);
  });

  it('goes round through every file of a cycle, not only the shortest way', () => {
    const m: Model = sampleModel();
    const ev = (file: string) => [{ file, line: 1, col: 1, text: 'import' }];
    const imp = (a: string, b: string) => ({ id: `imports|${fileId(a)}|${fileId(b)}`, kind: 'imports' as const, from: fileId(a), to: fileId(b), evidence: ev(a) });
    // Shared <-> Client is the shortest way; Button and Test are only reached by going on
    m.relations.push(imp(P.SHARED, P.CLIENT), imp(P.CLIENT, P.SHARED), imp(P.CLIENT, P.BUTTON), imp(P.BUTTON, P.TEST), imp(P.TEST, P.CLIENT));
    const [c] = cycles(new ModelIndex(m));
    const steps = c.loop.map((id) => id.split('|').slice(1));
    expect(new Set(steps.map(([from]) => from))).toEqual(new Set(c.files.map((f) => f.id)));
    expect(steps[0][0]).toBe(c.files[0].id);
    steps.forEach(([, to], i) => expect(to).toBe(steps[(i + 1) % steps.length][0]));
  });
});
