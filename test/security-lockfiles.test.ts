/** One line for each rule of each lockfile: text in, packages out. All packages here are made up or public. */
import { describe, expect, it } from 'vitest';
import { readBunLock } from '../src/security/installed/bun.js';
import { readComposerLock } from '../src/security/installed/composer.js';
import { LockError, type LockReader } from '../src/security/installed/graph.js';
import { readNpmLock } from '../src/security/installed/npm-lock.js';
import { readPnpmLock } from '../src/security/installed/pnpm.js';
import { readYarnLock } from '../src/security/installed/yarn.js';

type Manifests = Record<string, Record<string, unknown>>;

const run = (reader: LockReader, text: string, manifests: Manifests = {}) => reader({ file: 'the.lock', text, manifests: new Map(Object.entries(manifests)) });

/** "name@version:line dev direct <parents !reason(detail) ?": only what differs from an ordinary package. */
const rows = (reader: LockReader, text: string, manifests?: Manifests): string[] =>
  run(reader, text, manifests).packages.map((p) =>
    [
      `${p.name}@${p.version}:${p.line}`,
      p.dev && 'dev',
      p.direct && 'direct',
      p.parents.length > 0 && `<${p.parents.join(',')}`,
      p.notSent && `!${p.notSent.reason}${p.notSent.detail === undefined ? '' : `(${p.notSent.detail})`}`,
      p.originUnknown && '?',
    ]
      .filter(Boolean)
      .join(' '),
  );

const failure = (reader: LockReader, text: string): unknown => {
  try {
    run(reader, text);
  } catch (err) {
    return err;
  }
  return undefined;
};

const npmjs = (name: string, version: string): string => `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`;

describe('package-lock.json', () => {
  const lock = (packages: Record<string, unknown>, version = 3): string => JSON.stringify({ name: 'app', lockfileVersion: version, requires: true, packages }, null, 1);
  const entry = (name: string, version: string, rest: object = {}) => ({ version, resolved: npmjs(name, version), integrity: 'sha512-x', ...rest });

  it.each([2, 3])('version %i: name, version, line, who asks, and development', (version) => {
    const text = lock(
      {
        '': { name: 'app', dependencies: { a: '^1.0.0' }, devDependencies: { t: '^1.0.0' } },
        'node_modules/@s/c': entry('@s/c', '3.0.0'),
        'node_modules/a': entry('a', '1.0.0', { dependencies: { b: '^2.0.0', '@s/c': '*' } }),
        'node_modules/b': entry('b', '2.0.0', { devOptional: true, optionalDependencies: { '@s/c': '*', missing: '*' } }),
        'node_modules/t': entry('t', '1.0.0', { dev: true, dependencies: { b: '^1.0.0' } }),
        'node_modules/t/node_modules/b': entry('b', '1.5.0', { dev: true }),
      },
      version,
    );
    const line = (key: string): number => text.split('\n').findIndex((l) => l.includes(`"${key}": {`)) + 1;
    expect(rows(readNpmLock, text)).toEqual([
      `@s/c@3.0.0:${line('node_modules/@s/c')} <a,b`,
      `a@1.0.0:${line('node_modules/a')} direct`,
      `b@1.5.0:${line('node_modules/t/node_modules/b')} dev <t`,
      `b@2.0.0:${line('node_modules/b')} <a`,
      `t@1.0.0:${line('node_modules/t')} dev direct`,
    ]);
  });

  it('leaves out the own code: a workspace has a link and an entry of its own, and only the names below node_modules are installed', () => {
    const text = lock({
      '': { name: 'app', workspaces: ['packages/*'] },
      'node_modules/own-a': { resolved: 'packages/a', link: true },
      'node_modules/x': entry('x', '1.0.0'),
      'packages/a': { name: 'own-a', version: '9.9.9', dependencies: { x: '^1.0.0', y: '1' }, devDependencies: { 'own-b': '*' } },
      'packages/a/node_modules/y': entry('y', '1.0.0'),
      'packages/b': { version: '0.0.1' },
      '../shared': { name: 'own-shared', version: '1.0.0' },
      'node_modules/own-shared': { resolved: '../shared', link: true },
    });
    const got = run(readNpmLock, text);
    expect(got.packages.map((p) => [p.name, p.direct])).toEqual([['x', true], ['y', true]]);
    expect([...got.covers!].sort()).toEqual(['', '../shared', 'packages/a', 'packages/b']);
    expect(JSON.stringify(got.packages)).not.toMatch(/own-/);
  });

  it('gives an alias its real name', () => {
    expect(rows(readNpmLock, lock({ '': { dependencies: { nick: 'npm:string-width@^4' } }, 'node_modules/nick': entry('string-width', '4.2.3', { name: 'string-width' }) }))).toEqual(['string-width@4.2.3:11 direct']);
  });

  it('says where a package comes from when that is not the public registry, without repeating the address', () => {
    const from = (resolved: string | undefined, version = '1.0.0'): string => rows(readNpmLock, lock({ 'node_modules/x': { version, resolved } }))[0].replace('x@1.0.0:6', '').trim();
    expect(from(npmjs('x', '1.0.0'))).toBe('');
    expect(from('https://registry.yarnpkg.com/x/-/x-1.0.0.tgz')).toBe('');
    expect(from('https://user:secret@npm.example.com:8443/repo/x/-/x-1.0.0.tgz?token=secret')).toBe('!other-registry(npm.example.com:8443)');
    expect(from('https://npm.pkg.github.com/download/@acme/x/1.0.0/abc')).toBe('!other-registry(npm.pkg.github.com)');
    expect(from('https://example.com/x.tgz?token=secret')).toBe('!not-from-registry(a web address)');
    expect(from('git+ssh://git@github.com/acme/x.git#abc')).toBe('!not-from-registry(git)');
    expect(from('file:../x-1.0.0.tgz')).toBe('!not-from-registry(a file)');
    expect(from('https://registry.npmjs.org.example.com/x/-/x-1.0.0.tgz')).toBe('!other-registry(registry.npmjs.org.example.com)');
    expect(from(undefined)).toBe('?');
    expect(from('http://[broken')).toBe('!other-registry');
  });

  it('version 1: nested packages, aliases, git with its address left out', () => {
    const text = JSON.stringify(
      {
        name: 'app',
        lockfileVersion: 1,
        dependencies: {
          a: { version: '1.0.0', resolved: npmjs('a', '1.0.0'), requires: { b: '^1.0.0' }, dependencies: { b: { version: '1.5.0', resolved: npmjs('b', '1.5.0') } } },
          b: { version: '2.0.0', resolved: npmjs('b', '2.0.0'), dev: true },
          nick: { version: 'npm:string-width@4.2.3', resolved: npmjs('string-width', '4.2.3') },
          g: { version: 'git+https://user:secret@github.com/acme/g.git#abc', from: 'git+https://user:secret@github.com/acme/g.git' },
          t: { version: 'file:t-1.0.0.tgz' },
          own: { version: 'file:packages/own' },
          old: { version: '1.0.0', bundled: true },
        },
      },
      null,
      1,
    );
    expect(rows(readNpmLock, text, { '': { dependencies: { a: '*' }, devDependencies: { b: '*' } } })).toEqual([
      'a@1.0.0:5 direct',
      'b@1.5.0:12 <a',
      'b@2.0.0:18 dev direct',
      'g@:27 !not-from-registry(git)',
      'old@1.0.0:37 ?',
      'string-width@4.2.3:23',
      't@:31 !not-from-registry(a file)',
    ]);
    expect(run(readNpmLock, text).covers).toEqual(new Set(['']));
  });

  it('keeps packages named after things every object has', () => {
    const text = '{"lockfileVersion":3,"packages":{"node_modules/__proto__":{"version":"1.0.0"},"node_modules/constructor":{"version":"1.0.0","dependencies":{"toString":"*"}},"node_modules/toString":{"version":"1.0.0"}}}';
    expect(rows(readNpmLock, text)).toEqual(['__proto__@1.0.0:1 ?', 'constructor@1.0.0:1 ?', 'toString@1.0.0:1 <constructor ?']);
  });
});

describe('pnpm-lock.yaml', () => {
  const v9 = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

importers:

  .:
    dependencies:
      a:
        specifier: ^1.0.0
        version: 1.0.0(r@18.0.0)
      nick:
        specifier: npm:string-width@^4.2.0
        version: string-width@4.2.3
      own:
        specifier: workspace:*
        version: link:packages/own
    devDependencies:
      t:
        specifier: ^1.0.0
        version: 1.0.0

  packages/own:
    dependencies:
      '@s/c':
        specifier: ^3.0.0
        version: 3.0.0

packages:

  '@s/c@3.0.0':
    resolution: {integrity: sha512-x, tarball: https://npm.example.com/@s/c/-/c-3.0.0.tgz}

  a@1.0.0:
    resolution: {integrity: sha512-x}
    peerDependencies:
      r: '*'

  b@2.0.0:
    resolution: {integrity: sha512-x}

  d@1.0.0:
    resolution: {integrity: sha512-x}

  g@https://codeload.github.com/acme/g/tar.gz/abc:
    resolution: {tarball: https://codeload.github.com/acme/g/tar.gz/abc}
    version: 1.0.0

  p@work:1.0.0:
    resolution: {integrity: sha512-x}

  r@18.0.0:
    resolution: {integrity: sha512-x}

  string-width@4.2.3:
    resolution: {integrity: sha512-x}

  t@1.0.0:
    resolution: {integrity: sha512-x}

snapshots:

  '@s/c@3.0.0': {}

  a@1.0.0(r@18.0.0):
    dependencies:
      b: 2.0.0
      g: https://codeload.github.com/acme/g/tar.gz/abc
      r: 18.0.0

  b@2.0.0: {}

  d@1.0.0: {}

  g@https://codeload.github.com/acme/g/tar.gz/abc: {}

  p@work:1.0.0: {}

  r@18.0.0: {}

  string-width@4.2.3: {}

  t@1.0.0:
    dependencies:
      b: 2.0.0
      d: 1.0.0
      p: work:1.0.0
`;
  const line = (text: string, start: string): number => text.split('\n').findIndex((l) => l.startsWith(start)) + 1;

  it('version 9: aliases, peers, development, private registries by address and by name', () => {
    expect(rows(readPnpmLock, v9)).toEqual([
      `@s/c@3.0.0:${line(v9, "  '@s/c@3.0.0':")} direct !other-registry(npm.example.com)`,
      `a@1.0.0:${line(v9, '  a@1.0.0:')} direct ?`,
      `b@2.0.0:${line(v9, '  b@2.0.0:')} <a,t ?`,
      `d@1.0.0:${line(v9, '  d@1.0.0:')} dev <t ?`,
      `g@1.0.0:${line(v9, '  g@https')} <a !not-from-registry(a web address)`,
      `p@1.0.0:${line(v9, '  p@work')} dev <t !other-registry`,
      `r@18.0.0:${line(v9, '  r@18')} <a ?`,
      `string-width@4.2.3:${line(v9, '  string-width@')} direct ?`,
      `t@1.0.0:${line(v9, '  t@1.0.0:')} dev direct ?`,
    ]);
    expect(run(readPnpmLock, v9).covers).toEqual(new Set(['', 'packages/own']));
  });

  it('version 6, with one project and no importers', () => {
    const v6 = `lockfileVersion: '6.0'

dependencies:
  a:
    specifier: ^1.0.0
    version: 1.0.0(r@18.0.0)
  nick:
    specifier: npm:string-width@^4.2.0
    version: /string-width@4.2.3

devDependencies:
  t:
    specifier: ^1.0.0
    version: 1.0.0

packages:

  /@s/c@3.0.0:
    resolution: {integrity: sha512-x}
    dev: true

  /a@1.0.0(r@18.0.0):
    resolution: {integrity: sha512-x}

  /string-width@4.2.3:
    resolution: {integrity: sha512-x}

  /t@1.0.0:
    resolution: {integrity: sha512-x}
    dependencies:
      '@s/c': 3.0.0
      g: github.com/acme/g/abc
      f: file:f.tgz
    dev: true

  file:f.tgz:
    resolution: {integrity: sha512-x, tarball: file:f.tgz}
    name: f
    version: 1.0.0

  file:packages/own:
    resolution: {directory: packages/own, type: directory}
    name: own

  github.com/acme/g/abc:
    resolution: {tarball: https://codeload.github.com/acme/g/tar.gz/abc}
    name: g
    version: 1.0.0
`;
    expect(rows(readPnpmLock, v6)).toEqual([
      '@s/c@3.0.0:18 dev <t ?',
      'a@1.0.0:22 direct ?',
      'f@1.0.0:36 dev <t !not-from-registry(a file)',
      'g@1.0.0:45 dev <t !not-from-registry(a web address)',
      'string-width@4.2.3:25 direct ?',
      't@1.0.0:28 dev direct ?',
    ]);
    expect(run(readPnpmLock, v6).covers).toEqual(new Set(['']));
  });

  it('reads both documents of one file', () => {
    const first = "---\nlockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    packageManagerDependencies:\n      pnpm:\n        specifier: 11.0.0\n        version: 11.0.0\n\npackages:\n\n  pnpm@11.0.0:\n    resolution: {integrity: sha512-x}\n\nsnapshots:\n\n  pnpm@11.0.0: {}\n\n---\n";
    const got = rows(readPnpmLock, first + v9);
    expect(got).toContain('pnpm@11.0.0:14 direct ?');
    expect(got).toHaveLength(10);
    expect(got).toContain(`t@1.0.0:${line(first + v9, '  t@1.0.0:')} dev direct ?`);
  });

  it('calls nothing "development only" when it cannot find something the project needs', () => {
    const text = "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      gone: {specifier: '1', version: 1.0.0}\n    devDependencies:\n      t: {specifier: '1', version: 1.0.0}\npackages:\n  t@1.0.0: {resolution: {integrity: x}}\nsnapshots:\n  t@1.0.0: {}\n";
    expect(rows(readPnpmLock, text)).toEqual(['t@1.0.0:9 direct ?']);
    expect(rows(readPnpmLock, text.replace(/ {4}dependencies:\n.*\n/, ''))).toEqual(['t@1.0.0:7 dev direct ?']);
  });

  it('reads versions as text, never as numbers', () => {
    const text = "lockfileVersion: 9.0\nimporters:\n  .: {dependencies: {a: {specifier: 1, version: 1.10.0}}}\npackages:\n  a@1.10.0: {resolution: {integrity: 0x10}}\nsnapshots:\n  a@1.10.0: {}\n";
    expect(rows(readPnpmLock, text)).toEqual(['a@1.10.0:5 direct ?']);
  });
});

describe('yarn.lock of yarn 1', () => {
  const text = `# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.
# yarn lockfile v1


"@s/c@*", "@s/c@^3.0.0":
  version "3.0.0"
  resolved "https://npm.example.com/@s/c/-/c-3.0.0.tgz#abc"
  integrity sha512-x

a@^1.0.0:
  version "1.0.0"
  resolved "https://registry.yarnpkg.com/a/-/a-1.0.0.tgz#abc"
  dependencies:
    "@s/c" "^3.0.0"
    b "2 || 3"

b@^1.0.0:
  version "1.5.0"
  resolved "https://registry.yarnpkg.com/b/-/b-1.5.0.tgz#abc"

"b@2 || 3":
  version "2.0.0"
  resolved "https://registry.yarnpkg.com/b/-/b-2.0.0.tgz#abc"

"g@git+https://user:secret@github.com/acme/g.git":
  version "1.0.0"
  resolved "git+https://user:secret@github.com/acme/g.git#abc"

"nick@npm:string-width@^4.2.0", string-width@^4.1.0:
  version "4.2.3"
  resolved "https://registry.yarnpkg.com/string-width/-/string-width-4.2.3.tgz#abc"

"own@file:packages/own":
  version "0.0.0"

t@^1.0.0:
  version "1.0.0"
  resolved "https://registry.yarnpkg.com/t/-/t-1.0.0.tgz#abc"
  optionalDependencies:
    b "^1.0.0"
`;
  const root = { name: 'app', dependencies: { a: '^1.0.0', nick: 'npm:string-width@^4.2.0', 'own-b': '*' }, devDependencies: { t: '^1.0.0', g: 'git+https://user:secret@github.com/acme/g.git' } };

  it('is read by its own rules, development from the package.json files', () => {
    expect(rows(readYarnLock, text, { '': root, 'packages/b': { name: 'own-b', dependencies: { '@s/c': '*' } } })).toEqual([
      '@s/c@3.0.0:5 direct <a !other-registry(npm.example.com)',
      'a@1.0.0:10 direct',
      'b@1.5.0:17 dev <t',
      'b@2.0.0:21 <a',
      'g@1.0.0:25 dev direct !not-from-registry(git)',
      'string-width@4.2.3:29 direct',
      't@1.0.0:36 dev direct',
    ]);
  });

  it('holds a package.json only when it has all its packages', () => {
    const got = run(readYarnLock, text, { '': root, 'packages/b': { name: 'own-b', dependencies: { '@s/c': '*' } }, 'examples/one': { dependencies: { a: '^1.0.0', elsewhere: '^1.0.0' } }, 'examples/two': { dependencies: { t: '^2.0.0' } } });
    expect(got.covers).toEqual(new Set(['', 'packages/b']));
    // the example does not make t a package of the project
    expect(got.packages.filter((p) => p.dev).map((p) => `${p.name}@${p.version}`)).toEqual(['b@1.5.0', 'g@1.0.0', 't@1.0.0']);
  });

  it('finds what "resolutions" replaced by its name', () => {
    const changed = { ...root, dependencies: { ...root.dependencies, b: '^9.0.0' }, resolutions: { b: '2 || 3' } };
    expect(rows(readYarnLock, text, { '': changed }).filter((r) => r.startsWith('b@'))).toEqual(['b@1.5.0:17 direct <t', 'b@2.0.0:21 direct <a']);
  });
});

describe('yarn.lock of newer yarn', () => {
  const text = `# This file is generated by running "yarn install" inside your project.
# Manual changes might be lost - proceed with caution!

__metadata:
  version: 8
  cacheKey: 10c0

"@s/c@npm:^3.0.0":
  version: 3.0.0
  resolution: "@s/c@npm:3.0.0::__archiveUrl=https%3A%2F%2Fnpm.example.com%2F%40s%2Fc%2F-%2Fc-3.0.0.tgz"
  checksum: 10c0/x
  languageName: node
  linkType: hard

"a@npm:*, a@npm:^1.0.0":
  version: 1.0.0
  resolution: "a@npm:1.0.0"
  dependencies:
    "@s/c": "npm:^3.0.0"
    ts: "npm:^5.0.0"
  languageName: node
  linkType: hard

"app@workspace:.":
  version: 0.0.0-use.local
  resolution: "app@workspace:."
  dependencies:
    a: "npm:^1.0.0"
    g: "https://github.com/acme/g.git"
    nick: "npm:string-width@^4.2.0"
    own: "workspace:*"
    t: "npm:^1.0.0"
  languageName: unknown
  linkType: soft

"g@https://github.com/acme/g.git":
  version: 1.0.0
  resolution: "g@https://github.com/acme/g.git#commit=abc"
  languageName: node
  linkType: hard

"nick@npm:string-width@^4.2.0":
  version: 4.2.3
  resolution: "string-width@npm:4.2.3"
  languageName: node
  linkType: hard

"own@workspace:*, own@workspace:packages/own":
  version: 0.0.0-use.local
  resolution: "own@workspace:packages/own"
  languageName: unknown
  linkType: soft

"t@npm:^1.0.0":
  version: 1.0.0
  resolution: "t@npm:1.0.0"
  languageName: node
  linkType: hard

"ts@npm:^5.0.0":
  version: 5.0.0
  resolution: "ts@npm:5.0.0"
  languageName: node
  linkType: hard

"ts@patch:ts@npm%3A^5.0.0#optional!builtin<compat/ts>":
  version: 5.0.0
  resolution: "ts@patch:ts@npm%3A5.0.0#optional!builtin<compat/ts>::version=5.0.0&hash=abc"
  languageName: node
  linkType: hard
`;
  const root = { dependencies: { a: '^1.0.0', nick: 'npm:string-width@^4.2.0', own: 'workspace:*' }, devDependencies: { t: '^1.0.0', g: 'https://github.com/acme/g.git' } };

  it('gives the package under a patch, the real name of an alias, and the registry in an address', () => {
    expect(rows(readYarnLock, text, { '': root, 'packages/own': {} })).toEqual([
      '@s/c@3.0.0:8 <a !other-registry(npm.example.com)',
      'a@1.0.0:15 direct ?',
      'g@1.0.0:36 dev direct !not-from-registry(git)',
      'string-width@4.2.3:42 direct ?',
      't@1.0.0:54 dev direct ?',
      'ts@5.0.0:60 <a ?',
    ]);
    expect(run(readYarnLock, text).covers).toEqual(new Set(['', 'packages/own']));
  });

  it('calls nothing "development only" without the package.json that would say so', () => {
    expect(rows(readYarnLock, text).filter((r) => r.includes(' dev'))).toEqual([]);
  });

  it.each([4, 6, 10])('reads version %i, also where the ranges have no "npm:"', (version) => {
    const old = text.replace('version: 8', `version: ${version}`).replaceAll('"npm:^', '"^');
    expect(rows(readYarnLock, old, { '': root }).map((r) => r.split(':')[0])).toEqual(['@s/c@3.0.0', 'a@1.0.0', 'g@1.0.0', 'string-width@4.2.3', 't@1.0.0', 'ts@5.0.0']);
  });
});

describe('bun.lock', () => {
  const text = `{
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "name": "app",
      "dependencies": { "a": "^1.0.0", "nick": "npm:string-width@^4", "own": "workspace:*", },
      "devDependencies": { "t": "^1.0.0", },
    },
    "packages/own": {
      "name": "own",
      "dependencies": { "b": "^1.0.0", },
    },
  },
  "packages": {
    "@s/c": ["@s/c@3.0.0", "https://npm.example.com/@s/c/-/c-3.0.0.tgz", {}, "sha512-x"],
    "a": ["a@1.0.0", "", { "dependencies": { "@s/c": "*", "b": "^2.0.0" }, "peerDependencies": { "gone": "*" } }, "sha512-x"],
    "b": ["b@2.0.0", "", {}, "sha512-x"],
    "g": ["g@github:acme/g#abc", {}, "acme-g-abc"],
    "nick": ["string-width@4.2.3", "", {}, "sha512-x"],
    "own": ["own@workspace:packages/own"],
    "t": ["t@1.0.0", "", { "dependencies": { "g": "*", "tar": "*", "b": "^3.0.0" } }, "sha512-x"],
    "tar": ["tar@https://example.com/tar.tgz?token=secret", {}],
    "own/b": ["b@1.5.0", "", {}, "sha512-x"],
    "t/b": ["b@3.0.0", "", {}, "sha512-x"],
  }
}`;

  it('knows the default registry, nested packages and workspaces', () => {
    expect(rows(readBunLock, text)).toEqual([
      '@s/c@3.0.0:15 <a !other-registry(npm.example.com)',
      'a@1.0.0:16 direct',
      'b@1.5.0:23 direct',
      'b@2.0.0:17 <a',
      'b@3.0.0:24 dev <t',
      'g@:18 dev <t !not-from-registry(git)',
      'string-width@4.2.3:19 direct',
      't@1.0.0:21 dev direct',
      'tar@:22 dev <t !not-from-registry(a web address)',
    ]);
    expect(run(readBunLock, text).covers).toEqual(new Set(['', 'packages/own']));
  });
});

describe('a line of bun.lock lay does not understand', () => {
  it('is a package in an unknown version, not own code', () => {
    const lock = (ref: string): string => JSON.stringify({ lockfileVersion: 1, workspaces: { '': {} }, packages: { a: [`a@${ref}`, '', {}, 'x'] } });
    for (const ref of ['latest', '1.0', 'new:thing']) expect(rows(readBunLock, lock(ref))).toEqual([`a@${ref}:1`]);
    for (const ref of ['workspace:packages/a', 'root:', 'link:a', 'file:../a', '../a', './a']) expect(rows(readBunLock, lock(ref))).toEqual([]);
  });
});

describe('composer.lock', () => {
  const pkg = (name: string, version: string, rest: object = {}) => ({ name, version, dist: { type: 'zip', url: 'https://api.github.com/x' }, require: { php: '>=8', 'ext-json': '*' }, 'notification-url': 'https://packagist.org/downloads/', ...rest });
  const lock = (packages: object[], dev: object[] = []): string => JSON.stringify({ _readme: ['x'], 'content-hash': 'x', packages, 'packages-dev': dev, 'plugin-api-version': '2.6.0' }, null, 1);

  it('gives names in lower case, versions without "v", and development', () => {
    const text = lock([pkg('Vendor/A', 'v1.0.0', { require: { php: '>=8', 'vendor/B': '^2.0' } }), pkg('vendor/b', '2.0.0'), pkg('drupal/webform', '6.1.0', { 'notification-url': 'https://packages.drupal.org/8/downloads' })], [pkg('vendor/t', '3.0.0', { require: { 'vendor/b': '*' } })]);
    const line = (name: string): number => text.split('\n').findIndex((l) => l.includes(`"name": "${name}"`)) + 1;
    expect(rows(readComposerLock, text, { '': { require: { 'vendor/a': '^1.0' }, 'require-dev': { 'Vendor/T': '^3.0' } } })).toEqual([
      `drupal/webform@6.1.0:${line('drupal/webform')}`,
      `vendor/a@1.0.0:${line('Vendor/A')} direct`,
      `vendor/b@2.0.0:${line('vendor/b')} <vendor/a,vendor/t`,
      `vendor/t@3.0.0:${line('vendor/t')} dev direct`,
    ]);
    expect(run(readComposerLock, text).covers).toEqual(new Set(['']));
  });

  it('says what is not from Packagist or Drupal, and which packages are a branch', () => {
    const text = lock([
      pkg('acme/branch', 'dev-main'),
      pkg('acme/line', '2.x-dev'),
      pkg('acme/path', '1.0.0', { dist: { type: 'path', url: '../path' }, 'notification-url': undefined }),
      pkg('acme/private', '1.0.0', { 'notification-url': 'https://repo.packagist.com/acme/downloads/' }),
      pkg('acme/tricky', '1.0.0', { 'notification-url': 'https://packagist.org.example.com/downloads/' }),
      pkg('acme/vcs', '1.0.0', { 'notification-url': undefined }),
    ]);
    expect(rows(readComposerLock, text).map((r) => r.replace(/:\d+/, ''))).toEqual([
      'acme/branch@dev-main !version',
      'acme/line@2.x-dev !version',
      'acme/path@1.0.0 !not-from-registry(a folder)',
      'acme/private@1.0.0 !other-source',
      'acme/tricky@1.0.0 !other-source',
      'acme/vcs@1.0.0 !other-source',
    ]);
  });
});

describe('an archive in the project itself', () => {
  it('of yarn 1 is not from a registry, however it is written', () => {
    const lock = (range: string, resolved?: string): string => `# yarn lockfile v1\n\n"own@${range}":\n  version "1.0.0"\n${resolved === undefined ? '' : `  resolved "${resolved}"\n`}`;
    for (const range of ['./vendor/own-1.0.0.tgz', '../own-1.0.0.tgz', 'vendor/own-1.0.0.tgz', 'file:vendor/own-1.0.0.tgz', '/srv/own-1.0.0.tar.gz']) {
      expect(rows(readYarnLock, lock(range, `${range.replace('file:', './')}#e00bef91`))).toEqual(['own@1.0.0:3 !not-from-registry(a file)']);
      expect(rows(readYarnLock, lock(range))).toEqual(['own@1.0.0:3 !not-from-registry(a file)']);
    }
    for (const range of ['C:/libs/own-1.0.0.tgz', 'C:\\\\libs\\\\own-1.0.0.tgz', 'file:C:/libs/own-1.0.0.tgz']) expect(rows(readYarnLock, lock(range))).toEqual(['own@1.0.0:3 !not-from-registry(a file)']);
    for (const range of ['C:/libs/own', 'C:\\\\libs\\\\own', '../own', 'file:../own']) expect(rows(readYarnLock, lock(range))).toEqual([]);
    // an offline mirror gives the name of the archive alone, for a package of a registry
    expect(rows(readYarnLock, lock('^1.0.0', 'own-1.0.0.tgz#e00bef91'))).toEqual(['own@1.0.0:3 ?']);
    expect(rows(readYarnLock, lock('^1.0.0', './mirror/own-1.0.0.tgz#e00bef91'))).toEqual(['own@1.0.0:3 !not-from-registry(a file)']);
  });
});

describe('a package that something running needs beside it', () => {
  const manifests = { '': { dependencies: { a: '^1.0.0' }, devDependencies: { b: '^1.0.0', c: '^1.0.0' } } };

  it('is not "development only" in bun', () => {
    const lock = JSON.stringify({
      lockfileVersion: 1,
      workspaces: { '': manifests[''] },
      packages: { a: ['a@1.0.0', '', { peerDependencies: { b: '*', absent: '*' }, optionalPeers: ['absent'] }, 'x'], b: ['b@1.0.0', '', {}, 'x'], c: ['c@1.0.0', '', {}, 'x'] },
    });
    expect(rows(readBunLock, lock, manifests)).toEqual(['a@1.0.0:1 direct', 'b@1.0.0:1 direct <a', 'c@1.0.0:1 dev direct']);
  });

  it('nor in newer yarn', () => {
    const lock = `__metadata:
  version: 8

"a@npm:^1.0.0":
  version: 1.0.0
  resolution: "a@npm:1.0.0"
  peerDependencies:
    absent: "*"
    b: "*"
  linkType: hard

"app@workspace:.":
  version: 0.0.0-use.local
  resolution: "app@workspace:."
  dependencies:
    a: "npm:^1.0.0"
    b: "npm:^1.0.0"
    c: "npm:^1.0.0"
  linkType: soft

"b@npm:^1.0.0":
  version: 1.0.0
  resolution: "b@npm:1.0.0"
  linkType: hard

"c@npm:^1.0.0":
  version: 1.0.0
  resolution: "c@npm:1.0.0"
  linkType: hard
`;
    expect(rows(readYarnLock, lock, manifests).map((r) => r.replace(/:\d+/, ''))).toEqual(['a@1.0.0 direct ?', 'b@1.0.0 direct <a ?', 'c@1.0.0 dev direct ?']);
  });
});

describe('a file that cannot be read', () => {
  const conflict = '<<<<<<< HEAD\n  "a": 1,\n=======\n  "a": 2,\n>>>>>>> other\n';
  it.each<[string, LockReader, string, string, string | undefined, number | undefined]>([
    ['npm, unknown version', readNpmLock, '{"lockfileVersion":4,"packages":{}}', 'unknown-format', '4', undefined],
    ['npm, no version', readNpmLock, '{"packages":{}}', 'unknown-format', undefined, undefined],
    ['npm, something else', readNpmLock, '[]', 'unreadable', undefined, undefined],
    ['npm, no packages', readNpmLock, '{"lockfileVersion":3}', 'unreadable', undefined, undefined],
    ['npm, broken', readNpmLock, '{"lockfileVersion":3,\n"packages":{"a"}}', 'unreadable', undefined, 2],
    ['npm, conflict', readNpmLock, `{\n${conflict}}`, 'unreadable', 'merge conflict', 2],
    ['npm, an entry of the wrong kind', readNpmLock, '{"lockfileVersion":3,"packages":{"node_modules/a":5}}', 'unreadable', undefined, undefined],
    ['pnpm, old', readPnpmLock, "lockfileVersion: 5.4\npackages:\n  /a/1.0.0: {}\n", 'unknown-format', '5.4', undefined],
    ['pnpm, new', readPnpmLock, "lockfileVersion: '10.0'\n", 'unknown-format', '10.0', undefined],
    ['pnpm, broken', readPnpmLock, "lockfileVersion: '9.0'\npackages:\n  a: {b\n", 'unreadable', undefined, 4],
    ['pnpm, conflict', readPnpmLock, `lockfileVersion: '9.0'\npackages:\n${conflict}`, 'unreadable', 'merge conflict', 3],
    ['pnpm, an alias', readPnpmLock, "lockfileVersion: '9.0'\npackages: &a\n  x: *a\n", 'unreadable', undefined, 3],
    ['pnpm, nothing', readPnpmLock, '', 'unreadable', undefined, undefined],
    ['yarn 1, broken', readYarnLock, '# yarn lockfile v1\n\na@1:\n  version "1.0.0"\n   what is this\n', 'unreadable', undefined, 5],
    ['yarn 1, conflict', readYarnLock, `# yarn lockfile v1\n${conflict}`, 'unreadable', 'merge conflict', 2],
    ['yarn, unknown', readYarnLock, '__metadata:\n  version: 99\n', 'unknown-format', '99', undefined],
    ['yarn, neither', readYarnLock, 'a: 1\n', 'unknown-format', undefined, undefined],
    ['bun, unknown', readBunLock, '{"lockfileVersion":4,"packages":{}}', 'unknown-format', '4', undefined],
    ['bun, broken', readBunLock, '{"lockfileVersion":1,"packages":{"a":["a@1.0.0"', 'unreadable', undefined, 1],
    ['composer, something else', readComposerLock, '{"packages":{}}', 'unreadable', undefined, undefined],
    ['composer, a package without a name', readComposerLock, '{"packages":[{"version":"1.0.0"}]}', 'unreadable', undefined, 1],
  ])('%s', (_what, reader, text, reason, detail, line) => {
    const err = failure(reader, text);
    expect(err).toBeInstanceOf(LockError);
    expect({ reason: (err as LockError).reason, detail: (err as LockError).detail }).toEqual({ reason, detail });
    if (line !== undefined) expect((err as LockError).line).toBe(line);
  });

  it('says nothing of what is in the file', () => {
    for (const reader of [readNpmLock, readPnpmLock, readYarnLock, readBunLock, readComposerLock]) {
      const err = failure(reader, '{"_authToken": secret-1234, "a": [}\n  secret: *x\n');
      expect(JSON.stringify([err, String(err), (err as LockError).detail])).not.toContain('secret');
    }
  });
});
