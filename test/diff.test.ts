import { describe, expect, it } from 'vitest';
import type { Model } from '../src/model/types.js';
import { diffIssues, diffModels } from '../src/diff/index.js';
import { ModelIndex, parseRules } from '../src/query/index.js';
import { P, ext, fileId, sampleModel, sampleModelChanged, sym } from './helpers/sample-model.js';

describe('diffModels', () => {
  it('reports nothing for identical models', () => {
    const d = diffModels(sampleModel(), sampleModel());
    expect(d.entities).toEqual({ added: [], removed: [], changed: [] });
    expect(d.relations).toEqual({ added: [], removed: [] });
    expect(d.structureEdges).toEqual([]);
    expect(d.stats).toEqual({ entitiesAdded: 0, entitiesRemoved: 0, entitiesChanged: 0, relationsAdded: 0, relationsRemoved: 0, filesTouched: 0, issuesAdded: 0, issuesRemoved: 0 });
    expect(d.issues).toEqual({ added: [], removed: [] });
    expect(d.base).toEqual({ source: 'git:main', generatedAt: '2026-12-01T10:00:00.000Z' });
  });

  it('diffs entities: added, removed (base summaries) and changed fields', () => {
    const d = diffModels(sampleModel(), sampleModelChanged());
    expect(d.head).toEqual({ source: 'working tree', generatedAt: '2026-12-11T10:00:00.000Z' });
    expect(d.entities.added.map((e) => e.id)).toEqual([sym(P.USERS, 'deleteUser'), sym(P.USE_USER, 'store')]);
    expect(d.entities.removed.map((e) => e.id)).toEqual([ext('node:fs'), sym(P.CLIENT, 'loadToken')]);
    expect(d.entities.removed[1]).toMatchObject({ kind: 'function', file: P.CLIENT, line: 23, exported: true });

    const changed = new Map(d.entities.changed.map((c) => [c.entity.id, c]));
    expect(d.entities.changed.map((c) => c.entity.id)).toEqual([
      fileId(P.CLIENT),
      fileId(P.USERS),
      fileId(P.USE_USER),
      fileId(P.EVENTS),
      fileId(P.TEST),
      sym(P.USERS, 'displayName'),
      sym(P.USERS, 'fetchUser'),
      sym(P.USE_USER, 'useUser'),
      sym(P.EVENTS, 'Listener'),
    ]);
    expect(changed.get(sym(P.USERS, 'fetchUser'))).toEqual({
      entity: expect.objectContaining({ id: sym(P.USERS, 'fetchUser') }),
      fields: ['signature', 'hash'],
      before: 'async function fetchUser(id: string): Promise<User>',
      after: 'async function fetchUser(id: string, opts?: { signal?: AbortSignal }): Promise<User>',
    });
    expect(changed.get(sym(P.USERS, 'displayName'))).toEqual({ entity: expect.objectContaining({ name: 'displayName' }), fields: ['hash'] });
    expect(changed.get(sym(P.EVENTS, 'Listener'))).toMatchObject({ fields: ['exported', 'hash'], before: 'not exported', after: 'exported' });
    expect(changed.get(fileId(P.CLIENT))?.fields).toEqual(['hash']);
  });

  it('diffs relations by id with evidence from the right model', () => {
    const d = diffModels(sampleModel(), sampleModelChanged());
    expect(d.relations.added.map((r) => r.relationId)).toEqual([
      `calls|${sym(P.USERS, 'deleteUser')}|${sym(P.CLIENT, 'fetchJson')}`,
      `calls|${sym(P.USE_USER, 'store')}|${sym(P.STORE, 'createStore')}`,
      `calls|${sym(P.USE_USER, 'useUser')}|${sym(P.STORE, 'Store.setUser')}`,
      `exports|${fileId(P.USERS)}|${sym(P.USERS, 'deleteUser')}`,
      `exports|${fileId(P.EVENTS)}|${sym(P.EVENTS, 'Listener')}`,
      `imports|${fileId(P.USE_USER)}|${fileId(P.STORE)}`,
      `references|${sym(P.USE_USER, 'useUser')}|${sym(P.USE_USER, 'store')}`,
    ]);
    const imp = d.relations.added.find((r) => r.kind === 'imports')!;
    expect(imp.from.id).toBe(fileId(P.USE_USER));
    expect(imp.to.id).toBe(fileId(P.STORE));
    expect(imp.evidence).toEqual([{ file: P.USE_USER, line: 3, col: 29, text: "import { createStore } from '../state/store';" }]);

    expect(d.relations.removed.map((r) => r.relationId)).toEqual([
      `calls|${sym(P.CLIENT, 'loadToken')}|${ext('node:fs')}`,
      `exports|${fileId(P.CLIENT)}|${sym(P.CLIENT, 'loadToken')}`,
      `imports|${fileId(P.CLIENT)}|${ext('node:fs')}`,
    ]);
    // removed relation ends resolve against the base model
    expect(d.relations.removed[0].from).toMatchObject({ id: sym(P.CLIENT, 'loadToken'), kind: 'function', line: 23 });
    expect(d.relations.removed[0].to).toEqual({ id: ext('node:fs'), kind: 'external', name: 'node:fs' });
  });

  it('lifts relation changes to chunk-level structure edges', () => {
    const d = diffModels(sampleModel(), sampleModelChanged());
    expect(d.structureEdges.map((s) => [s.from.id, s.to.id, s.before, s.after])).toEqual([
      ['chunk:src/api', ext('node:fs'), 2, 0],
      ['chunk:src/hooks', 'chunk:src/state', 0, 3],
    ]);
    expect(d.structureEdges[0].to.kind).toBe('external');
  });

  it('computes stats and is symmetric', () => {
    const fwd = diffModels(sampleModel(), sampleModelChanged());
    expect(fwd.stats).toEqual({ entitiesAdded: 2, entitiesRemoved: 2, entitiesChanged: 9, relationsAdded: 7, relationsRemoved: 3, filesTouched: 5, issuesAdded: 2, issuesRemoved: 2 });
    const back = diffModels(sampleModelChanged(), sampleModel());
    expect(back.entities.added.map((e) => e.id)).toEqual(fwd.entities.removed.map((e) => e.id));
    expect(back.entities.removed.map((e) => e.id)).toEqual(fwd.entities.added.map((e) => e.id));
    expect(back.relations.added.map((r) => r.relationId)).toEqual(fwd.relations.removed.map((r) => r.relationId));
    expect(back.structureEdges.map((s) => [s.from.id, s.to.id, s.before, s.after])).toEqual([
      ['chunk:src/api', ext('node:fs'), 0, 2],
      ['chunk:src/hooks', 'chunk:src/state', 3, 0],
    ]);
  });

  it('caps evidence per relation and is deterministic regardless of input order', () => {
    const base = sampleModel();
    const head = sampleModelChanged();
    const r = head.relations.find((x) => x.id === `calls|${sym(P.USERS, 'deleteUser')}|${sym(P.CLIENT, 'fetchJson')}`)!;
    r.evidence = Array.from({ length: 30 }, (_, i) => ({ file: P.USERS, line: i + 1, col: 1, text: 'x' }));
    const d1 = diffModels(base, head);
    expect(d1.relations.added[0].evidence).toHaveLength(10);
    const shuffledBase = { ...base, entities: [...base.entities].reverse(), relations: [...base.relations].reverse() };
    const shuffledHead = { ...head, entities: [...head.entities].reverse(), relations: [...head.relations].reverse() };
    expect(JSON.stringify(diffModels(shuffledBase, shuffledHead))).toBe(JSON.stringify(d1));
  });
});

/** Every line number in the model moved down by `n` (as if lines were inserted at the top of every file). */
function shiftLines(m: Model, n: number): Model {
  const c = JSON.parse(JSON.stringify(m)) as Model;
  for (const e of c.entities) if (e.range) e.range = { start: { ...e.range.start, line: e.range.start.line + n }, end: { ...e.range.end, line: e.range.end.line + n } };
  for (const r of c.relations) r.evidence = r.evidence.map((ev) => ({ ...ev, line: ev.line + n }));
  c.issues = c.issues.map((i) => ({ ...i, line: i.line + n }));
  return c;
}

describe('diffModels: import cycles', () => {
  const files = [P.SHARED, P.CLIENT, P.BUTTON, P.TEST];
  /** The sample without imports between these files, and then with these. */
  const withImports = (...pairs: Array<[number, number]>): Model => {
    const m = sampleModel();
    const own = new Set(files.map(fileId));
    m.relations = m.relations.filter((r) => !(r.kind === 'imports' && own.has(r.from) && own.has(r.to)));
    for (const [a, b] of pairs)
      m.relations.push({ id: `imports|${fileId(files[a])}|${fileId(files[b])}`, kind: 'imports', from: fileId(files[a]), to: fileId(files[b]), evidence: [{ file: files[a], line: 1, col: 1, text: 'import' }] });
    return m;
  };
  const cyclesIn = (d: ReturnType<typeof diffIssues>) => [d.added, d.removed].map((l) => l.filter((i) => i.kind === 'import-cycle').length);
  const four = withImports([0, 1], [1, 2], [2, 3], [3, 0]);
  const twice = withImports([0, 1], [1, 0], [2, 3], [3, 2]);

  it('does not call the smaller cycles that are left of one newly broken', () => {
    expect(cyclesIn(diffIssues(four, twice))).toEqual([0, 0]);
  });
  it('says so when a cycle got bigger, and does not call the smaller one fixed', () => {
    expect(cyclesIn(diffIssues(twice, four))).toEqual([1, 0]);
  });
  it('still says when one came or was taken away', () => {
    const none = withImports([0, 1]);
    expect(cyclesIn(diffIssues(none, four))).toEqual([1, 0]);
    expect(cyclesIn(diffIssues(four, none))).toEqual([0, 1]);
  });
});

describe('diffModels: issues', () => {
  it('matches issues by id: newly broken and fixed, worst first, as views', () => {
    const d = diffModels(sampleModel(), sampleModelChanged());
    expect(d.issues.added.map((i) => [i.kind, i.severity, i.file, i.line, i.target])).toEqual([
      ['call-mismatch', 'error', P.USERS, 35, 'fetchJson'],
      ['unused-export', 'info', P.USERS, 34, 'deleteUser'],
    ]);
    expect(d.issues.removed.map((i) => [i.kind, i.severity, i.file, i.line, i.target])).toEqual([
      ['missing-member', 'error', P.CLIENT, 24, "readFileSync('.token', 'utf8').strip"],
      ['unused-export', 'info', P.CLIENT, 23, 'loadToken'],
    ]);
    // Views carry summaries; removed ones resolve against the base model.
    expect(d.issues.added[0].scopeSummary).toMatchObject({ id: sym(P.USERS, 'deleteUser'), kind: 'function' });
    expect(d.issues.added[0].relatedSummary).toMatchObject({ id: sym(P.CLIENT, 'fetchJson') });
    expect(d.issues.removed[0].scopeSummary).toMatchObject({ id: sym(P.CLIENT, 'loadToken'), kind: 'function', line: 23 });
    // Symmetric.
    const back = diffModels(sampleModelChanged(), sampleModel());
    expect(back.issues.added.map((i) => i.id)).toEqual(d.issues.removed.map((i) => i.id));
    expect(back.issues.removed.map((i) => i.id)).toEqual(d.issues.added.map((i) => i.id));
  });

  it('a pure line shift adds and removes nothing (ids carry no line numbers)', () => {
    for (const m of [sampleModel(), sampleModelChanged()]) {
      const shifted = shiftLines(m, 7);
      const d = diffIssues(m, shifted);
      expect(d).toEqual({ added: [], removed: [] });
      // Derived issues moved with the code.
      const before = new ModelIndex(m).derivedIssues();
      const after = new ModelIndex(shifted).derivedIssues();
      expect(after.map((i) => i.id)).toEqual(before.map((i) => i.id));
      expect(after.map((i) => i.line)).toEqual(before.map((i) => (i.kind === 'orphan-file' ? i.line : i.line + 7)));
    }
  });

  it('rules: both sides use the same rules by default, so only new violations are "added"', () => {
    const rules = parseRules(
      JSON.stringify({
        rules: [
          { name: 'hooks must not use api', from: 'src/hooks/**', to: 'src/api/**' },
          { name: 'hooks must not use state', from: 'src/hooks/**', to: 'src/state/**', kinds: ['imports'] },
        ],
      }),
    );
    expect(rules.errors).toEqual([]);
    const d = diffModels(sampleModel(), sampleModelChanged(), { rules });
    const addedRules = d.issues.added.filter((i) => i.kind === 'rule-violation');
    // The changed model adds `import { createStore } from '../state/store'` to useUser.ts.
    expect(addedRules.map((i) => [i.target, i.file, i.line, i.related])).toEqual([['hooks must not use state', P.USE_USER, 3, fileId(P.STORE)]]);
    expect(d.issues.removed.filter((i) => i.kind === 'rule-violation')).toEqual([]);
    expect(d.stats.issuesAdded).toBe(d.issues.added.length);
    // A rule that existed on both sides: its old violations are not "added".
    const hooksToApi = new ModelIndex(sampleModel(), { rules }).allIssues().filter((i) => i.target === 'hooks must not use api');
    expect(hooksToApi.length).toBeGreaterThan(0);
    for (const v of hooksToApi) expect(d.issues.added.map((i) => i.id)).not.toContain(v.id);
    // With explicit (empty) base rules every head violation counts as added.
    const none = parseRules('{"rules":[]}');
    const d2 = diffIssues(sampleModel(), sampleModelChanged(), { rules, baseRules: none });
    expect(d2.added.filter((i) => i.target === 'hooks must not use api').length).toBeGreaterThan(0);
  });

  it('is deterministic and accepts prebuilt indexes', () => {
    const rules = parseRules(JSON.stringify({ rules: [{ name: 'r', from: 'src/hooks/**', to: 'src/state/**' }] }));
    const base = sampleModel();
    const head = sampleModelChanged();
    const a = diffModels(base, head, { rules });
    const b = diffModels(base, head, { rules, baseIndex: new ModelIndex(base, { rules }), headIndex: new ModelIndex(head, { rules }) });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(diffModels(sampleModel(), sampleModelChanged(), { rules }))).toBe(JSON.stringify(a));
  });
});
