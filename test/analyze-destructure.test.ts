/** A name taken out of a module or object by destructuring is the thing it was taken from. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IncrementalAnalyzer, analyze } from '../src/analyze/index.js';
import type { Model } from '../src/model/types.js';
import { makeProject, removeProjects } from './helpers/project.js';

let model: Model;

beforeAll(async () => {
  const root = makeProject({
    'package.json': '{ "name": "shop", "type": "module" }',
    'tsconfig.json': '{ "compilerOptions": { "module": "NodeNext", "moduleResolution": "NodeNext", "target": "ES2022", "strict": true }, "include": ["src"] }',
    'src/a.ts': [
      'export function price(): number { return 1; }',
      'export function tax(): number { return 2; }',
      'export const total = (): number => 3;',
      'export default function main(): number { return 4; }',
      'export class Cart { add(): void {} }',
    ].join('\n'),
    'src/b.ts': [
      "import * as ns from './a.js';",
      'export async function single() { const { price } = await import(\'./a.js\'); return price(); }',
      "export async function all() { const [{ tax }, { total }] = await Promise.all([import('./a.js'), import('./a.js')]); return tax() + total(); }",
      "export async function renamed() { const { price: cost } = await import('./a.js'); return cost(); }",
      "export async function then() { return import('./a.js').then(({ tax }) => tax()); }",
      "export async function fallback() { const { default: run } = await import('./a.js'); return run(); }",
      'export function fromNamespace() { const { total } = ns; return total(); }',
      "export async function passed() { const { price } = await import('./a.js'); return [1].map(price); }",
      'export async function method() { const { Cart } = ns; const { add } = new Cart(); add(); }',
      'export function own() { const { price } = { price: () => 0 }; return price(); }',
      "export async function rest() { const { price, ...others } = await import('./a.js'); return others; }",
      "export const { tax: levy } = await import('./a.js');",
      'export function usesLevy() { return levy(); }',
    ].join('\n'),
  });
  model = await analyze({ root });
}, 120_000);

afterAll(removeProjects);

/** "calls a.ts#price" for every link from a function of b.ts into a.ts. */
const links = (from: string): string[] =>
  model.relations
    .filter((r) => r.from === `sym:src/b.ts#${from}` && r.to.startsWith('sym:src/a.ts#'))
    .map((r) => `${r.kind} ${r.to.slice('sym:src/a.ts#'.length)}`)
    .sort();

describe('analyze(): destructured names', () => {
  it('links a call of a name taken from await import()', () => {
    expect(links('single')).toEqual(['calls price']);
  });

  it('links calls of names taken from Promise.all of imports', () => {
    expect(links('all')).toEqual(['calls tax', 'calls total']);
  });

  it('follows a renamed name to the export it was taken from', () => {
    expect(links('renamed')).toEqual(['calls price']);
  });

  it('links a call inside then(({ name }) => ...)', () => {
    expect(links('then')).toEqual(['calls tax']);
  });

  it('follows default', () => {
    expect(links('fallback')).toEqual(['calls main']);
  });

  it('links names taken from a namespace import', () => {
    expect(links('fromNamespace')).toEqual(['calls total']);
  });

  it('links a destructured name that is passed on rather than called', () => {
    expect(links('passed')).toEqual(['references price']);
  });

  it('links a method taken from an instance like a call on the instance', () => {
    expect(links('method')).toContain('calls Cart.add');
  });

  it('does not link a name taken from an object that only shares its spelling', () => {
    expect(links('own')).toEqual([]);
  });

  it('adds nothing for a name that is never used', () => {
    expect(links('rest')).toEqual([]);
  });

  it('keeps a module-level destructured constant as the thing that is called', () => {
    expect(model.relations.some((r) => r.id === 'calls|sym:src/b.ts#usesLevy|sym:src/b.ts#levy')).toBe(true);
  });
});

describe('analyze(): destructured names from a package', () => {
  it('links them the same way as member access, and no more', async () => {
    const root = makeProject({
      'package.json': '{ "name": "x", "type": "module", "dependencies": { "store": "1.0.0" } }',
      'tsconfig.json': '{ "compilerOptions": { "module": "NodeNext", "moduleResolution": "NodeNext", "strict": true }, "include": ["src"] }',
      'node_modules/store/package.json': '{ "name": "store", "version": "1.0.0", "type": "module", "types": "index.d.ts" }',
      'node_modules/store/index.d.ts': 'export declare function useQuery(): { data: number; refetch(): void };',
      'src/b.ts': [
        "import { useQuery } from 'store';",
        'export function member() { const q = useQuery(); q.refetch(); return q.data; }',
        'export function taken() { const { data, refetch } = useQuery(); refetch(); return data; }',
      ].join('\n'),
    });
    const found = await analyze({ root });
    const of = (name: string) => found.relations.filter((r) => r.from === `sym:src/b.ts#${name}`).map((r) => `${r.kind} ${r.to} x${r.evidence.length}`).sort();
    expect(of('member')).toEqual(['calls ext:store x2', 'references ext:store x1']);
    expect(of('taken')).toEqual(of('member'));
  }, 120_000);
});

// lib-a hands on lib-b's `x`: the link is to the package the project imported, however it imported it
describe('analyze(): a name a package re-exports', () => {
  let found: Model;

  beforeAll(async () => {
    const manifest = (name: string) => `{ "name": "${name}", "version": "1.0.0", "type": "module", "types": "index.d.ts" }`;
    const root = makeProject({
      'package.json': '{ "name": "z", "type": "module", "dependencies": { "lib-a": "1.0.0", "lib-b": "1.0.0" } }',
      'tsconfig.json': '{ "compilerOptions": { "module": "NodeNext", "moduleResolution": "NodeNext", "strict": true, "types": ["node"] }, "include": ["src"] }',
      'node_modules/lib-a/package.json': '{ "name": "lib-a", "version": "1.0.0", "type": "module", "types": "index.d.ts", "dependencies": { "lib-core": "1.0.0" } }',
      'node_modules/lib-a/index.d.ts': "export { x } from 'lib-b';\nexport * as core from 'lib-core';",
      'node_modules/lib-core/package.json': manifest('lib-core'),
      'node_modules/lib-core/index.d.ts': 'export declare function y(): void;',
      'node_modules/lib-b/package.json': manifest('lib-b'),
      'node_modules/lib-b/index.d.ts': 'export declare function x(): void;',
      'node_modules/@types/node/package.json': '{ "name": "@types/node", "version": "1.0.0", "types": "index.d.ts" }',
      'node_modules/@types/node/index.d.ts': "declare module 'node:fs/promises' { export function readFile(file: string): Promise<string>; }",
      'src/reexport.ts': "export { x } from 'lib-a';",
      'src/b.ts': [
        "import { x } from 'lib-a';",
        "import * as ns from 'lib-a';",
        'export function named() { x(); }',
        'export function namespace() { ns.x(); }',
        'export function fromNamespace() { const { x } = ns; x(); }',
        "export async function destructured() { const { x } = await import('lib-a'); x(); }",
        "export async function member() { const m = await import('lib-a'); m.x(); }",
        "export async function inline() { (await import('lib-a')).x(); }",
        "export async function then() { await import('lib-a').then(({ x }) => x()); }",
        "export async function thenMember() { await import('lib-a').then((m) => m.x()); }",
        "export async function all() { const [{ x }] = await Promise.all([import('lib-a')]); x(); }",
        "export async function barrel() { const { x } = await import('./reexport.js'); x(); }",
        "export async function nested() { const m = await import('lib-a'); m.core.y(); }",
        "export async function builtin() { const { readFile } = await import('node:fs/promises'); await readFile('a'); }",
      ].join('\n'),
    });
    found = await analyze({ root });
  }, 120_000);

  const packages = (from: string): string[] =>
    Array.from(new Set(found.relations.filter((r) => r.from === `sym:src/b.ts#${from}` && r.to.startsWith('ext:')).map((r) => r.to))).sort();

  it.each(['named', 'namespace', 'barrel'])('names the imported package: %s', (from) => {
    expect(packages(from)).toEqual(['ext:lib-a']);
  });

  it.each(['fromNamespace', 'destructured', 'member', 'inline', 'then', 'thenMember', 'all'])('names it for a module object too: %s', (from) => {
    expect(packages(from)).toEqual(['ext:lib-a']);
  });

  it('does not name a package the project never declared', () => {
    expect(packages('nested')).toEqual(['ext:lib-a']);
  });

  it('keeps the whole id of a built-in module', () => {
    expect(packages('builtin')).toEqual(['ext:node:fs']);
  });
});

describe('IncrementalAnalyzer: destructured names', () => {
  it('matches a fresh analyze() after the module they come from changes', async () => {
    const root = makeProject({
      'package.json': '{ "name": "y", "type": "module" }',
      'tsconfig.json': '{ "compilerOptions": { "module": "NodeNext", "moduleResolution": "NodeNext", "strict": true }, "include": ["src"] }',
      'src/a.ts': 'export function price(): number { return 1; }\n',
      'src/b.ts': "export async function buy() { const { price } = await import('./a.js'); return price(); }\n",
    });
    const comparable = (m: Model) => JSON.stringify({ ...m, generatedAt: '' });
    const a = path.join(root, 'src', 'a.ts');
    const incremental = new IncrementalAnalyzer({ root });
    try {
      const before = await incremental.init();
      expect(before.relations.some((r) => r.id === 'calls|sym:src/b.ts#buy|sym:src/a.ts#price')).toBe(true);
      fs.writeFileSync(a, 'export const other = 1;\nexport const price = (): number => 2;\n');
      const { model: after } = await incremental.update([a]);
      expect(comparable(after)).toBe(comparable(await analyze({ root })));
      expect(after.relations.find((r) => r.id === 'calls|sym:src/b.ts#buy|sym:src/a.ts#price')).toBeDefined();
    } finally {
      incremental.dispose();
    }
  }, 120_000);
});
