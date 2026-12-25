/** Which lockfiles lay finds, what it says about the rest, and which packages may be sent. */
import fs, { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { whyNotSendable } from '../src/security/gate.js';
import { lockfilesIn, readInstalled } from '../src/security/installed/index.js';
import { otherRegistryOf, registriesOf } from '../src/security/installed/registries.js';
import type { LayConfig } from '../src/system/types.js';
import { loadConfigDetailed } from '../src/system/runtime/config.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'lay-installed-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (file: string, content: string | object): void => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), typeof content === 'string' ? content : JSON.stringify(content, null, 1));
};
const npm = (packages: Record<string, string>, folders: string[] = []): object => ({
  lockfileVersion: 3,
  packages: {
    '': {},
    ...Object.fromEntries(folders.map((f) => [f, {}])),
    ...Object.fromEntries(Object.entries(packages).map(([name, version]) => [`node_modules/${name}`, { version, resolved: `https://registry.npmjs.org/${name}/-/x-${version}.tgz` }])),
  },
});
const composer = (...names: string[]): object => ({ packages: names.map((name) => ({ name, version: '1.0.0', 'notification-url': 'https://packagist.org/downloads/' })), 'packages-dev': [] });
const wants = (...names: string[]): object => ({ name: 'made-up', dependencies: Object.fromEntries(names.map((n) => [n, '^1.0.0'])) });

const read = (config: LayConfig = {}, folder = '') => readInstalled(path.join(root, folder), config);
const installed = (config?: LayConfig, folder?: string) => read(config, folder).installed;
const found = (config?: LayConfig, folder?: string): string[] => installed(config, folder).packages.map((p) => `${p.lockfile} ${p.name}`);
const missed = (config?: LayConfig, folder?: string): string[] => installed(config, folder).notChecked.map((n) => `${n.what} ${n.reason}${n.detail === undefined ? '' : ` (${n.detail})`}${n.line === undefined ? '' : ` :${n.line}`}`);
const unsent = (config?: LayConfig): string[] => installed(config).packages.flatMap((p) => (p.notSent ? [`${p.name} ${p.notSent.reason}${p.notSent.detail === undefined ? '' : ` (${p.notSent.detail})`}`] : []));

describe('finding lockfiles', () => {
  it('reads every one, sorted, with its kind', () => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ b: '1.0.0', a: '1.0.0' }));
    put('api/composer.json', { require: { php: '>=8', 'vendor/x': '^1.0' } });
    put('api/composer.lock', composer('vendor/x'));
    put('web/package.json', wants('c'));
    put('web/yarn.lock', '# yarn lockfile v1\n\nc@^1.0.0:\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/c/-/c-1.0.0.tgz#x"\n');
    const got = installed();
    expect(got.lockfiles).toEqual([
      { file: 'api/composer.lock', ecosystem: 'php', format: 'composer' },
      { file: 'package-lock.json', ecosystem: 'npm', format: 'npm 3' },
      { file: 'web/yarn.lock', ecosystem: 'npm', format: 'yarn 1' },
    ]);
    expect(got.packages.map((p) => `${p.ecosystem} ${p.name} ${p.lockfile}:${p.line}`)).toEqual(['npm a package-lock.json:9', 'npm b package-lock.json:5', 'npm c web/yarn.lock:3', 'php vendor/x api/composer.lock:4']);
    expect(got.notChecked).toEqual([]);
  });

  it('takes npm-shrinkwrap.json before package-lock.json, as npm does', () => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ a: '1.0.0' }));
    put('npm-shrinkwrap.json', npm({ b: '1.0.0' }));
    expect(found()).toEqual(['npm-shrinkwrap.json b']);
  });

  it('lets "packageManager" decide between two kinds, and reads both without it', () => {
    put('package-lock.json', npm({ a: '1.0.0' }));
    put('pnpm-lock.yaml', "lockfileVersion: '9.0'\nimporters:\n  .: {}\npackages:\n  b@1.0.0: {resolution: {integrity: x}}\n");
    put('package.json', wants('a'));
    expect(found()).toEqual(['package-lock.json a', 'pnpm-lock.yaml b']);
    put('package.json', { ...wants('a'), packageManager: 'pnpm@9.1.0+sha512.x' });
    expect(found()).toEqual(['pnpm-lock.yaml b']);
    put('package.json', { ...wants('a'), packageManager: 'yarn@4.0.0' });
    expect(found()).toHaveLength(2);
  });

  it('does not look into installed packages', () => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ a: '1.0.0' }));
    put('node_modules/a/package.json', wants('z'));
    put('node_modules/a/yarn.lock', '# yarn lockfile v1\n');
    put('vendor/x/composer.lock', composer('vendor/z'));
    put('composer.json', { require: { php: '>=8' } });
    put('vendor/composer/installed.json', '{}');
    expect(found()).toEqual(['package-lock.json a']);
    expect(missed()).toEqual([]);
  });

  it('never throws, whatever stands there', () => {
    mkdirSync(path.join(root, 'package-lock.json'));
    put('a/package-lock.json', '\0\0\0');
    put('a/package.json', 'nonsense');
    put('b/composer.lock', '');
    put('c/.npmrc', '\0');
    expect(missed()).toEqual(['a/package-lock.json unreadable :1', 'a/package.json unreadable', 'b/composer.lock unreadable :1']);
    expect(read({}, 'gone')).toEqual({ installed: { lockfiles: [], packages: [], notChecked: [] }, neverSend: [], unused: [], files: expect.any(Array) as unknown });
  });
});

describe('what is not checked', () => {
  it('a project without a lockfile, unless it asks for nothing', () => {
    put('a/package.json', wants('x'));
    put('b/composer.json', { require: { php: '>=8', 'ext-json': '*', 'vendor/x': '^1.0' } });
    put('c/package.json', { name: 'c', scripts: { x: 'y' }, dependencies: {} });
    put('d/composer.json', { require: { php: '>=8', 'ext-json': '*', 'composer-runtime-api': '^2' } });
    expect(missed()).toEqual(['a/package.json no-lockfile', 'b/composer.json no-lockfile']);
  });

  it('a project the lockfile above it does not hold', () => {
    put('package.json', { ...wants('a'), workspaces: ['packages/*'] });
    put('package-lock.json', npm({ a: '1.0.0' }, ['packages/in', '../beside']));
    put('packages/in/package.json', wants('a'));
    put('examples/demo/package.json', wants('a'));
    put('own/package.json', wants('b'));
    put('own/package-lock.json', npm({ b: '1.0.0' }));
    put('own/deep/package.json', wants('b'));
    expect(missed()).toEqual(['examples/demo/package.json not-in-lockfile', 'own/deep/package.json not-in-lockfile']);
    expect(installed().lockfiles.map(({ file, members }) => [file, members])).toEqual([['own/package-lock.json', undefined], ['package-lock.json', ['../beside', 'packages/in']]]);
    expect(installed()).not.toHaveProperty('unheld');
  });

  it('nothing more about a project whose lockfile cannot be read', () => {
    put('package.json', wants('a'));
    put('package-lock.json', '{\n<<<<<<< HEAD\n');
    put('packages/a/package.json', wants('a'));
    expect(missed()).toEqual(['package-lock.json unreadable (merge conflict) :2']);
    expect(installed().lockfiles).toEqual([]);
    // but the history of its findings has to know that it is still there
    put('packages/nothing/package.json', { name: 'x' });
    expect(installed().unheld).toEqual(['packages/a/package.json']);
  });

  it('formats lay does not know', () => {
    put('a/bun.lockb', 'binary');
    put('b/pnpm-lock.yaml', 'lockfileVersion: 5.4\n');
    put('c/bun.lock', '{"lockfileVersion":1,"workspaces":{"":{}},"packages":{}}');
    put('c/bun.lockb', 'binary');
    expect(missed()).toEqual(['a/bun.lockb unknown-format', 'b/pnpm-lock.yaml unknown-format (5.4)']);
  });

  it('other languages', () => {
    put('Cargo.lock', '');
    put('x/go.sum', '');
    put('x/poetry.lock', '');
    put('y/Gemfile.lock', '');
    expect(missed()).toEqual(['Cargo.lock other-language (Rust)', 'x/go.sum other-language (Go)', 'x/poetry.lock other-language (Python)', 'y/Gemfile.lock other-language (Ruby)']);
  });

  it('a lockfile above the scanned folder, but only in the same repository', () => {
    put('repo/package-lock.json', npm({ a: '1.0.0' }));
    put('repo/apps/web/package.json', wants('a'));
    expect(missed({}, 'repo/apps/web')).toEqual(['package.json no-lockfile']);
    mkdirSync(path.join(root, 'repo/.git'));
    expect(missed({}, 'repo/apps/web')).toEqual(['package.json lockfile-above']);
    expect(found({}, 'repo/apps/web')).toEqual([]);
  });

  it('what the settings leave out is said, not dropped', () => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ a: '1.0.0' }, ['packages/a']));
    put('packages/a/package.json', wants('a'));
    put('packages/b/package.json', wants('b'));
    put('packages/b/package-lock.json', npm({ b: '1.0.0' }));
    put('old/package.json', wants('c'));
    put('old/Cargo.lock', '');
    // the lockfile at the top holds the folder that is asked for
    expect(found({ include: ['packages/a'] })).toEqual(['package-lock.json a']);
    expect(missed({ include: ['packages/a'] })).toEqual(['old/Cargo.lock left-out', 'old/package.json left-out', 'packages/b/package-lock.json left-out']);
    expect(found({ exclude: ['packages/b', 'old'] })).toEqual(['package-lock.json a']);
    expect(missed({ exclude: ['packages/b', 'old'] })).toEqual(['old/Cargo.lock left-out', 'old/package.json left-out', 'packages/b/package-lock.json left-out']);
  });
});

describe('a folder lay does not go into', () => {
  let elsewhere: string;
  beforeEach(() => void (elsewhere = mkdtempSync(path.join(os.tmpdir(), 'lay-elsewhere-'))));
  afterEach(() => rmSync(elsewhere, { recursive: true, force: true }));
  const link = (to: string, from: string): void => {
    mkdirSync(path.dirname(path.join(root, from)), { recursive: true });
    symlinkSync(to, path.join(root, from), 'junction');
  };

  it('is said when it is a link out of the project to a folder with packages', () => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ a: '1.0.0' }));
    mkdirSync(path.join(elsewhere, 'shared'));
    mkdirSync(path.join(elsewhere, 'pictures'));
    writeFileSync(path.join(elsewhere, 'shared', 'composer.lock'), '{}');
    link(path.join(elsewhere, 'shared'), 'libs/shared');
    link(path.join(elsewhere, 'shared'), 'dist');
    link(path.join(elsewhere, 'pictures'), 'pictures');
    link(path.join(elsewhere, 'shared'), 'node_modules/shared');
    expect(missed()).toEqual(['dist linked-folder', 'libs/shared linked-folder']);
    expect(missed({ exclude: ['libs'] })).toEqual(['dist linked-folder', 'libs/shared left-out']);
    expect(found()).toEqual(['package-lock.json a']);
  });

  it('is not said when the link stays in the project: that folder is read where it is', () => {
    put('packages/b/package.json', wants('a'));
    put('packages/b/package-lock.json', npm({ a: '1.0.0' }));
    link(path.join(root, 'packages', 'b'), 'apps/b');
    expect(missed()).toEqual([]);
    expect(found()).toEqual(['packages/b/package-lock.json a']);
  });

  it('is said when it cannot be read', () => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ a: '1.0.0' }));
    for (const folder of ['locked', 'old', 'node_modules/x', 'dist/locked']) mkdirSync(path.join(root, folder), { recursive: true });
    const real = fs.readdirSync;
    fs.readdirSync = ((folder: string, how: object) => {
      if (/locked$|old$|[\\/]x$/.test(folder)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      return real(folder, how as never);
    }) as typeof fs.readdirSync;
    syncBuiltinESMExports();
    try {
      expect(missed({ exclude: ['old'] })).toEqual(['dist/locked unreadable', 'locked unreadable', 'old left-out']);
    } finally {
      fs.readdirSync = real;
      syncBuiltinESMExports();
    }
  });
});

describe('a package a project asks for and its lockfile does not have', () => {
  const yarn1 = (...names: string[]): string => `# yarn lockfile v1\n\n${names.map((n) => `${n}@^1.0.0:\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/${n}/-/${n}-1.0.0.tgz#x"\n`).join('\n')}`;
  const pnpm = (asked: string[], held: string[]): string => `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n${asked.map((n) => `      ${n}: {specifier: ^1.0.0, version: 1.0.0}\n`).join('')}${held.length > 0 ? `packages:\n${held.map((n) => `  ${n}@1.0.0: {resolution: {integrity: x}}\n`).join('')}` : ''}`;
  const berry = (asked: string[], held: string[]): string => `__metadata:\n  version: 8\n\n"app@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "app@workspace:."\n  dependencies:\n${asked.map((n) => `    ${n}: "npm:^1.0.0"\n`).join('')}  linkType: soft\n${held.map((n) => `\n"${n}@npm:^1.0.0":\n  version: 1.0.0\n  resolution: "${n}@npm:1.0.0"\n  linkType: hard\n`).join('')}`;
  const bun = (asked: string[], held: string[]): object => ({ lockfileVersion: 1, workspaces: { '': { dependencies: Object.fromEntries(asked.map((n) => [n, '^1.0.0'])) } }, packages: Object.fromEntries(held.map((n) => [n, [`${n}@1.0.0`, '', {}, 'x']])) });

  it.each<[string, string, string | object, string | object]>([
    ['npm 3', 'package-lock.json', npm({ a: '1.0.0', b: '1.0.0' }), npm({ a: '1.0.0' })],
    ['npm 3 without any', 'package-lock.json', npm({ a: '1.0.0', b: '1.0.0' }), npm({})],
    ['npm 1', 'package-lock.json', { lockfileVersion: 1, dependencies: { a: { version: '1.0.0' }, b: { version: '1.0.0' } } }, { lockfileVersion: 1, dependencies: { a: { version: '1.0.0' } } }],
    ['yarn 1', 'yarn.lock', yarn1('a', 'b'), yarn1('a')],
    ['yarn 1 without any', 'yarn.lock', yarn1('a', 'b'), '# yarn lockfile v1\n'],
    ['newer yarn, not asked there', 'yarn.lock', berry(['a', 'b'], ['a', 'b']), berry(['a'], ['a'])],
    ['newer yarn, no entry', 'yarn.lock', berry(['a', 'b'], ['a', 'b']), berry(['a', 'b'], ['a'])],
    ['pnpm, not asked there', 'pnpm-lock.yaml', pnpm(['a', 'b'], ['a', 'b']), pnpm(['a'], ['a'])],
    ['pnpm without packages', 'pnpm-lock.yaml', pnpm(['a', 'b'], ['a', 'b']), pnpm(['a', 'b'], [])],
    ['bun, not asked there', 'bun.lock', bun(['a', 'b'], ['a', 'b']), bun(['a'], ['a'])],
    ['bun, no entry', 'bun.lock', bun(['a', 'b'], ['a', 'b']), bun(['a', 'b'], ['a'])],
  ])('is not checked: %s', (_what, file, whole, short) => {
    put('package.json', wants('a', 'b'));
    put(file, whole);
    expect(missed()).toEqual([]);
    put(file, short);
    expect(missed()).toContain('b not-locked (package.json)');
    // the same in what only development asks for
    put('package.json', { dependencies: { a: '*' }, devDependencies: { b: '*' } });
    expect(missed()).toContain('b not-locked (package.json)');
  });

  it('is not one that may be absent, is own code, or stands there under another name', () => {
    put('package.json', { dependencies: { a: '*', opt: '*', near: 'link:../near', alias: 'npm:real@1' }, optionalDependencies: { opt: '*' }, peerDependencies: { peer: '*' }, bundleDependencies: ['a'] });
    put('package-lock.json', { lockfileVersion: 3, packages: { '': {}, 'node_modules/a': { version: '1.0.0' }, 'node_modules/alias': { name: 'real', version: '1.0.0' } } });
    expect(missed()).toEqual([]);
  });

  it('counts for the workspaces too, and once when one of two lockfiles has it', () => {
    put('package.json', { workspaces: ['packages/*'], ...wants('a') });
    put('package-lock.json', npm({ a: '1.0.0' }, ['packages/x']));
    put('packages/x/package.json', { dependencies: { a: '*', c: '*' }, devDependencies: { d: '*' } });
    expect(missed()).toEqual(['c not-locked (packages/x/package.json)', 'd not-locked (packages/x/package.json)']);
    put('yarn.lock', yarn1('a', 'c', 'd'));
    put('packages/x/package.json', wants('a', 'c', 'd'));
    expect(missed()).toEqual([]);
  });

  it('in Composer, but not PHP itself or what another package stands in for', () => {
    put('composer.json', { require: { php: '>=8', 'Acme/Lib': '^1.0', 'old/part': '^1.0', 'psr/log-implementation': '*' }, 'require-dev': { 'acme/dev': '*' } });
    put('composer.lock', { packages: [{ name: 'big/all', version: '1.0.0', replace: { 'old/part': 'self.version' }, provide: { 'psr/log-implementation': '1.0' } }], 'packages-dev': [] });
    expect(missed()).toEqual(['acme/dev not-locked (composer.json)', 'acme/lib not-locked (composer.json)']);
  });
});

describe('a small file that is made to take long', () => {
  const LONG = 100_000;
  const quick = (work: () => void): void => {
    const start = performance.now();
    work();
    expect(performance.now() - start).toBeLessThan(2000);
  };

  it('a .git file with a long line', () => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ a: '1.0.0' }));
    put('dist/.git', `gitdir: x/worktrees/${' '.repeat(LONG)}/`);
    put('dist/package-lock.json', npm({ z: '1.0.0' }));
    quick(() => expect(missed()).toEqual(['dist/package-lock.json generated-folder']));
  });

  it('a long name under "resolutions"', () => {
    put('package.json', { ...wants('a'), resolutions: { [`${'a'.repeat(LONG)}/`]: '1.0.0', 'x/@scope/b': '2.0.0', 'x/c': '1.0.0' } });
    put('yarn.lock', '# yarn lockfile v1\n\na@^1.0.0:\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/a/-/a-1.0.0.tgz#x"\n');
    quick(() => expect(found()).toEqual(['yarn.lock a']));
  });

  it('many spaces in a key of a newer yarn', () => {
    put('package.json', { ...wants('a'), name: 'made-up' });
    const key = `a@npm:^1.0.0,  a@npm:~1.0.0${' '.repeat(LONG)}x`;
    put('yarn.lock', `__metadata:\n  version: 8\n\n? "${key}"\n: version: 1.0.0\n  resolution: "a@npm:1.0.0"\n  linkType: hard\n\n"made-up@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "made-up@workspace:."\n  dependencies:\n    a: "npm:^1.0.0"\n  linkType: soft\n`);
    quick(() => expect(found()).toEqual(['yarn.lock a']));
  });

  describe('a yarn.lock', () => {
    const many = (n: number, line: (i: number) => string): string => Array.from({ length: n }, (_, i) => line(i)).join('');
    const classic = (body: string): string => `# yarn lockfile v1\n\n${body}`;
    const version = (i: number): string => `a@${i}:\n  version "1.0.${i}"\n  resolved "https://registry.yarnpkg.com/a/-/a-1.0.${i}.tgz#x"\n`;
    const berry = (body: string): string => `__metadata:\n  version: 8\n\n${body}`;
    const resolved = (resolution: string): string => `"a@npm:^1.0.0":\n  version: 1.0.0\n  resolution: ${JSON.stringify(resolution)}\n  linkType: hard\n`;
    beforeEach(() => put('package.json', wants('a')));

    it.each([
      ['in many entries that each ask for one that is not there', classic(many(8000, (i) => `${version(i)}  dependencies:\n    a none\n`)), 8000],
      ['in many entries, asked for by many others', classic(many(4000, version) + many(4000, (i) => `b${i}@1:\n  version "1.0.0"\n  dependencies:\n    a none\n`)), 8000],
      ['in many entries, asked for many times by one', classic(`${many(4000, version)}b@1:\n  version "1.0.0"\n  dependencies:\n${many(8000, (i) => `    a none${i}\n`)}`), 4001],
      ['in many entries of a newer yarn', berry(many(4000, (i) => `"a@npm:${i}":\n  version: 1.0.${i}\n  resolution: "a@npm:1.0.${i}"\n  dependencies:\n    a: none\n`)), 4000],
    ])('with one name %s', (_what, text, packages) => {
      put('yarn.lock', text);
      quick(() => expect(found()).toHaveLength(packages));
    });

    it('with a patch of a patch of a patch, without an end', () => {
      put('yarn.lock', berry(resolved('a@patch:'.repeat(40_000))));
      quick(() => expect([found(), unsent()]).toEqual([['yarn.lock a'], ['a other-registry']]));
      // one that is patched twice is still the package from the registry
      put('yarn.lock', berry(resolved(`a@patch:${encodeURIComponent(`a@patch:${encodeURIComponent('a@npm:1.0.0')}#./one.patch`)}#./two.patch`)));
      expect([found(), unsent()]).toEqual([['yarn.lock a'], []]);
    });
  });

  it('a pattern with many stars under "exclude"', () => {
    const exclude = ['a*a*a*a*a*a*a*a*b', '**/{x,y*z*z*z*z}', '**/a/**/b/**/c/**/d/**/e'];
    put('lay.config.json', { exclude });
    put('package.json', wants('a'));
    put('package-lock.json', npm({ a: '1.0.0' }));
    put(`${'a'.repeat(120)}/package-lock.json`, npm({ z: '1.0.0' }));
    quick(() => {
      const { config, warnings } = loadConfigDetailed(root);
      expect([config.exclude, warnings]).toEqual([exclude, []]);
      expect(installed(config).lockfiles).toHaveLength(2);
    });
  });
});

describe('a folder lay takes for generated files', () => {
  it.each(['build', 'out', 'dist', 'worktrees/one', 'packages/build', 'dist/deep/er'])('is not read, and its lockfile is said: %s', (folder) => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ a: '1.0.0' }));
    put(`${folder}/package.json`, wants('z'));
    put(`${folder}/package-lock.json`, npm({ z: '1.0.0' }));
    expect(found()).toEqual(['package-lock.json a']);
    expect(missed()).toEqual([`${folder}/package-lock.json generated-folder`]);
  });

  it('is quiet about copies without a lockfile, installed packages and the work files of tools', () => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ a: '1.0.0' }));
    put('dist/package.json', wants('a', 'z'));
    for (const folder of ['node_modules/x/dist', 'dist/node_modules/x', '.next/standalone', 'coverage/x', '.git/x']) put(`${folder}/package-lock.json`, npm({ z: '1.0.0' }));
    expect(missed()).toEqual([]);
  });

  it('is quiet about another checkout of the repository, and not about a submodule', () => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ a: '1.0.0' }));
    for (const folder of ['.claude/worktrees/one', 'worktrees/deep/two', 'dist']) {
      put(`${folder}/.git`, 'gitdir: C:/x/.git/worktrees/one\n');
      put(`${folder}/api/package-lock.json`, npm({ z: '1.0.0' }));
    }
    put('build/.git', 'gitdir: ../.git/modules/build\n');
    put('build/package-lock.json', npm({ z: '1.0.0' }));
    expect(missed()).toEqual(['build/package-lock.json generated-folder']);
    expect(lockfilesIn(root).sort()).toEqual(['build/package-lock.json', 'package-lock.json']);
  });

  it('is quiet about another checkout of a submodule, and not about a submodule in a folder "worktrees"', () => {
    const at = (folder: string, git: string): void => {
      put(`${folder}/.git`, `gitdir: ${git}\n`);
      put(`${folder}/package-lock.json`, npm({ z: '1.0.0' }));
    };
    // git names a submodule by its folder
    at('worktrees/x', '../../.git/modules/worktrees/x');
    at('worktrees/far', 'C:/x/.git/modules/worktrees/far');
    at('worktrees/deep', '../../.git/modules/a/modules/worktrees/deep');
    at('worktrees/one', '../../.git/modules/sub/worktrees/one');
    at('worktrees/two', 'C:/modules/x/.git/worktrees/two');
    at('dist', '../.git/worktrees/dist');
    expect(missed()).toEqual(['deep', 'far', 'x'].map((name) => `worktrees/${name}/package-lock.json generated-folder`));
  });

  it('asks git\'s own folder when the address can mean both', () => {
    for (const name of ['part', 'other']) {
      put(`libs/worktrees/${name}/.git`, `gitdir: ../../../.git/modules/libs/worktrees/${name}\n`);
      put(`libs/worktrees/${name}/package-lock.json`, npm({ z: '1.0.0' }));
      put(`.git/modules/libs/worktrees/${name}/HEAD`, 'ref: refs/heads/main\n');
    }
    put('.git/modules/libs/worktrees/other/commondir', '../..\n');
    expect(missed()).toEqual(['libs/worktrees/part/package-lock.json generated-folder']);
  });

  it('still says what needs a package when the project runs', () => {
    put('package.json', { private: true, workspaces: ['packages/*'], devDependencies: { b: '^1.0.0' } });
    put('packages/build/package.json', { name: 'build', dependencies: { b: '^1.0.0' } });
    put('yarn.lock', '# yarn lockfile v1\n\nb@^1.0.0:\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/b/-/b-1.0.0.tgz#x"\n');
    expect(installed().packages.map((p) => p.dev)).toEqual([false]);
  });
});

describe('the files to look at again', () => {
  /** Relative to the project, of those that are not there. */
  const awaited = (config?: LayConfig, folder = ''): string[] => read(config, folder).files.filter((file) => !fs.existsSync(file)).map((file) => path.relative(path.join(root, folder), file).replaceAll('\\', '/'));
  const NPM_LOCKS = ['npm-shrinkwrap.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
  const REGISTRIES = ['.npmrc', '.yarnrc', '.yarnrc.yml', 'pnpm-workspace.yaml'];
  const inside = (folder: string, files: string[]): string[] => files.filter((f) => path.posix.dirname(f) === folder).map((f) => path.posix.basename(f)).sort();

  it('are those that are there, each once', () => {
    for (const file of ['package.json', 'package-lock.json', 'web/package.json', 'web/.npmrc', 'api/composer.json', 'api/composer.lock', 'dist/package.json', 'dist/lay.config.json', 'rust/Cargo.lock']) put(file, file.endsWith('.json') ? {} : '');
    put('web/index.js', '');
    const { files } = read();
    expect(new Set(files).size).toBe(files.length);
    expect(files.every((file) => path.isAbsolute(file))).toBe(true);
    const there = files.filter((file) => fs.existsSync(file)).map((file) => path.relative(root, file).replaceAll('\\', '/'));
    expect(there.sort()).toEqual(['api/composer.json', 'api/composer.lock', 'dist/lay.config.json', 'dist/package.json', 'package-lock.json', 'package.json', 'rust/Cargo.lock', 'web/.npmrc', 'web/package.json']);
  });

  it('are also every lockfile and settings file that can come beside a package.json, with a lockfile or without', () => {
    put('package.json', { name: 'top' });
    put('apps/web/package.json', wants('a'));
    put('apps/api/package.json', wants('a'));
    put('apps/api/yarn.lock', '# yarn lockfile v1\n');
    // a lockfile whose package.json is not there yet
    put('apps/new/package-lock.json', npm({}));
    expect(inside('apps/web', awaited())).toEqual([...NPM_LOCKS, ...REGISTRIES, 'lay.config.json'].sort());
    expect(inside('apps/api', awaited())).toEqual([...NPM_LOCKS.filter((n) => n !== 'yarn.lock'), ...REGISTRIES, 'lay.config.json'].sort());
    expect(inside('apps/new', awaited())).toEqual([...NPM_LOCKS.filter((n) => n !== 'package-lock.json'), ...REGISTRIES, 'lay.config.json', 'package.json'].sort());
  });

  it('are fewer beside a composer.json, above a lockfile, and in a folder for generated files', () => {
    put('api/composer.json', { require: { 'vendor/x': '^1.0' } });
    put('deep/er/web/package.json', wants('a'));
    put('deep/er/web/package-lock.json', npm({ a: '1.0.0' }));
    put('packages/build/package.json', wants('a'));
    expect(inside('api', awaited())).toEqual(['composer.lock', 'lay.config.json']);
    // the registries of every folder above a lockfile count for it
    expect(inside('deep/er', awaited())).toEqual([...REGISTRIES].sort());
    expect(inside('deep', awaited())).toEqual([...REGISTRIES].sort());
    // in a folder for generated files lay names the lockfiles and does not read them, and the names kept here count
    expect(inside('packages/build', awaited())).toEqual([...NPM_LOCKS, 'lay.config.json'].sort());
    // most builds write a package.json that asks for nothing: a lockfile is not to be expected there
    put('packages/ui/dist/esm/package.json', { type: 'module' });
    expect(inside('packages/ui/dist/esm', awaited())).toEqual(['lay.config.json']);
    expect(inside('packages', awaited())).toEqual([]);
  });

  it('go up to the repository, and take in what the settings leave out', () => {
    mkdirSync(path.join(root, '.git'));
    put('apps/web/old/package.json', wants('a'));
    const files = awaited({ exclude: ['old'] }, 'apps/web');
    for (const folder of ['.', '..', '../..']) expect(inside(folder, files), folder).toEqual(expect.arrayContaining(['.npmrc', 'composer.lock', 'lay.config.json', 'package-lock.json']) as unknown as string[]);
    expect(inside('old', files)).toContain('lay.config.json');
    expect(files.some((f) => f.startsWith('../../../'))).toBe(false);
  });

  it('notice the first lockfile, neverSend and registry of a folder', () => {
    put('package.json', { workspaces: ['packages/*'], ...wants('a') });
    put('package-lock.json', npm({ a: '1.0.0' }, ['packages/a']));
    put('packages/a/package.json', wants('a'));
    put('apps/web/package.json', wants('a'));
    const { files } = read();
    for (const [file, content, change] of [
      ['apps/web/package-lock.json', npm({ a: '1.0.0' }), () => installed().lockfiles.length],
      ['packages/a/lay.config.json', { security: { neverSend: ['a'] } }, () => unsent()],
      ['packages/a/.npmrc', 'registry=https://npm.example.com/\n', () => unsent()],
    ] as const) {
      const before = JSON.stringify(change());
      put(file, content);
      expect(JSON.stringify(change()), file).not.toBe(before);
      expect(files).toContain(path.join(root, file));
      rmSync(path.join(root, file));
    }
  });
});

describe('a lockfile named in "exclude"', () => {
  it('is not read, and is said', () => {
    put('old/package.json', wants('z'));
    put('old/package-lock.json', npm({ z: '1.0.0' }));
    expect(found({ exclude: ['old/package-lock.json'] })).toEqual([]);
    expect(missed({ exclude: ['old/package-lock.json'] })).toEqual(['old/package-lock.json left-out']);
  });

  it('leaves the other one of its folder', () => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ z: '1.0.0' }));
    put('yarn.lock', '# yarn lockfile v1\n\na@^1.0.0:\n  version "1.0.0"\n');
    expect(found({ exclude: ['./package-lock.json'] })).toEqual(['yarn.lock a']);
    expect(missed({ exclude: ['./package-lock.json'] })).toEqual(['package-lock.json left-out']);
  });
});

describe('"neverSend" of every lay.config.json around a project', () => {
  const never = (...neverSend: string[]): object => ({ security: { neverSend } });
  beforeEach(() => {
    mkdirSync(path.join(root, '.git'));
    put('apps/web/package-lock.json', npm({ a: '1.0.0', '@acme/b': '1.0.0' }));
  });

  it('counts: above the scanned folder, below it, and beside --config', () => {
    put('lay.config.json', never('@acme/*'));
    expect(read({}, 'apps/web').installed.packages.map((p) => p.notSent?.reason)).toEqual(['never-send', undefined]);
    // the settings that were given are another file
    expect(unsent({})).toEqual(['@acme/b never-send']);
    rmSync(path.join(root, 'lay.config.json'));
    expect(unsent({})).toEqual([]);
    put('apps/web/lay.config.json', never('@acme/*'));
    expect(unsent({})).toEqual(['@acme/b never-send']);
  });

  it('stops everything when one of them cannot be read, unless its folder is left out', () => {
    put('lay.config.json', '{"security":');
    expect(read({}, 'apps/web').broken).toContain('../../lay.config.json');
    rmSync(path.join(root, 'lay.config.json'));
    put('apps/web/lay.config.json', { security: { neversend: ['@acme/*'] } });
    expect(read().broken).toContain('apps/web/lay.config.json');
    expect(read({ exclude: ['apps/web'] }).broken).toBeUndefined();
    rmSync(path.join(root, 'apps/web/lay.config.json'));
    expect(read()).not.toHaveProperty('broken');
  });

  it.each<[string, string, LayConfig]>([
    ['left out by "exclude"', 'packages/b', { exclude: ['packages/b'] }],
    ['not in "include"', 'packages/b', { include: ['packages/a'] }],
    ['called "build"', 'packages/build', {}],
  ])('counts in a workspace %s, because its packages are in the lockfile that is read', (_what, folder, config) => {
    put('package.json', { workspaces: ['packages/*'], ...wants('a') });
    put('package-lock.json', npm({ a: '1.0.0', '@shop/x': '1.0.0' }, ['packages/a', folder]));
    put('packages/a/package.json', wants('a'));
    put(`${folder}/package.json`, wants('@shop/x'));
    put(`${folder}/lay.config.json`, never('@shop/*'));
    const reasonOf = (name: string): unknown => read(config).installed.packages.find((p) => p.name === name && p.lockfile === 'package-lock.json')?.notSent?.reason;
    expect(reasonOf('@shop/x')).toBe('never-send');
    expect(reasonOf('a')).toBeUndefined();
    put(`${folder}/lay.config.json`, '{');
    expect(read(config).broken).toContain(`${folder}/lay.config.json`);
    // a second lockfile there changes nothing about the first
    put(`${folder}/package-lock.json`, npm({}));
    expect(read(config).broken).toContain(`${folder}/lay.config.json`);
  });

  it('does not stop at a broken file in a folder that is left out and in no lockfile', () => {
    put('package.json', wants('a'));
    put('package-lock.json', npm({ a: '1.0.0' }));
    put('test/fixtures/broken/lay.config.json', '{');
    expect(read().broken).toContain('test/fixtures/broken/lay.config.json');
    expect(read({ exclude: ['test/fixtures'] })).not.toHaveProperty('broken');
    // what such a folder lists is kept here all the same, and nobody is told that it matches nothing
    put('test/fixtures/broken/lay.config.json', never('a', 'gone'));
    expect(read({ exclude: ['test/fixtures'] })).toMatchObject({ unused: [], installed: { packages: expect.arrayContaining([expect.objectContaining({ name: 'a', notSent: { reason: 'never-send' } })]) as unknown } });
  });

  it('names the entries that match no installed package', () => {
    put('lay.config.json', never('@acme/*', 'my-ui'));
    expect(read({ security: { neverSend: ['gone/*', 'a'] } }).unused).toEqual(['gone/*', 'my-ui']);
    expect(read({ security: { neverSend: ['@acme'] } }).unused).toEqual(['my-ui']);
  });
});

describe('what may be sent', () => {
  const lock = npm({ a: '1.0.0', '@acme/b': '1.0.0', '@open/c': '1.0.0' });

  it('is everything from the public registry', () => {
    put('package-lock.json', lock);
    expect(unsent()).toEqual([]);
  });

  it('is nothing of a scope that .npmrc sends elsewhere, and no password leaves that file', () => {
    put('package-lock.json', lock);
    put('.npmrc', '; a comment\n//npm.example.com/:_authToken=secret-1\n@acme:registry = "https://user:secret-2@npm.example.com/npm/"\n_password=secret-3\n');
    expect(unsent()).toEqual(['@acme/b other-registry (npm.example.com)']);
    expect(JSON.stringify(installed())).not.toContain('secret');
  });

  it('is nothing at all when every package comes from another registry', () => {
    put('package-lock.json', lock);
    put('.npmrc', 'registry=https://npm.example.com/\n@open:registry=https://registry.npmjs.org/\n');
    expect(unsent()).toEqual(['@acme/b other-registry (npm.example.com)', 'a other-registry (npm.example.com)']);
  });

  it.each([
    ['.yarnrc.yml', 'npmScopes:\n  acme:\n    npmRegistryServer: "https://npm.example.com"\n    npmAuthToken: secret\n', '@acme/b other-registry (npm.example.com)'],
    ['.yarnrc.yml', 'npmScopes:\n  acme:\n    npmRegistryServer: "${ACME:-https://npm.example.com}"\n', '@acme/b other-registry'],
    ['pnpm-workspace.yaml', "packages: ['x']\nregistries:\n  https://npm.example.com/:\n    scopes: ['@acme']\n", '@acme/b other-registry (npm.example.com)'],
    ['pnpm-workspace.yaml', "registries:\n  '@acme': https://npm.example.com/\n", '@acme/b other-registry (npm.example.com)'],
    ['.npmrc', '@acme:registry=${ACME_REGISTRY}\n', '@acme/b other-registry'],
    ['.yarnrc', '# yarn 1\n"@acme:registry" "https://npm.example.com/"\n_authToken secret\n', '@acme/b other-registry (npm.example.com)'],
  ])('%s names registries too: %j', (file, text, expected) => {
    put('package-lock.json', lock);
    put(file, text);
    expect(unsent()).toEqual([expected]);
    expect(JSON.stringify(installed())).not.toContain('secret');
  });

  it('is nothing at all when such a file cannot be read', () => {
    put('package-lock.json', lock);
    put('.yarnrc.yml', 'npmScopes: {secret\n  x: [');
    expect(unsent()).toEqual(['@acme/b other-registry', '@open/c other-registry', 'a other-registry']);
    expect(JSON.stringify(installed())).not.toContain('secret');
  });

  it('counts the files of the folders the lockfile holds, and above it', () => {
    put('.npmrc', '@acme:registry=https://npm.example.com/\n');
    put('app/package-lock.json', npm({ '@acme/b': '1.0.0', '@open/c': '1.0.0' }, ['packages/x']));
    put('app/package.json', wants('@acme/b'));
    put('app/packages/x/package.json', wants('@open/c'));
    put('app/packages/x/.npmrc', '@open:registry=https://npm.example.org/\n');
    expect(unsent()).toEqual(['@acme/b other-registry (npm.example.com)', '@open/c other-registry (npm.example.org)']);
  });

  it('is nothing lay.config.json names, in npm and PHP', () => {
    put('package-lock.json', lock);
    put('composer.lock', composer('acme/x', 'open/y', 'other/z'));
    const never = (...neverSend: string[]) => unsent({ security: { neverSend } });
    expect(never('@acme/*', 'acme/*')).toEqual(['@acme/b never-send', 'acme/x never-send']);
    // a scope or a vendor alone means all of it
    expect(never('@ACME', 'open', 'a')).toEqual(['@acme/b never-send', 'a never-send', 'open/y never-send']);
    expect(never('*')).toHaveLength(6);
    // also at a branch, which could not be looked up anyway: one day there is a release
    put('composer.lock', JSON.stringify(composer('acme/x')).replace('1.0.0', 'dev-main'));
    expect([never(), never('acme')]).toEqual([['acme/x version'], ['acme/x never-send']]);
    put('composer.lock', composer('acme/x'));
    expect(never('@acme/c', 'b', 'x', '.')).toEqual([]);
  });

  it('is no package of the person\'s own: lay knows its name, and lists it nowhere', () => {
    put('package.json', { name: 'shop', workspaces: ['ui'], dependencies: { '@acme/ui': '*', '@acme/near': 'file:../near' } });
    put('ui/package.json', { name: '@acme/ui' });
    put('package-lock.json', { lockfileVersion: 3, packages: { '': { workspaces: ['ui'] }, ui: { name: '@acme/ui', version: '1.0.0' }, 'node_modules/@acme/ui': { resolved: 'ui', link: true }, '../near': { name: '@acme/near', version: '1.0.0' }, 'node_modules/@acme/near': { resolved: '../near', link: true } } });
    expect(read().installed).toMatchObject({ packages: [], own: ['npm/@acme/near', 'npm/@acme/ui'] });
    expect(read({ security: { neverSend: ['@acme/ui', 'gone'] } }).unused).toEqual(['gone']);
    // the project itself is not one of its packages
    put('package-lock.json', { lockfileVersion: 3, packages: { '': { name: 'shop' } } });
    rmSync(path.join(root, 'ui'), { recursive: true });
    expect(read().installed).not.toHaveProperty('own');
  });

  it('is only what looks like a package in a version', () => {
    put('package-lock.json', { lockfileVersion: 3, packages: { 'node_modules/ok': { version: '1.0.0' }, 'node_modules/../../etc/passwd': { version: '1.0.0' }, 'node_modules/no version': { version: 'latest' }, 'node_modules/tag': { version: 'latest' } } });
    expect(unsent()).toEqual(['../../etc/passwd name', 'no version name', 'tag version']);
  });
});

describe('the gate in front of every request', () => {
  const npmWhy = (name: string, version = '1.0.0') => whyNotSendable({ ecosystem: 'npm', name, version });
  const phpWhy = (name: string, version = '1.0.0') => whyNotSendable({ ecosystem: 'php', name, version });

  it('lets public names through, old ones with capitals too', () => {
    expect(['axios', '@babel/core', 'JSONStream', 'a.b-c_d', '@types/node', '__proto__', 'constructor'].map((n) => npmWhy(n))).toEqual(Array(7).fill(undefined));
    expect(['laravel/framework', 'a/b', 'drupal/webform', 'x-y/z.a_b'].map((n) => phpWhy(n))).toEqual(Array(4).fill(undefined));
  });

  it('stops paths, addresses and anything else', () => {
    expect(['', '.', '..', '../x', 'a/b', '/etc/passwd', 'C:\\x', '@a', '@a/', '@a/b/c', 'a b', 'a\nb', 'https://example.com', 'a@1', 'é', 'x'.repeat(215)].map((n) => npmWhy(n))).toEqual(Array(16).fill('name'));
    expect(['', 'x', 'a/b/c', '../x', './x', 'A/B', 'a/b c', 'a\\b', '/a/b'].map((n) => phpWhy(n))).toEqual(Array(9).fill('name'));
    expect(['', 'latest', '^1.0.0', 'file:../x', '1.0'].map((v) => npmWhy('a', v))).toEqual(Array(5).fill('version'));
    expect(['', 'dev-main', '1.x-dev', '^1.0', 'v1.0.0 x', 'https://x'].map((v) => phpWhy('a/b', v))).toEqual(Array(6).fill('version'));
    expect(['1.0.0', '6.x', '8.0.0-beta1', '20201201', '1.2.3.4'].map((v) => phpWhy('a/b', v))).toEqual([undefined, 'version', undefined, undefined, undefined]);
  });
});

describe('registry settings', () => {
  it('of npm: the last line counts, quotes and spaces are fine, other keys are not', () => {
    expect(registriesOf('registry=https://one.example\r\nregistry = "https://two.example:8443/x/"\n#registry=https://three.example\nmy-registry=https://four.example\n@a:registry=\'https://five.example\'', 'npmrc')).toEqual({ all: 'two.example:8443', scopes: new Map([['@a', 'five.example']]) });
    expect(registriesOf('', 'npmrc')).toEqual({ scopes: new Map() });
  });

  it('of pnpm since version 11: "@" is every package without a scope', () => {
    expect(registriesOf("registries:\n  https://one.example/:\n    scopes: ['@']\n    prefix: work\n  https://two.example/:\n    prefix: other\n", 'pnpm-workspace')).toEqual({ all: 'one.example', scopes: new Map() });
    expect(registriesOf("packages:\n  - 'packages/*'\n", 'pnpm-workspace')).toEqual({ scopes: new Map() });
  });

  it('the public registry and its two copies are no other registry', () => {
    for (const host of ['registry.npmjs.org', 'registry.yarnpkg.com', 'registry.npmmirror.com']) expect(otherRegistryOf('a', [{ all: host, scopes: new Map() }])).toBeUndefined();
    expect(otherRegistryOf('a', [{ all: 'registry.npmjs.org.example.com', scopes: new Map() }])).toBe('registry.npmjs.org.example.com');
  });
});

describe('settings made to keep lay busy', () => {
  const quick = (work: () => void): void => {
    const start = performance.now();
    work();
    expect(performance.now() - start).toBeLessThan(1500);
  };

  it('a pattern with many stars takes no longer than another, and still counts', () => {
    const name = `${'a'.repeat(200)}c`;
    put('package-lock.json', { lockfileVersion: 3, packages: { '': {}, [`node_modules/${name}`]: { version: '1.0.0', resolved: 'https://registry.npmjs.org/a/-/a.tgz' } } });
    put('package.json', { dependencies: { [name]: '1' } });
    const unsent = (pattern: string): number => read({ security: { neverSend: [pattern] } }).installed.packages.filter((p) => p.notSent).length;
    quick(() => expect([unsent(`${'a*'.repeat(12)}b`), unsent(`${'a*'.repeat(12)}c`), unsent('*A*'), unsent('*a'), unsent('a*'), unsent('b*c')]).toEqual([0, 1, 1, 0, 1, 0]));
  });

  it('a line of spaces, or one with odd line ends, does not either', () => {
    quick(() => {
      expect(registriesOf(`registry${' '.repeat(80_000)}x`, 'npmrc')).toEqual({ scopes: new Map() });
      expect(registriesOf(`${' '.repeat(80_000)}x`, 'yarnrc-1')).toEqual({ scopes: new Map() });
      expect(registriesOf(`registry=${' '.repeat(80_000)}\u2028x`, 'npmrc').all).toBe('');
      expect(registriesOf(`registry = https://two.example ${' '.repeat(80_000)}`, 'npmrc').all).toBe('two.example');
    });
  });
});

describe('security.neverSend in lay.config.json', () => {
  const load = (text: string) => {
    put('lay.config.json', text);
    return loadConfigDetailed(root);
  };

  it('is read', () => {
    expect(load('{"security":{"neverSend":["@acme/*"]}}')).toMatchObject({ config: { security: { neverSend: ['@acme/*'] } }, warnings: [] });
    expect(load('{"security":{"neverSend":["@acme/*"]}}').broken).toBeUndefined();
    expect(load('{"exclude":["x"]}').broken).toBeUndefined();
    rmSync(path.join(root, 'lay.config.json'));
    expect(loadConfigDetailed(root).broken).toBeUndefined();
  });

  it.each(['{"security":', '[]', '{"security":[]}', '{"security":{"neverSend":"@acme/*"}}', '{"security":{"neverSend":["@acme/*",5]}}', '{"security":{"neverSend":[""]}}', '{"security":{"neversend":["@acme/*"]}}'])('says when lay cannot know it: %s', (text) => {
    const loaded = load(text);
    expect(loaded.broken).toMatch(/lay\.config\.json/);
    expect(loaded.warnings).not.toEqual([]);
  });
});
