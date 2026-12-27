/** The folder of the tests that read programs one at a time, and the two ways to read it. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll } from 'vitest';
import { type AnalyzeOptions, analyze } from '../src/analyze/index.js';
import type { Model } from '../src/model/types.js';

const TMP_BASE = process.env.LAY_TEST_TMP ?? os.tmpdir();
const tempDirs: string[] = [];

afterAll(() => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

const json = (v: unknown) => JSON.stringify(v);
export const comparable = (m: Model) => JSON.stringify({ ...m, generatedAt: '' });
export const at = (root: string, rel: string) => path.join(root, ...rel.split('/'));

export function write(root: string, files: Record<string, string>): string[] {
  return Object.entries(files).map(([rel, text]) => {
    fs.mkdirSync(path.dirname(at(root, rel)), { recursive: true });
    fs.writeFileSync(at(root, rel), text);
    return at(root, rel);
  });
}

const tsconfig = (extra: object = {}) =>
  json({ compilerOptions: { paths: { 'src/*': ['./src/*'] }, module: 'esnext', moduleResolution: 'bundler', target: 'es2022', strict: true, ...extra }, include: ['src'] });

/** Three apps that use each other's code in both directions, files no config lists, and faults of every kind. */
export const AWKWARD: Record<string, string> = {
  'package.json': json({ name: 'all', private: true, workspaces: ['one', 'two', 'three'] }),
  'one/package.json': json({ name: '@all/one', version: '1.0.0', main: 'src/index.ts' }),
  'one/tsconfig.json': tsconfig(),
  'one/src/index.ts': "export { twoName } from '../../two/src/name';\nexport class One {\n  size = 1;\n  grow(by: number): number { return this.size + by; }\n}\nexport const made = new One();\n",
  // listed by nobody, inside an app's folder, and reached by an import
  'one/tools/near.ts': "import { made } from 'src/index';\nexport const near = made.grow(1);\n",
  'one/src/uses.ts': "import { near } from '../tools/near';\nimport { shared } from '../../shared/outside';\nimport { gone } from './not-there';\nexport function uses() { return [near, shared(2), gone]; }\n",
  'two/package.json': json({ name: '@all/two', version: '1.0.0', main: 'src/name.ts' }),
  'two/tsconfig.json': tsconfig({ jsx: 'preserve' }),
  'two/src/name.ts': "import { One } from '../../one/src/index';\nexport const twoName = 'two';\nexport function build(): One { return new One(); }\nexport const inferred = { one: build(), twice: [build(), build()] };\n",
  'two/src/faults.tsx': "import { build, missing } from './name';\nimport thing from 'nobody-installed-this';\nexport const Shown = () => <b>{build().grow('x')}{build().shrink()}{missing}{thing}</b>;\n",
  'three/package.json': json({ name: '@all/three', version: '1.0.0' }),
  'three/tsconfig.json': tsconfig(),
  'three/src/main.ts': "import { inferred } from '@all/two';\nimport { uses } from '../../one/src/uses';\nexport const all = { ...inferred, used: uses() };\n",
  // no config, and outside every app
  'shared/outside.ts': "import { made } from '../one/src/index';\nexport function shared(n: number) { return made.grow(n); }\n",
  'scripts/run.js': "const { twoName } = require('../two/src/name');\nmodule.exports = { run() { return twoName; } };\n",
  'types/global.d.ts': 'declare function everywhere(): string;\n',
};

export function folder(files: Record<string, string> = AWKWARD): string {
  fs.mkdirSync(TMP_BASE, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'lay-one-'));
  tempDirs.push(dir);
  const root = path.join(dir, 'all');
  write(root, files);
  return root;
}

export const together = (options: AnalyzeOptions) => analyze({ ...options, holdMb: Number.POSITIVE_INFINITY });
export const oneByOne = (options: AnalyzeOptions) => analyze({ ...options, holdMb: 0 });
