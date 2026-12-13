import { describe, expect, it } from 'vitest';
import type { Entity, Issue, Model, Relation } from '../src/model/types.js';
import { ISSUE_KINDS, compareIssues } from '../src/model/types.js';
import {
  EXTERNALS_GROUP_ID,
  ModelIndex,
  NotFoundError,
  aggregate,
  assignIssueIds,
  entityDetail,
  globToRegExp,
  issues,
  meta,
  orphanExemption,
  parseRules,
  summarize,
  tree,
} from '../src/query/index.js';
import { P, ext, fileId, sampleModel, sampleModelChanged, sym } from './helpers/sample-model.js';
import { syntheticModel } from './helpers/synthetic-model.js';

const ix = new ModelIndex(sampleModel());
const ANALYZER_KINDS = ['unresolved-import', 'missing-export', 'unresolved-name', 'missing-member', 'call-mismatch', 'undeclared-dependency'];

/** Copy of a model with every line number moved down by `by` (as if a header were inserted in every file). */
function shiftLines(m: Model, by: number): Model {
  const c = structuredClone(m);
  for (const e of c.entities) {
    if (e.range) {
      e.range.start.line += by;
      e.range.end.line += by;
    }
  }
  for (const r of c.relations) for (const ev of r.evidence) ev.line += by;
  for (const i of c.issues) i.line += by;
  return c;
}

function rulesFor(rules: unknown[]): ReturnType<typeof parseRules> {
  return parseRules(JSON.stringify({ rules }));
}

describe('sample model issues', () => {
  it('carries every analyzer kind with well-formed ids, scopes and evidence', () => {
    const m = sampleModel();
    expect(new Set(m.issues.map((i) => i.kind))).toEqual(new Set(ANALYZER_KINDS));
    expect([...m.issues].sort(compareIssues)).toEqual(m.issues);
    for (const i of m.issues) {
      expect(i.id.startsWith(`${i.kind}|${i.file}|${i.scope}|${i.target}|`), i.id).toBe(true);
      expect(i.id).not.toMatch(new RegExp(`\\|${i.line}\\|`));
      expect(ix.has(i.scope), i.scope).toBe(true);
      if (i.related) expect(ix.has(i.related), i.related).toBe(true);
    }
    expect(new Set(sampleModelChanged().issues.map((i) => i.kind))).toEqual(new Set(ANALYZER_KINDS));
  });

  it('adds the derived structure issues: the store<->events cycle and the unused exports', () => {
    const derived = ix.derivedIssues();
    expect(derived.map((i) => i.id)).toEqual([
      'unused-export|src/api/client.ts|sym:src/api/client.ts#loadToken|loadToken|0',
      'unused-export|src/api/users.ts|sym:src/api/users.ts#UserRole|UserRole|0',
      'import-cycle|src/state/events.ts|file:src/state/events.ts|src/state/events.ts <-> src/state/store.ts|0',
    ]);
    const cycle = derived[2];
    expect(cycle).toMatchObject({
      kind: 'import-cycle',
      severity: 'warn',
      source: 'structure',
      file: P.EVENTS,
      line: 1,
      col: 28,
      text: "import type { Store } from './store';",
      scope: fileId(P.EVENTS),
    });
    expect(cycle.message).toBe('Import cycle (2 files): src/state/events.ts -> src/state/store.ts -> src/state/events.ts');
    const unused = derived[0];
    expect(unused).toMatchObject({ severity: 'info', line: 23, col: 17, text: 'export function loadToken(): string {', target: 'loadToken' });
    expect(ix.allIssues()).toHaveLength(8 + 3);
    expect([...ix.allIssues()].sort(compareIssues)).toEqual(ix.allIssues());
  });

  it('summarize.unusedExports and unused-export issues use the same predicate', () => {
    for (const m of [sampleModel(), sampleModelChanged()]) {
      const local = new ModelIndex(m);
      const fromSummary = summarize(local, 'project:.').unusedExports.map((s) => s.id);
      const fromIssues = local.derivedIssues().filter((i) => i.kind === 'unused-export').map((i) => i.scope).sort();
      expect(fromIssues).toEqual(fromSummary);
    }
    expect(new ModelIndex(sampleModelChanged()).derivedIssues().filter((i) => i.kind === 'unused-export').map((i) => i.target)).toEqual(['UserRole', 'deleteUser']);
  });

  it('issue ids survive edits that only move lines (analyzer and derived)', () => {
    const rules = rulesFor([{ name: 'hooks stay off the api', from: 'src/hooks/**', to: 'src/api/**' }]);
    const a = new ModelIndex(sampleModel(), { rules });
    const b = new ModelIndex(shiftLines(sampleModel(), 5), { rules });
    expect(b.allIssues().map((i) => i.id)).toEqual(a.allIssues().map((i) => i.id));
    expect(b.allIssues().map((i) => i.line)).toEqual(a.allIssues().map((i) => i.line + (i.kind === 'orphan-file' ? 0 : 5)));
  });

  it('ModelIndex fills defaults for legacy models without mutating them', () => {
    const m = sampleModel() as Partial<Model>;
    delete m.issues;
    delete m.typecheck;
    delete m.dependenciesInstalled;
    const legacy = new ModelIndex(m as Model);
    expect('issues' in m).toBe(false);
    const mm = meta(legacy, { revision: 0, watching: false, hasDiff: false });
    expect(mm.typecheck).toEqual({ enabled: false });
    expect(mm.dependenciesInstalled).toBe(true);
    expect(mm.issueCounts).toEqual({ error: 0, warn: 1, info: 2 });
    expect(legacy.allIssues().every((i) => i.source === 'structure')).toBe(true);
  });

  it('dedupes issue ids (analyzer first) and attaches unknown scopes to their file or the root', () => {
    const m = sampleModel();
    const dup = { ...m.issues[0], message: 'duplicate' };
    const stray: Issue = { ...m.issues[0], id: 'unresolved-name|src/gone.ts|sym:src/gone.ts#x|y|0', file: 'src/gone.ts', scope: 'sym:src/gone.ts#x' };
    const fileOnly: Issue = { ...m.issues[0], id: `unresolved-name|${P.BUTTON}|sym:${P.BUTTON}#Gone|y|0`, file: P.BUTTON, scope: `sym:${P.BUTTON}#Gone` };
    m.issues.push(dup, stray, fileOnly);
    m.issues.sort(compareIssues);
    const local = new ModelIndex(m);
    expect(local.allIssues().filter((i) => i.id === dup.id).map((i) => i.message)).not.toContain('duplicate');
    expect(local.issueOwner(fileOnly)).toBe(fileId(P.BUTTON));
    expect(local.issueOwner(stray)).toBeUndefined();
    expect(local.issuesUnder('project:.').map((i) => i.id)).toContain(stray.id);
    expect(local.issuesUnder('chunk:src').map((i) => i.id)).not.toContain(stray.id);
    expect(local.issueCounts('project:.')).toEqual(local.totalIssueCounts());
  });
});

describe('roll-ups', () => {
  it('tree and aggregate nodes carry error+warn badges; info is not counted; clean nodes carry none', () => {
    const top = tree(ix);
    expect(top.find((n) => n.id === 'chunk:test')?.issues).toEqual({ error: 0, warn: 1, info: 0 });
    expect(top.find((n) => n.id === 'package:packages/shared')?.issues).toBeUndefined();
    const api = tree(ix, 'chunk:src/api');
    // client.ts: missing-member (error) + loadToken unused (info, not counted)
    expect(api.find((n) => n.id === fileId(P.CLIENT))?.issues).toEqual({ error: 1, warn: 0, info: 0 });
    const g = aggregate(ix, { expanded: ['chunk:src'], externals: true });
    expect(g.nodes.find((n) => n.id === 'chunk:src')?.issues).toEqual({ error: 6, warn: 2, info: 0 });
    expect(g.nodes.find((n) => n.id === 'chunk:src/state')?.issues).toEqual({ error: 2, warn: 1, info: 0 });
    expect(g.nodes.find((n) => n.id === EXTERNALS_GROUP_ID)?.issues).toBeUndefined();
  });

  it('hideTests leaves issues of test files out of container counts', () => {
    expect(ix.issueCounts('project:.')).toEqual({ error: 6, warn: 3, info: 2 });
    expect(ix.issueCounts('project:.', { excludeTests: true })).toEqual({ error: 6, warn: 2, info: 2 });
  });

  it('entityDetail lists the issues inside an entity with rolled-up counts', () => {
    const card = entityDetail(ix, fileId(P.USER_CARD));
    expect(card.issues.map((i) => i.kind)).toEqual(['unresolved-import', 'unresolved-name']);
    expect(card.issues[1].scopeSummary).toEqual(ix.summary(sym(P.USER_CARD, 'UserCard')));
    expect(card.issueCounts).toEqual({ error: 2, warn: 0, info: 0 });
    const main = entityDetail(ix, sym(P.INDEX, 'main'));
    expect(main.issues).toHaveLength(1);
    expect(main.issues[0]).toMatchObject({ kind: 'call-mismatch', severity: 'warn', relatedSummary: ix.summary(sym(P.USERS, 'fetchUser')) });
    const src = entityDetail(ix, 'chunk:src');
    expect(src.issueCounts).toEqual({ error: 6, warn: 2, info: 2 });
    expect(src.issues.map((i) => i.severity)).toEqual(['error', 'error', 'error', 'error', 'error', 'error', 'warn', 'warn', 'info', 'info']);
    const clean = entityDetail(ix, 'package:packages/shared');
    expect(clean.issues).toEqual([]);
    expect(clean.issueCounts).toEqual({ error: 0, warn: 0, info: 0 });
    expect(entityDetail(ix, EXTERNALS_GROUP_ID)).toMatchObject({ issues: [], issueCounts: { error: 0, warn: 0, info: 0 } });
  });

  it('structure entities list at most 200 issues, worst first', () => {
    const big = new ModelIndex(syntheticModel({ issueEveryFiles: 1, issueEverySymbols: 1 }));
    const d = entityDetail(big, 'project:.');
    expect(d.issues).toHaveLength(200);
    expect(d.issueCounts.error + d.issueCounts.warn + d.issueCounts.info).toBe(big.allIssues().length);
    expect(d.issues[0].severity).toBe('error');
    const fileWithMany = big.ofKind('file')[0].id;
    expect(entityDetail(big, fileWithMany).issues.length).toBe(big.issuesUnder(fileWithMany).length);
  });
});

describe('issues projection', () => {
  it('returns every issue sorted by severity, then position, with facets and model info', () => {
    const r = issues(ix);
    expect(r.total).toBe(11);
    expect(r.counts).toEqual({ error: 6, warn: 3, info: 2 });
    expect(r.byKind).toEqual({ 'unresolved-import': 1, 'missing-export': 1, 'unresolved-name': 2, 'missing-member': 2, 'call-mismatch': 1, 'undeclared-dependency': 1, 'import-cycle': 1, 'unused-export': 2 });
    expect(Object.keys(r.byKind)).toEqual(ISSUE_KINDS.filter((k) => k in r.byKind));
    expect(r.issues.map((i) => i.severity)).toEqual(['error', 'error', 'error', 'error', 'error', 'error', 'warn', 'warn', 'warn', 'info', 'info']);
    expect(r.issues[0]).toMatchObject({ file: P.CLIENT, line: 24, kind: 'missing-member' });
    expect(r.typecheck).toEqual({ enabled: true, files: 10, ms: 120 });
    expect(r.dependenciesInstalled).toBe(true);
    expect(r.rulesErrors).toBeUndefined();
  });

  it('filters by severity, kind, scope and text; facets ignore their own filter', () => {
    const errs = issues(ix, { severity: ['error'] });
    expect(errs.total).toBe(6);
    expect(errs.counts).toEqual({ error: 6, warn: 3, info: 2 }); // severity facet ignores the severity filter
    expect(errs.byKind['import-cycle']).toBeUndefined(); // kind facet honours it
    const cyc = issues(ix, { kind: ['import-cycle'] });
    expect(cyc.issues.map((i) => i.kind)).toEqual(['import-cycle']);
    expect(cyc.counts).toEqual({ error: 0, warn: 1, info: 0 });
    expect(cyc.byKind['unused-export']).toBe(2);
    const state = issues(ix, { scope: 'chunk:src/state' });
    expect(state.issues.map((i) => i.file).sort()).toEqual([P.EVENTS, P.EVENTS, P.STORE]);
    const q = issues(ix, { q: 'LOCATION' });
    expect(q.issues.map((i) => i.target)).toEqual(['location']);
    expect(issues(ix, { severity: ['warn', 'info'], kind: ['unused-export', 'call-mismatch'] }).total).toBe(3);
  });

  it('pages with limit/offset and validates the scope', () => {
    const all = issues(ix).issues.map((i) => i.id);
    const page = issues(ix, { limit: 4, offset: 4 });
    expect(page.total).toBe(11);
    expect(page.issues.map((i) => i.id)).toEqual(all.slice(4, 8));
    expect(issues(ix, { limit: 0 }).issues).toEqual([]);
    expect(issues(ix, { scope: EXTERNALS_GROUP_ID }).total).toBe(0);
    expect(() => issues(ix, { scope: 'chunk:nope' })).toThrow(NotFoundError);
  });

  it('is deterministic regardless of input order', () => {
    const m = sampleModel();
    const shuffled: Model = { ...m, entities: [...m.entities].reverse(), relations: [...m.relations].reverse(), issues: [...m.issues].reverse() };
    expect(JSON.stringify(issues(new ModelIndex(shuffled)))).toBe(JSON.stringify(issues(ix)));
  });
});

describe('rules (lay.rules.json)', () => {
  it('reports one rule-violation per violating relation per evidence site', () => {
    const rules = rulesFor([{ name: 'hooks stay off the api', from: 'src/hooks/**', to: 'src/api/**' }]);
    const local = new ModelIndex(sampleModel(), { rules });
    expect(local.hasRules).toBe(true);
    const v = local.derivedIssues().filter((i) => i.kind === 'rule-violation');
    expect(v.map((i) => [i.line, i.scope, i.related, i.id.split('|').at(-1)])).toEqual([
      [2, fileId(P.USE_USER), fileId(P.USERS), '0'],
      [5, sym(P.USE_USER, 'useUser'), sym(P.USERS, 'User'), '0'],
      [6, sym(P.USE_USER, 'useUser'), sym(P.USERS, 'User'), '1'],
      [9, sym(P.USE_USER, 'useUser'), sym(P.USERS, 'fetchUser'), '2'],
    ]);
    expect(v[0]).toMatchObject({
      id: `rule-violation|${P.USE_USER}|${fileId(P.USE_USER)}|hooks stay off the api|0`,
      severity: 'error',
      source: 'rules',
      target: 'hooks stay off the api',
      message: 'Rule "hooks stay off the api": src/hooks/useUser.ts imports src/api/users.ts',
      text: "import { fetchUser, type User } from '../api/users';",
    });
    expect(v[3].message).toBe('Rule "hooks stay off the api": src/hooks/useUser.ts calls fetchUser (src/api/users.ts)');
    expect(meta(local, { revision: 0, watching: false, hasDiff: false }).hasRules).toBe(true);
    expect(issues(local, { kind: ['rule-violation'] }).total).toBe(4);
  });

  it('honours kinds and severity, skips externals and exports', () => {
    const rules = rulesFor([
      { name: 'imports only', from: 'src/hooks/**', to: 'src/api/**', kinds: ['imports'], severity: 'warn' },
      { name: 'no react in ui', from: 'src/ui/**', to: '**' },
      { name: 'exports never count', from: 'src/api/**', to: 'src/api/**', kinds: ['exports'] },
    ]);
    const v = new ModelIndex(sampleModel(), { rules }).derivedIssues().filter((i) => i.kind === 'rule-violation');
    const byRule = (n: string) => v.filter((i) => i.target === n);
    expect(byRule('imports only').map((i) => [i.line, i.severity])).toEqual([[2, 'warn']]);
    // "no react in ui": every relation from ui files to project files, never to ext:react
    expect(byRule('no react in ui').every((i) => !i.related?.startsWith('ext:'))).toBe(true);
    expect(byRule('no react in ui').length).toBeGreaterThan(0);
    // `exports` is honoured when listed explicitly (file -> own symbols)
    expect(byRule('exports never count').length).toBeGreaterThan(0);
    const dflt = rulesFor([{ name: 'd', from: 'src/api/**', to: 'src/api/**' }]).rules[0];
    expect(dflt.kinds).not.toContain('exports');
  });

  it('collects rules-file problems without throwing and surfaces them in IssuesResponse.rulesErrors', () => {
    expect(parseRules('{ nope').errors[0]).toMatch(/^lay\.rules\.json: invalid JSON/);
    expect(parseRules('[]').errors[0]).toMatch(/expected an object/);
    expect(parseRules('{"rules": 3}').errors).toEqual(['lay.rules.json: "rules" must be an array']);
    const cfg = parseRules(
      JSON.stringify({
        rules: [
          { name: 'ok', from: 'a/**', to: 'b/**', extra: true },
          { name: 'bad kind', from: 'a/**', to: 'b/**', kinds: ['imports', 'uses'] },
          { name: 'bad severity', from: 'a/**', to: 'b/**', severity: 'fatal' },
          { from: 'a/**', to: 'b/**' },
          { name: 'ok', from: 'c/**', to: 'd/**' },
          'string rule',
        ],
        other: 1,
      }),
    );
    expect(cfg.rules.map((r) => r.name)).toEqual(['ok']);
    expect(cfg.errors).toHaveLength(7);
    expect(cfg.errors.join('\n')).toMatch(/unknown key "other"/);
    expect(cfg.errors.join('\n')).toMatch(/unknown key "extra"/);
    expect(cfg.errors.join('\n')).toMatch(/unknown relation kind\(s\) "uses"/);
    expect(cfg.errors.join('\n')).toMatch(/duplicate rule name "ok"/);
    const local = new ModelIndex(sampleModel(), { rules: cfg });
    expect(issues(local).rulesErrors).toEqual(cfg.errors);
    expect(new ModelIndex(sampleModel(), { rules: { rules: [], errors: [] } }).hasRules).toBe(true);
  });

  it('globs: * within a segment, ** across (including zero) segments, literals escaped', () => {
    const m = (g: string, p: string) => globToRegExp(g).test(p);
    expect(m('src/**/x.ts', 'src/x.ts')).toBe(true);
    expect(m('src/**/x.ts', 'src/a/b/x.ts')).toBe(true);
    expect(m('src/*.ts', 'src/a/b.ts')).toBe(false);
    expect(m('src/*.ts', 'src/b.ts')).toBe(true);
    expect(m('packages/twenty-front/**', 'packages/twenty-front/src/a.ts')).toBe(true);
    expect(m('packages/twenty-front/**', 'packages/twenty-front-x/a.ts')).toBe(false);
    expect(m('**/*.test.ts', 'a.test.ts')).toBe(true);
    expect(m('**/*.test.ts', 'a/b/c.test.ts')).toBe(true);
    expect(m('src/(legacy)/*.ts', 'src/(legacy)/a.ts')).toBe(true);
    expect(m('src/(legacy)/*.ts', 'src/legacy/a.ts')).toBe(false);
    expect(m('src/a+b.ts', 'src/a+b.ts')).toBe(true);
    expect(m('src/?.ts', 'src/a.ts')).toBe(true);
    expect(m('src/?.ts', 'src/ab.ts')).toBe(false);
    expect(m('./src/api', 'src/api/client.ts')).toBe(true);
    expect(m('src/api', 'src/apix/client.ts')).toBe(false);
    expect(m('**', 'anything/at/all.ts')).toBe(true);
  });
});

describe('orphan-file', () => {
  function withFiles(paths: Array<{ path: string; parent: string; tags?: string[] }>, extraRelations: Relation[] = []): ModelIndex {
    const m = sampleModel();
    for (const f of paths) {
      const e: Entity = { id: fileId(f.path), kind: 'file', name: f.path.slice(f.path.lastIndexOf('/') + 1), parent: f.parent, file: f.path, loc: 3 };
      if (f.tags) e.tags = f.tags;
      m.entities.push(e);
    }
    m.relations.push(...extraRelations);
    return new ModelIndex(m);
  }

  it('flags only unreferenced files outside every exclusion', () => {
    const local = withFiles([
      { path: 'src/api/legacy.ts', parent: 'chunk:src/api' },
      { path: 'src/api/used-by-ref.ts', parent: 'chunk:src/api' },
      { path: 'src/api/types.d.ts', parent: 'chunk:src/api', tags: ['declaration'] },
      { path: 'src/api/vite.config.ts', parent: 'chunk:src/api' },
      { path: 'src/api/.eslintrc.cjs', parent: 'chunk:src/api' },
      { path: 'src/api/jest.setup.ts', parent: 'chunk:src/api' },
      { path: 'src/api/setupTests.ts', parent: 'chunk:src/api' },
      { path: 'src/ui/components/Card.stories.tsx', parent: 'chunk:src/ui/components' },
      { path: 'src/api/__mocks__/client.ts', parent: 'chunk:src/api' },
      { path: 'src/api/scripts/seed.ts', parent: 'chunk:src/api' },
      { path: 'src/api/fixtures/data.ts', parent: 'chunk:src/api' },
      { path: 'tool.ts', parent: 'project:.' },
      { path: 'packages/shared/extra.ts', parent: 'package:packages/shared' },
      { path: 'packages/shared/src/index.ts', parent: 'package:packages/shared' },
      { path: 'packages/shared/src/lib/thing.ts', parent: 'package:packages/shared' },
      { path: 'src/generated/api.ts', parent: 'chunk:src', tags: ['generated'] },
    ], [
      { id: `references|${sym(P.USERS, 'User')}|${fileId('src/api/used-by-ref.ts')}`, kind: 'references', from: sym(P.USERS, 'User'), to: fileId('src/api/used-by-ref.ts'), evidence: [{ file: P.USERS, line: 12, col: 1, text: 'x' }] },
    ]);
    const orphans = local.derivedIssues().filter((i) => i.kind === 'orphan-file');
    expect(orphans.map((i) => i.file)).toEqual(['packages/shared/src/lib/thing.ts', 'src/api/legacy.ts']);
    expect(orphans[1]).toMatchObject({
      id: 'orphan-file|src/api/legacy.ts|file:src/api/legacy.ts|src/api/legacy.ts|0',
      severity: 'info',
      line: 1,
      col: 1,
      scope: 'file:src/api/legacy.ts',
      source: 'structure',
    });
    expect(orphanExemption(local, local.require('file:src/api/vite.config.ts'))).toMatch(/config/);
    expect(orphanExemption(local, local.require('file:tool.ts'))).toBe('package root file');
    expect(orphanExemption(local, local.require('file:packages/shared/src/index.ts'))).toBe('package src entry');
    expect(orphanExemption(local, local.require('file:src/api/legacy.ts'))).toBeUndefined();
  });

  it('never flags the sample app (every file is imported, an entry or a test)', () => {
    expect(ix.derivedIssues().filter((i) => i.kind === 'orphan-file')).toEqual([]);
  });
});

describe('assignIssueIds', () => {
  it('numbers occurrences per prefix in source order', () => {
    const base = { kind: 'unresolved-name' as const, severity: 'error' as const, message: 'm', file: 'a.ts', col: 1, text: '', scope: 'file:a.ts', target: 'x', source: 'typecheck' as const };
    const out = assignIssueIds([
      { ...base, line: 9 },
      { ...base, line: 3 },
      { ...base, line: 5, target: 'y' },
    ]);
    expect(out.map((i) => [i.line, i.id])).toEqual([
      [3, 'unresolved-name|a.ts|file:a.ts|x|0'],
      [5, 'unresolved-name|a.ts|file:a.ts|y|0'],
      [9, 'unresolved-name|a.ts|file:a.ts|x|1'],
    ]);
    expect(Object.keys(out[0])).toEqual(['id', 'kind', 'severity', 'message', 'file', 'line', 'col', 'text', 'scope', 'target', 'source']);
  });

  it('labels huge cycles by membership with a stable hash', () => {
    const m = sampleModel();
    const names = Array.from({ length: 12 }, (_, i) => `src/ring/f${String(i).padStart(2, '0')}.ts`);
    for (const n of names) m.entities.push({ id: fileId(n), kind: 'file', name: n.slice(9), parent: 'chunk:src', file: n, loc: 1 });
    names.forEach((n, i) => {
      const to = names[(i + 1) % names.length];
      m.relations.push({ id: `imports|${fileId(n)}|${fileId(to)}`, kind: 'imports', from: fileId(n), to: fileId(to), evidence: [{ file: n, line: 1, col: 1, text: 'import' }] });
    });
    const cyc = new ModelIndex(m).derivedIssues().find((i) => i.kind === 'import-cycle' && i.file.startsWith('src/ring/'))!;
    expect(cyc.target).toMatch(/^src\/ring\/f00\.ts <-> .* <-> \.\.\. \(\+4 more, [0-9a-f]{8}\)$/);
    expect(cyc.message).toMatch(/^Import cycle \(12 files\): src\/ring\/f00\.ts -> .* -> \.\.\. \(12 files\)$/);
  });
});

describe('externals', () => {
  it('undeclared-dependency relates to the external entity', () => {
    const u = ix.allIssues().find((i) => i.kind === 'undeclared-dependency')!;
    expect(u.related).toBe(ext('vitest'));
    expect(issues(ix, { kind: ['undeclared-dependency'] }).issues[0].relatedSummary).toEqual({ id: ext('vitest'), kind: 'external', name: 'vitest' });
  });
});
