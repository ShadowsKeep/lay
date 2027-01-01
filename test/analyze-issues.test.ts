import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IncrementalAnalyzer, analyze } from '../src/analyze/index.js';
import type { Issue, Model } from '../src/model/types.js';
import { compareIssues } from '../src/model/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BROKEN = path.join(HERE, 'fixtures', 'broken-app');
const TMP_BASE = process.env.LAY_TEST_TMP ?? os.tmpdir();

const comparable = (m: Model) => JSON.stringify({ ...m, generatedAt: '' });

function writeTree(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
}

const tempDirs: string[] = [];
function tempProject(prefix: string, files: Record<string, string>): string {
  fs.mkdirSync(TMP_BASE, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TMP_BASE, prefix));
  tempDirs.push(dir);
  const root = path.join(dir, 'proj');
  writeTree(root, files);
  return root;
}

afterAll(() => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

// -------------------------------------------------------------------------------------------------
// The broken-app fixture: one deliberate broken link of every analyzer kind.
// -------------------------------------------------------------------------------------------------

const MAIN_TEXT_29 =
  'return [svc.nonexistent, multiply, secret, helper, thing, leftPad, chalkish, paint, readFileSync, libFn(), util, nothing, logo, platform];';

const EXPECTED_SYNTAX: Issue[] = [
  {
    id: 'missing-export|src/app/main.ts|file:src/app/main.ts|multiply|0',
    kind: 'missing-export',
    severity: 'error',
    message: "Module '../lib/math' has no exported member 'multiply'",
    file: 'src/app/main.ts',
    line: 1,
    col: 15,
    text: "import { add, multiply } from '../lib/math';",
    scope: 'file:src/app/main.ts',
    target: 'multiply',
    related: 'file:src/lib/math.ts',
    source: 'syntax',
  },
  {
    id: 'missing-export|src/app/main.ts|file:src/app/main.ts|secret|0',
    kind: 'missing-export',
    severity: 'error',
    message: "Module '../lib/math' declares 'secret' locally, but it is not exported",
    file: 'src/app/main.ts',
    line: 2,
    col: 10,
    text: "import { secret } from '../lib/math';",
    scope: 'file:src/app/main.ts',
    target: 'secret',
    related: 'file:src/lib/math.ts',
    source: 'syntax',
  },
  {
    id: 'unresolved-import|src/app/main.ts|file:src/app/main.ts|./helpers|0',
    kind: 'unresolved-import',
    severity: 'error',
    message: "Cannot find module './helpers'",
    file: 'src/app/main.ts',
    line: 3,
    col: 24,
    text: "import { helper } from './helpers';",
    scope: 'file:src/app/main.ts',
    target: './helpers',
    source: 'syntax',
  },
  {
    id: 'unresolved-import|src/app/main.ts|file:src/app/main.ts|~/nope/thing|0',
    kind: 'unresolved-import',
    severity: 'error',
    message: "Cannot find module '~/nope/thing'",
    file: 'src/app/main.ts',
    line: 4,
    col: 23,
    text: "import { thing } from '~/nope/thing';",
    scope: 'file:src/app/main.ts',
    target: '~/nope/thing',
    source: 'syntax',
  },
  {
    id: 'undeclared-dependency|src/app/main.ts|file:src/app/main.ts|chalkish|0',
    kind: 'undeclared-dependency',
    severity: 'warn',
    message: "Package 'chalkish' is imported but not declared in package.json",
    file: 'src/app/main.ts',
    line: 6,
    col: 22,
    text: "import chalkish from 'chalkish';",
    scope: 'file:src/app/main.ts',
    target: 'chalkish',
    related: 'ext:chalkish',
    source: 'syntax',
  },
  {
    id: 'unresolved-import|src/app/main.ts|file:src/app/main.ts|@broken/lib/missing|0',
    kind: 'unresolved-import',
    severity: 'error',
    message: "Cannot find module '@broken/lib/missing': workspace package '@broken/lib' has no such entry",
    file: 'src/app/main.ts',
    line: 12,
    col: 25,
    text: "import { nothing } from '@broken/lib/missing';",
    scope: 'file:src/app/main.ts',
    target: '@broken/lib/missing',
    related: 'package:packages/lib',
    source: 'syntax',
  },
  {
    id: 'unresolved-import|src/legacy/old.js|sym:src/legacy/old.js#gone|./gone|0',
    kind: 'unresolved-import',
    severity: 'error',
    message: "Cannot find module './gone'",
    file: 'src/legacy/old.js',
    line: 1,
    col: 22,
    text: "const gone = require('./gone');",
    scope: 'sym:src/legacy/old.js#gone',
    target: './gone',
    source: 'syntax',
  },
  {
    id: 'missing-export|src/lib/index.ts|file:src/lib/index.ts|subtract|0',
    kind: 'missing-export',
    severity: 'error',
    message: "Module './math' has no exported member 'subtract'",
    file: 'src/lib/index.ts',
    line: 2,
    col: 10,
    text: "export { subtract } from './math';",
    scope: 'file:src/lib/index.ts',
    target: 'subtract',
    related: 'file:src/lib/math.ts',
    source: 'syntax',
  },
];

const EXPECTED_TYPECHECK: Issue[] = [
  {
    id: 'unresolved-name|src/app/main.ts|sym:src/app/main.ts#run|notDefined|0',
    kind: 'unresolved-name',
    severity: 'error',
    message: "Cannot find name 'notDefined'. Did you mean 'undefined'?",
    file: 'src/app/main.ts',
    line: 18,
    col: 3,
    text: 'notDefined();',
    scope: 'sym:src/app/main.ts#run',
    target: 'notDefined',
    code: 2552,
    source: 'typecheck',
  },
  {
    id: 'missing-member|src/app/main.ts|sym:src/app/main.ts#run|svc.fetchUsr|0',
    kind: 'missing-member',
    severity: 'error',
    message: "Property 'fetchUsr' does not exist on type 'UserService'. Did you mean 'fetchUser'?",
    file: 'src/app/main.ts',
    line: 20,
    col: 7,
    text: "svc.fetchUsr('x');",
    scope: 'sym:src/app/main.ts#run',
    target: 'svc.fetchUsr',
    related: 'sym:src/models/user.ts#UserService',
    code: 2551,
    source: 'typecheck',
  },
  {
    id: 'call-mismatch|src/app/main.ts|sym:src/app/main.ts#run|add|0',
    kind: 'call-mismatch',
    severity: 'error',
    message: 'Expected 2 arguments, but got 1.',
    file: 'src/app/main.ts',
    line: 21,
    col: 10,
    text: "return add(1) + add(1, 'two');",
    scope: 'sym:src/app/main.ts#run',
    target: 'add',
    related: 'sym:src/lib/math.ts#add',
    code: 2554,
    source: 'typecheck',
  },
  {
    id: 'call-mismatch|src/app/main.ts|sym:src/app/main.ts#run|add|1',
    kind: 'call-mismatch',
    severity: 'warn',
    message: "Argument of type 'string' is not assignable to parameter of type 'number'.",
    file: 'src/app/main.ts',
    line: 21,
    col: 26,
    text: "return add(1) + add(1, 'two');",
    scope: 'sym:src/app/main.ts#run',
    target: 'add',
    related: 'sym:src/lib/math.ts#add',
    code: 2345,
    source: 'typecheck',
  },
  {
    id: 'call-mismatch|src/app/main.ts|file:src/app/main.ts|count|0',
    kind: 'call-mismatch',
    severity: 'error',
    message: 'This expression is not callable.',
    file: 'src/app/main.ts',
    line: 25,
    col: 1,
    text: 'count();',
    scope: 'file:src/app/main.ts',
    target: 'count',
    related: 'sym:src/app/main.ts#count',
    code: 2349,
    source: 'typecheck',
  },
  {
    id: 'missing-member|src/app/main.ts|sym:src/app/main.ts#more|svc.nonexistent|0',
    kind: 'missing-member',
    severity: 'error',
    message: "Property 'nonexistent' does not exist on type 'UserService'.",
    file: 'src/app/main.ts',
    line: 29,
    col: 15,
    text: MAIN_TEXT_29,
    scope: 'sym:src/app/main.ts#more',
    target: 'svc.nonexistent',
    related: 'sym:src/models/user.ts#UserService',
    code: 2339,
    source: 'typecheck',
  },
  {
    id: 'unresolved-name|src/app/screen.ts|sym:src/app/screen.ts#Screen.render|missingThing|0',
    kind: 'unresolved-name',
    severity: 'error',
    message: "Cannot find name 'missingThing'.",
    file: 'src/app/screen.ts',
    line: 3,
    col: 12,
    text: 'return missingThing;',
    scope: 'sym:src/app/screen.ts#Screen.render',
    target: 'missingThing',
    code: 2304,
    source: 'typecheck',
  },
];

describe('analyze(): broken links in the broken-app fixture', () => {
  let on: Model;
  let auto: Model;

  beforeAll(async () => {
    on = await analyze({ root: BROKEN, typecheck: 'on' });
    auto = await analyze({ root: BROKEN });
  });

  it("reports every syntax and typecheck issue exactly (typecheck: 'on')", () => {
    expect(on.issues).toEqual([...EXPECTED_SYNTAX, ...EXPECTED_TYPECHECK].sort(compareIssues));
    expect(on.typecheck).toEqual({ enabled: true, files: 10 });
    expect(on.dependenciesInstalled).toBe(false);
  });

  it('keeps issues sorted by compareIssues with unique ids', () => {
    expect([...on.issues].sort(compareIssues)).toEqual(on.issues);
    expect(new Set(on.issues.map((i) => i.id)).size).toBe(on.issues.length);
  });

  it("'auto' turns typecheck off without node_modules and keeps the syntax issues", () => {
    expect(auto.typecheck).toEqual({ enabled: false, reason: 'node_modules missing' });
    expect(auto.issues).toEqual(EXPECTED_SYNTAX);
  });

  it("'off' records why typecheck did not run", async () => {
    const off = await analyze({ root: BROKEN, typecheck: 'off' });
    expect(off.typecheck).toEqual({ enabled: false, reason: 'turned off' });
    expect(off.issues).toEqual(EXPECTED_SYNTAX);
  });

  it('does not flag assets, platform-suffixed modules, declared packages, @types-backed packages or builtins', () => {
    const targets = on.issues.map((i) => i.target);
    for (const t of ['./logo.png', '../lib/platform', 'left-pad-x', 'fake-typed', 'node:fs', '@broken/lib', '@broken/lib/utils']) {
      expect(targets).not.toContain(t);
    }
    // a package imported twice (bare + subpath) is reported once, at the first import site
    expect(on.issues.filter((i) => i.kind === 'undeclared-dependency')).toHaveLength(1);
  });

  it('resolves workspace packages to their source (file -> file), never to externals', () => {
    const imports = on.relations.filter((r) => r.kind === 'imports' && r.from === 'file:src/app/main.ts').map((r) => r.to);
    expect(imports).toContain('file:packages/lib/src/index.ts');
    expect(imports).toContain('file:packages/lib/src/utils.ts');
    expect(on.entities.some((e) => e.id === 'ext:@broken/lib')).toBe(false);
    expect(on.relations.some((r) => r.to === 'ext:@broken/lib')).toBe(false);
  });

  it('is deterministic', async () => {
    const again = await analyze({ root: BROKEN, typecheck: 'on' });
    expect(comparable(again)).toBe(comparable(on));
  });
});

// -------------------------------------------------------------------------------------------------
// Incremental: issues belong to their origin file; typecheck re-checks transitive importers.
// -------------------------------------------------------------------------------------------------

describe('IncrementalAnalyzer: issues stay equal to a fresh analyze()', () => {
  let root: string;
  let inc: IncrementalAnalyzer;
  const abs = (rel: string) => path.join(root, ...rel.split('/'));
  const write = (rel: string, text: string) => fs.writeFileSync(abs(rel), text);

  async function step(changed: string[]): Promise<Model> {
    const { model } = await inc.update(changed.map(abs));
    const fresh = await analyze({ root, typecheck: 'on' });
    expect(comparable(model)).toBe(comparable(fresh));
    return model;
  }

  beforeAll(async () => {
    root = tempProject('lay-issues-inc-', {
      'package.json': JSON.stringify({ name: 'inc-app', version: '1.0.0', private: true }, null, 2),
      'tsconfig.json': JSON.stringify(
        { compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, types: [] }, include: ['src/**/*.ts'] },
        null,
        2,
      ),
      'src/a.ts': 'export class Greeter {\n  greet(name: string): string {\n    return `hi ${name}`;\n  }\n\n  wave(): void {}\n}\n',
      'src/b.ts': "export { Greeter } from './a';\n",
      'src/c.ts': "import { Greeter } from './b';\n\nexport function hello(): string {\n  return new Greeter().greet('x');\n}\n",
      'src/util.ts': 'export function formatName(n: string): string {\n  return n.trim();\n}\n',
      'src/use.ts': "import { formatName } from './util';\n\nexport const shown = formatName(' a ');\n",
    });
    inc = new IncrementalAnalyzer({ root, typecheck: 'on' });
    const model = await inc.init();
    expect(model.issues).toEqual([]);
    expect(model.typecheck).toEqual({ enabled: true, files: 5 });
    expect(model.dependenciesInstalled).toBe(true);
  });

  afterAll(() => inc?.dispose());

  it('barrel: removing a method from a.ts surfaces missing-member in c.ts (through b.ts)', async () => {
    write('src/a.ts', 'export class Greeter {\n  wave(): void {}\n}\n');
    const model = await step(['src/a.ts']);
    expect(model.issues).toEqual([
      {
        id: 'missing-member|src/c.ts|sym:src/c.ts#hello|new Greeter().greet|0',
        kind: 'missing-member',
        severity: 'error',
        message: "Property 'greet' does not exist on type 'Greeter'.",
        file: 'src/c.ts',
        line: 4,
        col: 24,
        text: "return new Greeter().greet('x');",
        scope: 'sym:src/c.ts#hello',
        target: 'new Greeter().greet',
        related: 'sym:src/a.ts#Greeter',
        code: 2339,
        source: 'typecheck',
      },
    ]);
  });

  it('restoring the method clears the issue', async () => {
    write('src/a.ts', 'export class Greeter {\n  greet(name: string): string {\n    return `hi ${name}`;\n  }\n\n  wave(): void {}\n}\n');
    const model = await step(['src/a.ts']);
    expect(model.issues).toEqual([]);
  });

  it('breaking an import path adds unresolved-import; fixing it removes it', async () => {
    write('src/use.ts', "import { formatName } from './utill';\n\nexport const shown = formatName(' a ');\n");
    let model = await step(['src/use.ts']);
    expect(model.issues.map((i) => [i.kind, i.file, i.line, i.target])).toEqual([['unresolved-import', 'src/use.ts', 1, './utill']]);
    write('src/use.ts', "import { formatName } from './util';\n\nexport const shown = formatName(' a ');\n");
    model = await step(['src/use.ts']);
    expect(model.issues).toEqual([]);
  });

  it('renaming an exported function without updating the importer adds missing-export at the importer', async () => {
    write('src/util.ts', 'export function formatTitle(n: string): string {\n  return n.trim();\n}\n');
    const model = await step(['src/util.ts']);
    expect(model.issues).toEqual([
      {
        id: 'missing-export|src/use.ts|file:src/use.ts|formatName|0',
        kind: 'missing-export',
        severity: 'error',
        message: "Module './util' has no exported member 'formatName'",
        file: 'src/use.ts',
        line: 1,
        col: 10,
        text: "import { formatName } from './util';",
        scope: 'file:src/use.ts',
        target: 'formatName',
        related: 'file:src/util.ts',
        source: 'syntax',
      },
    ]);
  });
});

// -------------------------------------------------------------------------------------------------
// Contract clarifications: Expo special files, external naming, tool version.
// -------------------------------------------------------------------------------------------------

describe('Expo Router special files', () => {
  it('+html / +native-intent are entries, +not-found is a route, *+api is an "(api)" route', async () => {
    const root = tempProject('lay-expo-', {
      'package.json': JSON.stringify({ name: 'expo-app', version: '1.0.0', dependencies: { 'expo-router': '1.0.0' } }, null, 2),
      'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'react-jsx', strict: true, types: [] }, include: ['app/**/*.ts', 'app/**/*.tsx'] }, null, 2),
      'app/index.tsx': 'export default function Home() {\n  return null;\n}\n',
      'app/+html.tsx': 'export default function Root() {\n  return null;\n}\n',
      'app/+native-intent.ts': 'export function redirectSystemPath(p: string): string {\n  return p;\n}\n',
      'app/+not-found.tsx': 'export default function NotFound() {\n  return null;\n}\n',
      'app/api/hello+api.ts': 'export function GET(): Response {\n  return new Response("ok");\n}\n',
      'app/api/index+api.ts': 'export function GET(): Response {\n  return new Response("ok");\n}\n',
    });
    const model = await analyze({ root });
    const files = model.entities
      .filter((e) => e.kind === 'file')
      .map((e) => [e.file, e.route ?? null, (e.tags ?? []).filter((t) => t === 'route' || t === 'entry')]);
    expect(files).toEqual([
      ['app/+html.tsx', null, ['entry']],
      ['app/+native-intent.ts', null, ['entry']],
      ['app/+not-found.tsx', '/+not-found', ['route']],
      ['app/api/hello+api.ts', '/api/hello (api)', ['route']],
      ['app/api/index+api.ts', '/api (api)', ['route']],
      ['app/index.tsx', '/', ['route']],
    ]);
    expect(model.issues.filter((i) => i.kind === 'orphan-file')).toEqual([]);
  });
});

describe('externals are named after the bare import specifier', () => {
  it('a re-exporting package keeps the imported name (ext:@tanstack/react-query, not query-core)', async () => {
    const root = tempProject('lay-ext-', {
      'package.json': JSON.stringify({ name: 'ext-app', version: '1.0.0', dependencies: { '@tanstack/react-query': '5.0.0' } }, null, 2),
      'tsconfig.json': JSON.stringify(
        { compilerOptions: { module: 'ESNext', moduleResolution: 'bundler', strict: true, types: [] }, include: ['src/**/*.ts'] },
        null,
        2,
      ),
      'node_modules/@tanstack/react-query/package.json': JSON.stringify({ name: '@tanstack/react-query', version: '5.0.0', types: 'index.d.ts' }),
      'node_modules/@tanstack/react-query/index.d.ts': "export * from '@tanstack/query-core';\nexport declare function useQuery(key: string): unknown;\n",
      'node_modules/@tanstack/query-core/package.json': JSON.stringify({ name: '@tanstack/query-core', version: '5.0.0', types: 'index.d.ts' }),
      'node_modules/@tanstack/query-core/index.d.ts': 'export declare class QueryClient {\n  clear(): void;\n}\n',
      'src/client.ts':
        "import { QueryClient, useQuery } from '@tanstack/react-query';\n\nexport const client = new QueryClient();\n\nexport function load(): unknown {\n  client.clear();\n  return useQuery('k');\n}\n",
    });
    const model = await analyze({ root });
    expect(model.dependenciesInstalled).toBe(true);
    const ext = model.entities.filter((e) => e.kind === 'external').map((e) => e.id);
    expect(ext).toEqual(['ext:@tanstack/react-query']);
    const toExt = model.relations.filter((r) => r.to.startsWith('ext:')).map((r) => `${r.kind}|${r.from}|${r.to}`);
    expect(toExt).toContain('imports|file:src/client.ts|ext:@tanstack/react-query');
    expect(toExt).toContain('calls|sym:src/client.ts#load|ext:@tanstack/react-query');
    expect(toExt.some((r) => r.includes('query-core'))).toBe(false);
    expect(model.issues).toEqual([]);
  });
});

describe('imports that end in a question for the bundler', () => {
  it('mean the file in front of it', async () => {
    const root = tempProject('lay-query-', {
      'package.json': JSON.stringify({ name: 'query-app', version: '1.0.0' }, null, 2),
      'tsconfig.json': JSON.stringify({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler', target: 'es2022', paths: { '@/*': ['./src/*'] } }, include: ['src'] }),
      'src/styles.css': 'a {}\n',
      'src/work.ts': 'export const work = 1;\n',
      'src/main.ts': [
        "import styles from './styles.css?url';",
        "import again from '@/styles.css?inline';",
        "import Work from './work?worker';",
        "import Same from '@/work.ts?worker&inline';",
        "import gone from './gone.css?url';",
        'export const all = [styles, again, Work, Same, gone];',
        '',
      ].join('\n'),
    });
    const model = await analyze({ root });
    expect(model.issues.filter((i) => i.severity === 'error').map((i) => `${i.kind} ${i.target}`)).toEqual(['unresolved-import ./gone.css?url']);
    expect(model.relations.filter((r) => r.kind === 'imports').map((r) => [r.to, r.evidence.map((e) => e.line)])).toEqual([['file:src/work.ts', [3, 4]]]);
  });
});

describe('default excludes', () => {
  it('skips agent worktrees, tool caches and generated sites', async () => {
    const root = tempProject('lay-excl-', {
      'package.json': JSON.stringify({ name: 'excl-app', version: '1.0.0' }, null, 2),
      'src/a.ts': 'export const a = 1;\n',
      '.worktrees/feature/src/a.ts': 'export const a = 2;\n',
      'worktrees/feature/src/a.ts': 'export const a = 3;\n',
      '.claude/hooks/h.ts': 'export const h = 1;\n',
      'tmp/scratch.ts': 'export const t = 1;\n',
      '.cache/c.ts': 'export const c = 1;\n',
      'storybook-static/s.js': 'export const s = 1;\n',
      '.docusaurus/d.js': 'export const d = 1;\n',
    });
    const model = await analyze({ root });
    expect(model.entities.filter((e) => e.kind === 'file').map((e) => e.file)).toEqual(['src/a.ts']);
  });
});

describe("IncrementalAnalyzer without typecheck ('off'): syntax issues stay equal to a fresh analyze()", () => {
  let root: string;
  let inc: IncrementalAnalyzer;
  const abs = (rel: string) => path.join(root, ...rel.split('/'));
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
    fs.writeFileSync(abs(rel), text);
  };

  async function step(changed: string[]): Promise<Model> {
    const { model } = await inc.update(changed.map(abs));
    const fresh = await analyze({ root, typecheck: 'off' });
    expect(comparable(model)).toBe(comparable(fresh));
    return model;
  }

  beforeAll(async () => {
    root = tempProject('lay-issues-off-', {
      'package.json': JSON.stringify({ name: 'off-app', version: '1.0.0', private: true }, null, 2),
      'tsconfig.json': JSON.stringify(
        {
          compilerOptions: { module: 'ESNext', moduleResolution: 'bundler', strict: true, types: [], paths: { '~/*': ['./src/*'] } },
          include: ['src/**/*.ts'],
        },
        null,
        2,
      ),
      'src/a.ts': 'export function foo(): number {\n  return 1;\n}\n\nexport const bar = 2;\n',
      'src/b.ts': "export * from './a';\n",
      'src/c.ts': "import { foo } from './b';\n\nexport const v = foo();\n",
      'src/d.ts': "import { thing } from '~/nope/thing';\n\nexport const w = thing;\n",
    });
    inc = new IncrementalAnalyzer({ root, typecheck: 'off' });
    const model = await inc.init();
    expect(model.issues.map((i) => [i.kind, i.file, i.target])).toEqual([['unresolved-import', 'src/d.ts', '~/nope/thing']]);
  });

  afterAll(() => inc?.dispose());

  it('export * barrel: removing foo from a.ts adds missing-export in c.ts', async () => {
    write('src/a.ts', 'export const bar = 2;\n');
    const model = await step(['src/a.ts']);
    expect(model.issues.map((i) => [i.kind, i.file, i.target, i.related ?? null])).toEqual([
      ['missing-export', 'src/c.ts', 'foo', 'file:src/b.ts'],
      ['unresolved-import', 'src/d.ts', '~/nope/thing', null],
    ]);
  });

  it('adding the file a path alias points at resolves the import without touching the importer', async () => {
    write('src/nope/thing.ts', 'export const thing = 3;\n');
    const model = await step(['src/nope/thing.ts']);
    expect(model.issues.map((i) => [i.kind, i.file, i.target])).toEqual([['missing-export', 'src/c.ts', 'foo']]);
  });
});

// -------------------------------------------------------------------------------------------------
// Workspace packages without node_modules: declaration files, and `paths` entries that point at nothing.
// -------------------------------------------------------------------------------------------------

describe('workspace imports without installed packages', () => {
  const pkg = (json: object) => JSON.stringify(json, null, 2);
  const APP = 'packages/app/src/index.ts';
  let root: string;
  let inc: IncrementalAnalyzer;
  let model: Model;
  const linked = (m: Model = model) => m.relations.filter((r) => r.kind === 'imports' && r.from === `file:${APP}`).map((r) => r.to);
  const reported = (spec: string) => model.issues.filter((i) => i.target === spec).map((i) => i.message);

  beforeAll(async () => {
    root = tempProject('lay-ws-imports-', {
      'package.json': pkg({ name: 'ws-root', private: true, workspaces: ['packages/*'] }),
      'packages/types/package.json': pkg({ name: '@demo/types', private: true }),
      'packages/types/Calendar.d.ts': 'export interface Calendar {\n  id: string;\n}\n',
      'packages/types/folder/index.d.ts': 'export interface Folder {\n  id: string;\n}\n',
      'packages/types/Both.ts': 'export const both = 1;\n',
      'packages/types/Both.d.ts': 'export declare const both: number;\n',
      // Build output lies beside the source, which only `main` leads to.
      'packages/built/package.json': pkg({ name: '@demo/built', private: true, types: './dist/index.d.ts', main: './dist/main.js' }),
      'packages/built/dist/index.d.ts': 'export declare const built: number;\n',
      'packages/built/src/main.ts': 'export const built = 1;\n',
      'packages/db/package.json': pkg({ name: '@demo/db', private: true, exports: { './client': './client.ts', './chosen': './chosen.ts', './enums': './built/enums.ts' } }),
      'packages/db/client.ts': 'export const client = 1;\n',
      'packages/db/chosen.ts': 'export const chosen = 1;\n',
      'packages/db/other.ts': 'export const chosen = 2;\n',
      'packages/app/package.json': pkg({ name: '@demo/app', private: true, dependencies: { '@demo/types': '*', '@demo/built': '*', '@demo/db': '*' } }),
      'packages/app/tsconfig.json': pkg({
        compilerOptions: {
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          types: [],
          baseUrl: '.',
          paths: {
            '@demo/db/client': ['../db/generated/client'],
            '@demo/db/gone': ['../db/generated/gone'],
            '@demo/db/enums': ['../db/generated/enums'],
            '@demo/db/chosen': ['../db/other'],
          },
        },
        include: ['src'],
      }),
      [APP]: [
        "import type { Calendar } from '@demo/types/Calendar';",
        "import type { Folder } from '@demo/types/folder';",
        "import { both } from '@demo/types/Both';",
        "import { built } from '@demo/built';",
        "import { client } from '@demo/db/client';",
        "import { gone } from '@demo/db/gone';",
        "import { Kind } from '@demo/db/enums';",
        "import { chosen } from '@demo/db/chosen';",
        '',
        'export const use = (c: Calendar, f: Folder) => [c, f, both, built, client, gone, Kind, chosen];',
        '',
      ].join('\n'),
    });
    inc = new IncrementalAnalyzer({ root, typecheck: 'off' });
    model = await inc.init();
  });

  afterAll(() => inc?.dispose());

  it('links a declaration file, which is all that a types package has', () => {
    expect(reported('@demo/types/Calendar')).toEqual([]);
    expect(reported('@demo/types/folder')).toEqual([]);
    expect(linked()).toContain('file:packages/types/Calendar.d.ts');
    expect(linked()).toContain('file:packages/types/folder/index.d.ts');
  });

  it('looks in the workspace when a paths entry points at nothing', () => {
    expect(reported('@demo/db/client')).toEqual([]);
    expect(linked()).toContain('file:packages/db/client.ts');
  });

  it('says nothing about a paths entry whose subpath the package declares but has not built', () => {
    expect(reported('@demo/db/enums')).toEqual([]);
  });

  it('still reports a paths entry that the package cannot answer either', () => {
    expect(reported('@demo/db/gone')).toEqual(["Cannot find module '@demo/db/gone'"]);
  });

  it('keeps the source before a declaration, and a paths target that is there before the package', () => {
    expect(linked()).toContain('file:packages/types/Both.ts');
    expect(linked()).not.toContain('file:packages/types/Both.d.ts');
    expect(linked()).toContain('file:packages/built/src/main.ts');
    expect(linked()).toContain('file:packages/db/other.ts');
    expect(linked()).not.toContain('file:packages/db/chosen.ts');
  });

  it('moves the link to the paths target once that file is made, as a fresh read does', async () => {
    writeTree(root, { 'packages/db/generated/client.ts': 'export const client = 3;\n' });
    const { model: updated } = await inc.update([path.join(root, 'packages', 'db', 'generated', 'client.ts')]);
    expect(comparable(updated)).toBe(comparable(await analyze({ root, typecheck: 'off' })));
    expect(linked(updated)).toContain('file:packages/db/generated/client.ts');
    expect(linked(updated)).not.toContain('file:packages/db/client.ts');
  });
});
