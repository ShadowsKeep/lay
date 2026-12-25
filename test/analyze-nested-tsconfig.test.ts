/** Apps in subfolders, each with its own tsconfig.json, and no settings at the top of the scanned folder. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { IncrementalAnalyzer, analyze } from '../src/analyze/index.js';
import type { Model } from '../src/model/types.js';

const TMP_BASE = process.env.LAY_TEST_TMP ?? os.tmpdir();
const tempDirs: string[] = [];

function writeTree(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
}

function project(files: Record<string, string>): string {
  fs.mkdirSync(TMP_BASE, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'lay-nested-'));
  tempDirs.push(dir);
  const root = path.join(dir, 'proj');
  writeTree(root, files);
  return root;
}

afterAll(() => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

const json = (v: unknown) => JSON.stringify(v);
const TSCONFIG = json({
  compilerOptions: { paths: { 'src/*': ['./src/*'] }, module: 'esnext', moduleResolution: 'bundler', target: 'es2022' },
  include: ['src'],
});

/** One app: main.ts imports lib/hello.ts through the app's own "src/*" shortcut. */
const app = (dir: string, extra: Record<string, string> = {}): Record<string, string> => ({
  [`${dir}/package.json`]: json({ name: dir, version: '1.0.0' }),
  [`${dir}/tsconfig.json`]: TSCONFIG,
  [`${dir}/src/lib/hello.ts`]: 'export const hello = 1;\n',
  [`${dir}/src/main.ts`]: "import { hello } from 'src/lib/hello';\nexport const x = hello;\n",
  ...extra,
});

const imports = (m: Model) => m.relations.filter((r) => r.kind === 'imports').map((r) => `${r.from} -> ${r.to}`).sort();
const issues = (m: Model) => m.issues.map((i) => `${i.kind} ${i.file} ${i.target ?? ''}`).sort();

describe('apps in subfolders with no settings at the top', () => {
  it("resolves each app's own import shortcuts", async () => {
    const root = project({ ...app('one'), ...app('two') });
    const model = await analyze({ root });
    expect(issues(model)).toEqual([]);
    expect(imports(model)).toEqual([
      'file:one/src/main.ts -> file:one/src/lib/hello.ts',
      'file:two/src/main.ts -> file:two/src/lib/hello.ts',
    ]);
    // Same answer as naming the folders by hand.
    const named = await analyze({ root, include: ['one', 'two'] });
    expect([issues(model), imports(model)]).toEqual([issues(named), imports(named)]);
  });

  it("keeps an app's own shortcuts for a file that another app imports", async () => {
    const root = project({
      ...app('one', { 'one/src/uses.ts': "import { viaShortcut } from '../../two/src/shared';\nexport const y = viaShortcut;\n" }),
      ...app('two', { 'two/src/shared.ts': "import { hello } from 'src/lib/hello';\nexport const viaShortcut = hello;\n" }),
    });
    const model = await analyze({ root });
    expect(issues(model)).toEqual([]);
    expect(imports(model)).toContain('file:two/src/shared.ts -> file:two/src/lib/hello.ts');
  });

  it('keeps the shortcuts when the app extends a base config that is not installed', async () => {
    const root = project({
      ...app('one', {
        'one/tsconfig.json': json({ extends: 'expo/tsconfig.base', compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
        'one/src/main.ts': "import { hello } from '@/lib/hello';\nimport { other } from './other';\nexport const x = [hello, other];\n",
        'one/src/other.tsx': 'export const other = <div />;\n',
      }),
    });
    const model = await analyze({ root });
    expect(issues(model)).toEqual([]);
    expect(imports(model)).toEqual([
      'file:one/src/main.ts -> file:one/src/lib/hello.ts',
      'file:one/src/main.ts -> file:one/src/other.tsx',
    ]);
  });

  it('links apps found in sub folders without type-checking them, unless asked', async () => {
    const needs = (dir: string) => ({
      // Shared tools often sit in the top node_modules; that says nothing about the app's own install.
      [`${dir}/package.json`]: json({ name: dir, dependencies: { leftpad: '1.0.0' }, devDependencies: { typescript: '5.6.3' } }),
      // `server` stands for a global that only an installed @types package would declare.
      [`${dir}/src/bad.ts`]: 'const o = { a: 1 };\nexport const n = [o.b, server];\n',
    });
    const root = project({
      ...app('installed', needs('installed')),
      ...app('missing', needs('missing')),
      'node_modules/typescript/package.json': json({ name: 'typescript', version: '5.6.3' }),
      'installed/node_modules/leftpad/package.json': json({ name: 'leftpad', version: '1.0.0' }),
    });
    const model = await analyze({ root });
    expect(issues(model)).toEqual([]);
    expect(model.diagnostics.map((d) => d.message)).toContain(
      'apps found in sub folders are not typechecked (list a folder under "include" in lay.config.json to typecheck it)',
    );
    const errors = ['missing-member installed/src/bad.ts o.b', 'unresolved-name installed/src/bad.ts server'];
    expect(issues(await analyze({ root, include: ['installed'] }))).toEqual(errors);
    expect(issues(await analyze({ root, typecheck: 'on' }))).toEqual(expect.arrayContaining(errors));
  });

  it('ignores tsconfig files in skipped and excluded folders', async () => {
    const root = project({
      ...app('one'),
      ...app('one/node_modules/dep'),
      ...app('dist/copy'),
      ...app('.claude/worktrees/x/one'),
      ...app('legacy'),
    });
    const model = await analyze({ root, exclude: ['legacy'] });
    expect(model.tsconfigs).toEqual(['one/tsconfig.json']);
  });

  it('leaves a folder with settings at the top as it was', async () => {
    const root = project({ ...app('one'), 'tsconfig.json': json({ compilerOptions: {}, include: ['one/src/lib'] }) });
    const model = await analyze({ root });
    expect(model.tsconfigs).toEqual(['tsconfig.json']);
  });

  it("uses the app's own tsconfig when a deeper one reaches into its files", async () => {
    const root = project({
      ...app('one', {
        'one/e2e/tsconfig.json': json({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler' }, include: ['.', '../src'] }),
        'one/e2e/run.ts': "import { x } from '../src/main';\nexport const ran = x;\n",
      }),
    });
    const model = await analyze({ root });
    expect(issues(model)).toEqual([]);
    expect(imports(model)).toContain('file:one/src/main.ts -> file:one/src/lib/hello.ts');
  });

  const paths = (to: Record<string, string[]>, include: string[] = ['src']) =>
    json({ compilerOptions: { paths: to, module: 'esnext', moduleResolution: 'bundler', target: 'es2022' }, include });
  const AT = paths({ '@/*': ['./src/*'] });

  it('gives a file no config lists to the app whose folder holds it', async () => {
    // "mobile" sorts first and also imports web's shared file; "@/" must still mean web's src.
    const root = project({
      'mobile/tsconfig.json': AT,
      'mobile/src/app.ts': "import { fmt } from '../../web/shared/fmt';\nexport const m = fmt;\n",
      'mobile/src/util/money.ts': 'export const money = 2;\n',
      'web/tsconfig.json': AT,
      'web/src/app.ts': "import { fmt } from '../shared/fmt';\nexport const w = fmt;\n",
      'web/src/util/money.ts': 'export const money = 1;\n',
      'web/shared/fmt.ts': "import { money } from '@/util/money';\nexport const fmt = money;\n",
    });
    const model = await analyze({ root });
    expect(issues(model)).toEqual([]);
    expect(imports(model)).toContain('file:web/shared/fmt.ts -> file:web/src/util/money.ts');
    expect(imports(model)).not.toContain('file:web/shared/fmt.ts -> file:mobile/src/util/money.ts');
  });

  it("never resolves a file outside every app with one app's shortcuts", async () => {
    const root = project({
      'src/main.ts': "import { label } from '../shared/label';\nexport const x = label;\n",
      'shared/label.ts': "import { words } from '@/words';\nexport const label = words;\n",
      'worker/tsconfig.json': AT,
      'worker/src/words.ts': "export const words = 'worker';\n",
      'worker/src/index.ts': "import { label } from '../../shared/label';\nexport const w = label;\n",
    });
    const model = await analyze({ root });
    expect(imports(model)).not.toContain('file:shared/label.ts -> file:worker/src/words.ts');
  });

  it("still shows a file outside an app's include the declarations the app ships", async () => {
    const root = project({
      'web/package.json': json({ name: 'web' }),
      'web/tsconfig.json': TSCONFIG,
      'web/src/env.d.ts': "declare module 'build-info' {\n  export const version: string;\n}\n",
      'web/src/main.ts': "import { version } from 'build-info';\nexport const v = version;\n",
      'web/scripts/report.ts': "import { version } from 'build-info';\nexport const r = version;\n",
    });
    expect(issues(await analyze({ root }))).toEqual([]);
  });

  it('leaves an app its own files when a workspace package imports them', async () => {
    const root = project({
      'package.json': json({ private: true, workspaces: ['packages/*'] }),
      'packages/e2e/package.json': json({ name: 'e2e' }),
      'packages/e2e/tsconfig.json': json({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler' }, include: ['src'] }),
      'packages/e2e/src/run.ts': "import { x } from '../../../web/src/main';\nexport const y = x;\n",
      ...app('web'),
    });
    const model = await analyze({ root });
    expect(issues(model)).toEqual([]);
    expect(imports(model)).toContain('file:web/src/main.ts -> file:web/src/lib/hello.ts');
  });

  it("counts a referenced config in a sub folder as the app's own", async () => {
    const root = project({
      'web/tsconfig.json': json({ files: [], references: [{ path: './config/tsconfig.app.json' }] }),
      'web/config/tsconfig.app.json': paths({ '@/*': ['../src/*'] }, ['../src']),
      'web/cypress/tsconfig.json': json({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler' }, include: ['**/*.ts', '../src/**/*.ts'] }),
      'web/cypress/e2e.ts': "import { main } from '../src/main';\nexport const t = main;\n",
      'web/src/main.ts': "import { a } from '@/lib/a';\nexport const main = a;\n",
      'web/src/lib/a.ts': 'export const a = 1;\n',
    });
    const model = await analyze({ root });
    expect(issues(model)).toEqual([]);
    expect(imports(model)).toContain('file:web/src/main.ts -> file:web/src/lib/a.ts');
  });

  it('survives a "paths" entry with no targets', async () => {
    const root = project({
      ...app('one'),
      ...app('two', { 'two/tsconfig.json': json({ compilerOptions: { paths: { 'src/*': null, '@/*': [null] } }, include: ['src'] }) }),
    });
    const model = await analyze({ root });
    expect(imports(model)).toContain('file:one/src/main.ts -> file:one/src/lib/hello.ts');
    expect(model.diagnostics).toContainEqual({ level: 'warn', message: 'ignored "paths" entries without a target: src/*, @/*', file: 'two/tsconfig.json' });
  });

  it("does not let a referenced config in a parent folder take another app's files", async () => {
    const root = project({
      'apps/tsconfig.shared.json': json({ compilerOptions: { module: 'node16', moduleResolution: 'node16' }, include: ['.'] }),
      'apps/a/package.json': json({ name: 'a', type: 'module' }),
      'apps/a/tsconfig.json': json({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler' }, include: ['src'], references: [{ path: '../tsconfig.shared.json' }] }),
      'apps/a/src/main.ts': 'export const a = 1;\n',
      'apps/b/package.json': json({ name: 'b', type: 'module' }),
      'apps/b/tsconfig.json': json({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler' }, include: ['src'] }),
      'apps/b/src/util.ts': 'export const u = 1;\n',
      'apps/b/src/main.ts': "import { u } from './util';\nexport const b = u;\n",
    });
    expect(imports(await analyze({ root }))).toContain('file:apps/b/src/main.ts -> file:apps/b/src/util.ts');
  });

  it('leaves a referenced config outside the scanned folder out, without naming where it is', async () => {
    const root = project({
      ...app('one', {
        'one/tsconfig.json': json({ compilerOptions: { paths: { 'src/*': ['./src/*'] } }, include: ['src'], references: [{ path: '../../outside' }] }),
      }),
      '../outside/tsconfig.json': json({ extends: './missing.json', include: ['src'] }),
      '../outside/src/o.ts': 'export const o = 1;\n',
    });
    const model = await analyze({ root });
    expect(model.tsconfigs).toEqual(['one/tsconfig.json']);
    expect(JSON.stringify([model.diagnostics, model.entities])).not.toContain('outside');
  });

  it('keeps file names as they are on disk when a reference spells them otherwise', async () => {
    const root = project({
      ...app('one', {
        'one/tsconfig.json': json({ compilerOptions: { paths: { 'src/*': ['./src/*'] } }, include: ['src'], references: [{ path: '../Shared' }] }),
      }),
      'shared/tsconfig.json': json({ include: ['src'] }),
      'shared/src/util.ts': 'export const util = 1;\n',
    });
    // Elsewhere "../Shared" is simply a missing folder.
    const model = await analyze({ root });
    expect(model.entities.filter((e) => e.kind === 'file').map((e) => e.file)).toContain('shared/src/util.ts');
    expect(JSON.stringify([model.tsconfigs, model.entities])).not.toContain('Shared');
  });

  it('matches a fresh scan after an app gains or loses its tsconfig', async () => {
    const root = project({ ...app('one'), ...app('two') });
    const analyzer = new IncrementalAnalyzer({ root });
    await analyzer.init();
    const config = path.join(root, 'two', 'tsconfig.json');
    const touched = path.join(root, 'one', 'src', 'main.ts');
    const rescan = async (more: string) => {
      fs.appendFileSync(touched, `export const ${more} = 1;\n`);
      const { model } = await analyzer.update([touched]);
      const fresh = await analyze({ root });
      expect([issues(model!), imports(model!)]).toEqual([issues(fresh), imports(fresh)]);
    };
    fs.rmSync(config);
    await rescan('removed');
    fs.writeFileSync(config, TSCONFIG);
    await rescan('added');
    analyzer.dispose();
  });

  it('finds a newly created file that only another folder holds', async () => {
    const root = project({
      ...app('one', { 'one/src/uses.ts': "import { later } from '../../shared/later';\nexport const y = later;\n" }),
      'shared/other.ts': 'export const other = 1;\n',
    });
    const analyzer = new IncrementalAnalyzer({ root });
    await analyzer.init();
    const created = path.join(root, 'shared', 'later.ts');
    fs.writeFileSync(created, 'export const later = 7;\n');
    const { model } = await analyzer.update([created]);
    analyzer.dispose();
    expect(issues(model!)).toEqual([]);
    expect(imports(model!)).toContain('file:one/src/uses.ts -> file:shared/later.ts');
  });

  const DECLARES = "declare module 'build-info' {\n  export const version: string;\n}\n";
  /** A file outside every app, in a folder that lists its own packages. */
  const LOOSE = {
    'shared/package.json': json({ name: 'shared' }),
    'shared/report.ts': "import { version } from 'build-info';\nexport const r = version;\n",
  };

  it('gives a file outside every app the modules an app declares', async () => {
    const root = project({ ...app('web', { 'web/src/env.d.ts': DECLARES }), ...LOOSE });
    expect(issues(await analyze({ root }))).toEqual([]);
  });

  it('matches a fresh scan when a file no config lists appears inside an app', async () => {
    const root = project({ ...app('web', { 'web/src/env.d.ts': DECLARES }), ...LOOSE });
    const analyzer = new IncrementalAnalyzer({ root });
    await analyzer.init();
    const loose = path.join(root, 'web', 'vite.config.ts');
    const check = async () => {
      const { model } = await analyzer.update([loose]);
      const fresh = await analyze({ root });
      expect([issues(model!), imports(model!)]).toEqual([issues(fresh), imports(fresh)]);
    };
    fs.writeFileSync(loose, 'export default {};\n');
    await check();
    fs.rmSync(loose);
    await check();
    analyzer.dispose();
  });

  it('gives the same result after an edit as a fresh scan', async () => {
    const root = project({ ...app('one'), ...app('two') });
    const analyzer = new IncrementalAnalyzer({ root });
    await analyzer.init();
    const file = path.join(root, 'two', 'src', 'main.ts');
    fs.writeFileSync(file, "import { hello } from 'src/lib/hello';\nimport { gone } from 'src/lib/gone';\nexport const x = [hello, gone];\n");
    const { model } = await analyzer.update([file]);
    analyzer.dispose();
    const fresh = await analyze({ root });
    expect([issues(model!), imports(model!)]).toEqual([issues(fresh), imports(fresh)]);
    expect(issues(fresh)).toEqual(['unresolved-import two/src/main.ts src/lib/gone']);
  });

  /** An app with its own install of `@types/runner`; the type it declares tells the copies apart. */
  const withRunner = (dir: string, version = '1.0.0', types?: string[]) =>
    app(dir, {
      [`${dir}/tsconfig.json`]: json({
        compilerOptions: { types, paths: { 'src/*': ['./src/*'] }, module: 'esnext', moduleResolution: 'bundler', target: 'es2022' },
        include: ['src'],
      }),
      [`${dir}/src/run.ts`]: `${types ? '' : '/// <reference types="runner" />\n'}export const seen = runner;\n`,
      [`${dir}/node_modules/@types/runner/package.json`]: json({ name: '@types/runner', version, types: 'index.d.ts' }),
      [`${dir}/node_modules/@types/runner/index.d.ts`]: `declare const runner: '${dir}';\n`,
    });
  const seen = (m: Model, dir: string) => m.entities.find((e) => e.id === `sym:${dir}/src/run.ts#seen`)?.signature;

  it('reads one copy of a global type package for apps that each installed the same version', async () => {
    // Each copy costs about a second, so apps that are not type-checked take the first one found,
    // as TypeScript itself does with two installs of a version inside one project.
    const root = project({
      ...withRunner('a', '1.0.0', ['runner']),
      ...withRunner('b', '1.0.0', ['runner']),
      ...withRunner('c'),
      ...withRunner('d', '2.0.0', ['runner']),
    });
    const all = (m: Model) => ['a', 'b', 'c', 'd'].map((dir) => seen(m, dir));
    const one = ['const seen: "a"', 'const seen: "a"', 'const seen: "a"', 'const seen: "d"'];
    expect(all(await analyze({ root }))).toEqual(one);
    expect(all(await analyze({ root, typecheck: 'off' }))).toEqual(one);
    // Type checking reads each app's own files.
    expect(all(await analyze({ root, typecheck: 'on' }))).toEqual(['a', 'b', 'c', 'd'].map((dir) => `const seen: "${dir}"`));
  });

  describe('that are repositories of their own', () => {
    /** The same names on both sides, like in two copies of one project. Nothing lists these files. */
    const loose = (dir: string, git: string): Record<string, string> => ({
      [`${dir}/${git}`]: 'ref: refs/heads/main\n',
      [`${dir}/src/device.d.ts`]: 'interface Device {\n  id: number;\n}\n',
      [`${dir}/src/read.ts`]: 'export function read(device: Device): number {\n  return device.id;\n}\n',
    });
    const TWO = { ...loose('desk', '.git/HEAD'), ...loose('kiosk', '.git') };
    const references = (m: Model) => m.relations.filter((r) => r.kind === 'references').map((r) => `${r.from} -> ${r.to}`).sort();
    const OWN = ['desk', 'kiosk'].map((dir) => `sym:${dir}/src/read.ts#read -> sym:${dir}/src/device.d.ts#Device`);

    it('keep the global types of files no config lists to themselves', async () => {
      const root = project({ ...TWO, 'desk/web/tsconfig.json': TSCONFIG, 'desk/web/src/env.d.ts': 'interface FromTheApp {\n  a: 1;\n}\n', 'desk/tools/use.ts': 'export const a = (x: FromTheApp) => x.a;\n', 'kiosk/tools/use.ts': 'export const a = (x: FromTheApp) => x.a;\n' });
      const model = await analyze({ root });
      expect(references(model)).toEqual([...OWN, 'sym:desk/tools/use.ts#a -> sym:desk/web/src/env.d.ts#FromTheApp'].sort());
      expect(model.diagnostics.map((d) => d.message).filter((m) => m.includes('no tsconfig.json')).sort()).toEqual([
        '3 files in desk have no tsconfig.json: read with the usual settings',
        '3 files in kiosk have no tsconfig.json: read with the usual settings',
      ]);
    });

    /** Node's types, installed in `dir`; what `readFileSync` gives back tells the copies apart. */
    const node = (dir: string, version = '1.0.0') => ({
      [`${dir}/node_modules/@types/node/package.json`]: json({ name: '@types/node', version, types: 'index.d.ts' }),
      [`${dir}/node_modules/@types/node/index.d.ts`]: `declare module 'node:fs' {\n  export function readFileSync(path: string): '${dir}';\n}\ndeclare var process: { exit(code: number): '${dir}' };\n`,
    });
    const reads = (dir: string) => ({ [`${dir}/tools/copy.js`]: "import { readFileSync } from 'node:fs';\nexport const text = readFileSync('a');\nprocess.exit(0);\n" });
    const calls = (m: Model) => m.relations.filter((r) => r.kind === 'calls').map((r) => `${r.from} -> ${r.to}`).sort();
    const text = (m: Model, dir: string) => m.entities.find((e) => e.id === `sym:${dir}/tools/copy.js#text`)?.signature;

    it("know the modules of Node also where nobody installed anything, by another repository's copy", async () => {
      const root = project({ ...TWO, ...reads('desk'), ...reads('kiosk'), ...reads('till'), 'till/.git': 'gitdir: x\n', ...node('kiosk'), ...node('till', '2.0.0') });
      const model = await analyze({ root });
      expect(calls(model)).toEqual(['desk', 'kiosk', 'till'].flatMap((dir) => [`sym:${dir}/tools/copy.js#text -> ext:node:fs`, `file:${dir}/tools/copy.js -> ext:node`]).sort());
      // an installed one reads its own, the other the first by name
      expect(['desk', 'kiosk', 'till'].map((dir) => text(model, dir))).toEqual(['const text: "kiosk"', 'const text: "kiosk"', 'const text: "till"']);
      expect(references(model)).toEqual(expect.arrayContaining(OWN));
    });

    it('keep a file of theirs that another repository imports', async () => {
      const root = project({ ...TWO, 'desk/src/both.ts': "import { read } from '../../kiosk/src/read';\nexport const both = read;\n", 'top.ts': 'export const top = 1;\n' });
      const model = await analyze({ root });
      expect(references(model).filter((r) => r.includes('#Device'))).toEqual(OWN);
      expect(imports(model)).toEqual(['file:desk/src/both.ts -> file:kiosk/src/read.ts']);
    });

    it('come out the same after an edit as in a fresh scan', async () => {
      const root = project(TWO);
      const analyzer = new IncrementalAnalyzer({ root });
      await analyzer.init();
      writeTree(root, { 'kiosk/src/read.ts': 'export function read(device: Device): string {\n  return String(device.id);\n}\n', 'kiosk/src/more.ts': 'export const more = (d: Device) => d.id;\n' });
      const { model } = await analyzer.update(['read.ts', 'more.ts'].map((name) => path.join(root, 'kiosk', 'src', name)));
      analyzer.dispose();
      const fresh = await analyze({ root });
      expect(references(model!)).toEqual(references(fresh));
      expect(references(fresh)).toContain('sym:kiosk/src/more.ts#more -> sym:kiosk/src/device.d.ts#Device');
    });
  });

  it('says how far it is when there are many, without a line for each', async () => {
    const said: string[] = [];
    const scan = async (count: number) => {
      said.length = 0;
      await analyze({ root: project(Object.assign({}, ...Array.from({ length: count }, (_, i) => app(`app${String(i).padStart(2, '0')}`)))), typecheck: 'off', onProgress: (m) => said.push(m) });
      return said.filter((m) => /^buil(ding|t) /.test(m));
    };
    expect(await scan(2)).toEqual(['building 2 programs: app00/tsconfig.json, app01/tsconfig.json']);
    expect(await scan(21)).toEqual(['building 21 programs: app00/tsconfig.json, app01/tsconfig.json, app02/tsconfig.json and 18 more', 'built 10 of 21 programs', 'built 20 of 21 programs']);
  });

  it('asks the disk again on the next scan and on the next update', async () => {
    const root = project(app('one', { 'one/src/use.ts': "import { later } from './later';\nexport const y = later;\n" }));
    // The type says whether the build itself found the file.
    const y = (m: Model) => m.entities.find((e) => e.id === 'sym:one/src/use.ts#y')?.signature;
    const analyzer = new IncrementalAnalyzer({ root });
    await analyzer.init();
    expect(y(await analyze({ root }))).toBe('const y: any');
    writeTree(root, { 'one/src/later.ts': 'export const later = 1;\n' });
    const { model } = await analyzer.update([path.join(root, 'one', 'src', 'later.ts')]);
    analyzer.dispose();
    expect([y(model!), y(await analyze({ root }))]).toEqual(['const y: 1', 'const y: 1']);
  });
});
