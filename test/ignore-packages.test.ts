/**
 * "ignorePackages" in lay.config.json: issues that are about a package (an npm package, or one of the
 * project's own workspace packages) are left out of the scan when the package is listed, so they are
 * never marked as broken.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { analyze } from '../src/analyze/index.js';
import { compilePackageIgnore, packageOfIssue } from '../src/analyze/ignore-packages.js';
import type { Entity, EntityId, Issue, Model } from '../src/model/types.js';
import { loadConfigDetailed } from '../src/system/runtime/config.js';
import { scanLimits, scanMismatch, scanScopeOf, withScanScope } from '../src/system/scan-scope.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BROKEN = path.join(HERE, 'fixtures', 'broken-app');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-ignore-packages-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('compilePackageIgnore', () => {
  it('matches exact names, scope patterns and *', () => {
    const only = compilePackageIgnore(['react', '@acme/*'])!;
    expect(only('react')).toBe(true);
    expect(only('react-dom')).toBe(false);
    expect(only('@acme/ui')).toBe(true);
    expect(only('@acme/ui/deep')).toBe(true);
    expect(only('@other/ui')).toBe(false);
    expect(compilePackageIgnore(['*'])!('anything-at-all')).toBe(true);
    expect(compilePackageIgnore(['lodash.*'])!('lodash.merge')).toBe(true);
    expect(compilePackageIgnore(['lodash.*'])!('lodashXmerge')).toBe(false); // the dot is a dot
  });

  it('is nothing when there is nothing to leave out', () => {
    expect(compilePackageIgnore(undefined)).toBeUndefined();
    expect(compilePackageIgnore([])).toBeUndefined();
    expect(compilePackageIgnore(['  ', ''])).toBeUndefined();
  });
});

describe('packageOfIssue', () => {
  const entity = (id: string, kind: Entity['kind'], name: string, parent?: string): Entity => ({ id, kind, name, ...(parent ? { parent } : {}) }) as Entity;
  const byId = new Map<EntityId, Entity>(
    [
      entity('project:.', 'project', 'app'),
      entity('ext:react', 'external', 'react'),
      entity('package:packages/ui', 'package', '@acme/ui', 'project:.'),
      entity('chunk:packages/ui/src', 'chunk', 'src', 'package:packages/ui'),
      entity('file:packages/ui/src/a.ts', 'file', 'a.ts', 'chunk:packages/ui/src'),
      entity('chunk:src', 'chunk', 'src', 'project:.'),
      entity('file:src/own.ts', 'file', 'own.ts', 'chunk:src'),
    ].map((e) => [e.id, e]),
  );
  const issue = (over: Partial<Issue>): Issue =>
    ({ id: 'x', kind: 'unresolved-import', severity: 'error', message: '', file: 'src/own.ts', line: 1, col: 1, text: '', scope: 'file:src/own.ts', target: '', ...over }) as Issue;

  it('names the package of an undeclared dependency', () => {
    expect(packageOfIssue(issue({ kind: 'undeclared-dependency', target: 'react', related: 'ext:react' }), byId)).toBe('react');
  });

  it('names the workspace package that has no such entry', () => {
    expect(packageOfIssue(issue({ target: '@acme/ui/missing', related: 'package:packages/ui' }), byId)).toBe('@acme/ui');
  });

  it('leaves a broken relative or alias import alone: that is the project\'s own link', () => {
    expect(packageOfIssue(issue({ target: './helpers' }), byId)).toBeUndefined();
    expect(packageOfIssue(issue({ target: '~/nope/thing' }), byId)).toBeUndefined();
  });

  it('names the package a missing export should have come from', () => {
    expect(packageOfIssue(issue({ kind: 'missing-export', target: 'useThing', related: 'ext:react' }), byId)).toBe('react');
    expect(packageOfIssue(issue({ kind: 'missing-export', target: 'Button', related: 'file:packages/ui/src/a.ts' }), byId)).toBe('@acme/ui');
  });

  it('leaves a missing export of the project\'s own file alone', () => {
    expect(packageOfIssue(issue({ kind: 'missing-export', target: 'x', related: 'file:src/own.ts' }), byId)).toBeUndefined();
  });

  it('does not guess for the kinds that name no package', () => {
    expect(packageOfIssue(issue({ kind: 'missing-member', target: 'a.b', related: 'ext:react' }), byId)).toBeUndefined();
    expect(packageOfIssue(issue({ kind: 'unresolved-name', target: 'foo' }), byId)).toBeUndefined();
  });
});

describe('ignorePackages on a real scan', () => {
  const key = (m: Model) => m.issues.map((i) => `${i.kind}:${i.target}`);

  it('keeps the chosen packages out of the issues, keeps everything else, and says how many it left out', async () => {
    const all = await analyze({ root: BROKEN });
    expect(key(all)).toContain('undeclared-dependency:chalkish');
    expect(key(all)).toContain('unresolved-import:@broken/lib/missing');
    expect(all.diagnostics.some((d) => /ignorePackages/.test(d.message))).toBe(false);

    const some = await analyze({ root: BROKEN, ignorePackages: ['chalkish'] });
    expect(key(some)).not.toContain('undeclared-dependency:chalkish');
    expect(key(some)).toContain('unresolved-import:@broken/lib/missing');

    const scope = await analyze({ root: BROKEN, ignorePackages: ['@broken/*'] });
    expect(key(scope)).not.toContain('unresolved-import:@broken/lib/missing');
    expect(key(scope)).toContain('undeclared-dependency:chalkish');

    const every = await analyze({ root: BROKEN, ignorePackages: ['*'] });
    expect(key(every)).not.toContain('undeclared-dependency:chalkish');
    expect(key(every)).not.toContain('unresolved-import:@broken/lib/missing');
    expect(key(every)).toContain('unresolved-import:./helpers'); // the project's own broken links stay
    expect(key(every)).toContain('missing-export:multiply');
    const hidden = all.issues.length - every.issues.length;
    expect(hidden).toBeGreaterThanOrEqual(2);
    const note = every.diagnostics.find((d) => /ignorePackages/.test(d.message));
    expect(note?.level).toBe('info');
    expect(note?.message).toMatch(new RegExp(`^${hidden} issues? about packages`));
  });

  it('changes nothing when the list names no package that has an issue', async () => {
    const all = await analyze({ root: BROKEN });
    const none = await analyze({ root: BROKEN, ignorePackages: ['no-such-package'] });
    expect(key(none)).toEqual(key(all));
    expect(none.diagnostics).toEqual(all.diagnostics);
  });
});

describe('the "ignorePackages" setting', () => {
  it('is read from lay.config.json', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'config-'));
    fs.writeFileSync(path.join(dir, 'lay.config.json'), '{ "ignorePackages": ["react", "@acme/*"] }');
    expect(loadConfigDetailed(dir).config.ignorePackages).toEqual(['react', '@acme/*']);
  });

  it('is dropped with a warning when it is not a list of names', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'config-'));
    fs.writeFileSync(path.join(dir, 'lay.config.json'), '{ "ignorePackages": "react" }');
    const loaded = loadConfigDetailed(dir);
    expect(loaded.config.ignorePackages).toBeUndefined();
    expect(loaded.warnings.join('\n')).toContain('ignorePackages');
  });
});

describe('a saved scan and the "ignorePackages" setting', () => {
  const model = (scope?: ReturnType<typeof scanScopeOf>): Model => {
    const m = { root: tmp, rootName: 'x', generatedAt: new Date().toISOString(), entities: [], relations: [], issues: [], diagnostics: [] } as unknown as Model;
    return scope ? withScanScope(m, scope) : m;
  };

  it('adds nothing to the record when no package is left out, so earlier scans stay current', () => {
    const none = scanScopeOf({});
    expect('ignorePackages' in none).toBe(false);
    expect(scanMismatch(model(none), tmp, none)).toBeUndefined();
    expect(scanMismatch(model(), tmp, none)).toBeUndefined(); // saved by an earlier lay
  });

  it('records the list sorted and without repeats', () => {
    expect(scanScopeOf({ ignorePackages: ['b', 'a', 'a'] }).ignorePackages).toEqual(['a', 'b']);
  });

  it('asks for a new scan when the list changes, in either direction', () => {
    const none = scanScopeOf({});
    const some = scanScopeOf({ ignorePackages: ['react'] });
    expect(scanMismatch(model(none), tmp, some)).toBe('the saved scan was made with a different ignorePackages');
    expect(scanMismatch(model(some), tmp, none)).toBe('the saved scan was made with a different ignorePackages');
    expect(scanMismatch(model(some), tmp, some)).toBeUndefined();
    expect(scanMismatch(model(), tmp, some)).toBe('the saved scan does not say which ignorePackages it was made with');
  });

  it('says in the limits line which packages are left out', () => {
    expect(scanLimits(model(scanScopeOf({ ignorePackages: ['react', '@acme/*'] })))).toBe('ignore packages @acme/*, react');
  });
});
