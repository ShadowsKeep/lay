import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyze, IncrementalAnalyzer } from '../src/analyze/index.js';
import { createScope } from '../src/analyze/scope.js';
import { isIgnoredDirRel, isIgnoredRel, normalizeExcludes } from '../src/analyze/util.js';
import { loadConfig, runSystem } from '../src/system/index.js';
import { lightModel } from '../src/system/testing.js';
import type { Model } from '../src/model/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, 'fixtures/system-generic/scope');
/** Lives outside the scanned root on purpose. */
const configFile = path.join(here, 'fixtures/system-generic/scope-config/lay.config.json');
const config = loadConfig(root, configFile);
const scoped = { root, include: config.include, exclude: config.exclude };

const files = (m: Model) => m.entities.filter((e) => e.kind === 'file').map((e) => e.file!).sort();
const IN_SCOPE = ['repo-a/src/a.ts', 'repo-a/src/util.ts', 'repo-b/src/b.ts'];

describe('scope patterns', () => {
  it('folds folders and globs into one matcher', () => {
    const s = createScope(['./repo-a/', 'apps/*', '../outside'])!;
    expect([s.file('repo-a/src/a.ts'), s.file('apps/web/x.ts'), s.file('secret/c.ts'), s.file('repo-ab/x.ts')]).toEqual([true, true, false, false]);
    expect([s.dir('apps'), s.dir('repo-a/src'), s.dir('secret')]).toEqual([true, true, false]);
    expect(createScope([])).toBeUndefined();
    expect(createScope(['.'])).toBeUndefined();
  });

  it('excludes by name, path and glob', () => {
    const ex = normalizeExcludes(['*.gen.ts', 'src/legacy/', '**/fixtures', 'packages/*/snapshots', '**/a/*.ts']);
    const hit = (p: string) => isIgnoredRel(p, ex);
    expect(['x/y.gen.ts', 'src/legacy/a.ts', 'p/fixtures/a.ts', 'packages/q/snapshots/s.ts', 'z/a/b.ts'].map(hit)).toEqual([true, true, true, true, true]);
    expect(['src/gen.ts', 'src/legacy2/a.ts', 'packages/q/src/s.ts', 'z/a/b/c.ts'].map(hit)).toEqual([false, false, false, false]);
    expect(isIgnoredDirRel('packages/q/snapshots', ex)).toBe(true);
    expect(isIgnoredDirRel('packages/q', ex)).toBe(false);
  });
});

describe('a config file outside the root', () => {
  it('resolves "packs" next to itself', () => {
    expect(config.include).toEqual(['repo-a', 'repo-b']);
    expect(config.packInclude).toEqual(['deploy']);
    expect(config.packs).toEqual([path.join(path.dirname(configFile), 'packs/probe.mjs').replace(/\\/g, '/')]);
    expect(loadConfig(root)).toEqual({});
  });
});

describe('analyzer scope (multi-repo)', () => {
  it('analyzes each included folder as its own project and nothing else', async () => {
    const model = await analyze(scoped);
    expect(files(model)).toEqual(IN_SCOPE);
    const ids = model.entities.map((e) => e.id);
    expect(ids.filter((id) => /secret|deploy|legacy|types\.gen/.test(id))).toEqual([]);
    // repo-a keeps its own tsconfig path alias
    expect(model.relations.some((r) => r.from === 'sym:repo-a/src/a.ts#a' && r.to === 'sym:repo-a/src/util.ts#util')).toBe(true);
    const diagnostics = model.diagnostics.map((d) => d.message).join('\n');
    expect(diagnostics).toContain('1 file in repo-b has no tsconfig.json: read with the usual settings');
    expect(JSON.stringify(model)).not.toContain('SECRET-MARKER');
  });

  it('picks up new files inside the scope on update, never outside it', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-scope-'));
    try {
      fs.cpSync(root, tmp, { recursive: true });
      const analyzer = new IncrementalAnalyzer({ ...scoped, root: tmp });
      await analyzer.init();
      const added = ['repo-a/src/new.ts', 'repo-b/src/new.ts', 'secret/new.ts'];
      for (const rel of added) fs.writeFileSync(path.join(tmp, rel), 'export const added = 1;\n');
      const { model } = await analyzer.update(added.map((rel) => path.join(tmp, rel)));
      expect(files(model)).toEqual([...IN_SCOPE, 'repo-a/src/new.ts', 'repo-b/src/new.ts'].sort());
      analyzer.dispose();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ignores changes outside the scope', () => {
    const analyzer = new IncrementalAnalyzer(scoped);
    expect(analyzer.isRelevant(path.join(root, 'repo-a/src/a.ts'))).toBe(true);
    expect(analyzer.isRelevant(path.join(root, 'secret/c.ts'))).toBe(false);
    expect(analyzer.isRelevant(path.join(root, 'repo-a/src/types.gen.ts'))).toBe(false);
    analyzer.dispose();
    // control: without include the same file is part of the scan
    const whole = new IncrementalAnalyzer({ root });
    expect(whole.isRelevant(path.join(root, 'secret/c.ts'))).toBe(true);
    whole.dispose();
  });
});

describe('system scope', () => {
  it('lightModel follows the same include and exclude', async () => {
    expect(files(await lightModel(root, { config }))).toEqual(IN_SCOPE);
  });

  it('packs read include plus packInclude and nothing else', async () => {
    const model = await lightModel(root, { config });
    const s = await runSystem({ root, model, configPath: configFile, localCode: true });
    const byName = new Map(s.packs.map((p) => [p.name, p]));
    expect(byName.get('probe')).toMatchObject({ source: 'local', applied: true, origin: '../scope-config/packs/probe.mjs' });
    const seen = s.nodes.find((n) => n.id === 'probe:config:seen')!.attrs!;
    expect(seen.sources).toEqual(IN_SCOPE);
    expect(seen.files).toEqual([
      'deploy/docker-compose.yml',
      'repo-a/package.json',
      'repo-a/src/a.ts',
      'repo-a/src/util.ts',
      'repo-a/tsconfig.json',
      'repo-b/package.json',
      'repo-b/src/b.ts',
    ]);
    expect(seen.packages).toEqual(['repo-a', 'repo-b']);
    expect(seen.secretText).toBe('(not readable)');
    expect(seen.deployText).toBe('yes');
    // the builtin compose pack sees the packInclude folder, not the excluded one
    expect(s.nodes.filter((n) => n.pack === 'compose').map((n) => n.name).sort()).toEqual(['deploy', 'deployed']);
    expect(JSON.stringify(s)).not.toMatch(/SECRET-MARKER|secret-db|secret\//);
  });
});
