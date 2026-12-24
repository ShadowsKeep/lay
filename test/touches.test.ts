import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyze } from '../src/analyze/index.js';
import { main } from '../src/cli.js';
import { ModelIndex } from '../src/query/index.js';
import { loadModel } from '../src/store/index.js';
import { defaultOutDir } from '../src/store/outdir.js';
import { loadSystem } from '../src/system/persist.js';
import { SystemSession } from '../src/system/session.js';
import type { SystemScanner } from '../src/system/threaded.js';
import { collectTouches, fileTouches } from '../src/system/touches.js';
import type { SystemLink, SystemModel, SystemNode } from '../src/system/types.js';

let dir: string;
let ix: ModelIndex;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'lay-touches-'));
  writeFileSync(path.join(dir, 'a.ts'), "import { save } from './b.js';\nexport function run() { save(); }\n");
  writeFileSync(path.join(dir, 'b.ts'), 'export function save() {}\n');
  ix = new ModelIndex(await analyze({ root: dir }));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const of = (file: string, system?: SystemModel, direction: 'in' | 'out' | 'both' = 'both') =>
  collectTouches(ix, system, { entity: ix.require(`file:${file}`) }, { direction, depth: 1 });

const node = (id: string, file: string): SystemNode => ({ id, kind: 'module', name: id, pack: 'test', entity: `file:${file}`, file }) as unknown as SystemNode;
const link = (from: string, to: string, evidenceFile: string): SystemLink =>
  ({ id: `http|${from}|${to}`, kind: 'http', from, to, pack: 'test', confidence: 'exact', evidence: [{ file: evidenceFile, line: 1 }] }) as unknown as SystemLink;

describe('collectTouches', () => {
  it('rolls the relations of a file and its symbols up, each way', () => {
    expect(of('a.ts').code.filter((c) => c.direction === 'out').map((c) => c.entity?.file)).toContain('b.ts');
    expect(of('a.ts').code.flatMap((c) => c.kinds)).toEqual(expect.arrayContaining(['imports', 'calls']));
    expect(of('b.ts').code.length).toBeGreaterThan(0);
    expect(of('b.ts').code.every((c) => c.direction === 'in' && c.entity?.file === 'a.ts')).toBe(true);
    expect(of('a.ts').links).toEqual([]);
  });

  it('counts an outside service calling a route declared here as using the file', () => {
    const outside = { id: 'ext', kind: 'external', name: 'ext', pack: 'test' } as unknown as SystemNode;
    const route = { id: 'route', kind: 'endpoint', name: 'POST /hook', pack: 'test' } as unknown as SystemNode;
    // neither end is this file's node: the route is only declared on a line of it
    const system = { nodes: [outside, route], links: [link('ext', 'route', 'a.ts')] } as unknown as SystemModel;
    expect(of('a.ts', system).links.map((l) => l.side)).toEqual(['usedBy']);
    expect(fileTouches(ix, system, 'ready', 'a.ts')!.usedBy.map((g) => g.key)).toContain('ext');
  });

  it('answers for a file only the System model knows, such as a PHP one', () => {
    const route = { id: 'route', kind: 'endpoint', name: 'GET /orders', pack: 'test', file: 'routes/web.php' } as unknown as SystemNode;
    const table = { id: 'orders', kind: 'object', name: 'orders', pack: 'test' } as unknown as SystemNode;
    const system = { nodes: [route, table], links: [link('route', 'orders', 'routes/web.php')] } as unknown as SystemModel;
    const r = fileTouches(ix, system, 'ready', 'routes/web.php')!;
    expect(r.uses.map((g) => g.name)).toEqual(['orders']);
    expect(r.ancestors).toEqual([]);
    expect(fileTouches(ix, system, 'ready', 'routes/none.php')).toBeUndefined();
    // it cannot be ruled out until the System scan is done
    expect(fileTouches(ix, undefined, 'pending', 'routes/web.php')).toMatchObject({ system: 'pending', usesTotal: 0 });
  });

  it('says which side a link is on by its ends, not by where its evidence is', () => {
    const system = {
      nodes: [node('na', 'a.ts'), node('nb', 'b.ts')],
      // nb calls na, and one line that shows it is in a.ts
      links: [link('nb', 'na', 'a.ts'), link('na', 'nb', 'a.ts')],
    } as unknown as SystemModel;
    expect(of('a.ts', system).links.map((l) => [l.link.from, l.side])).toEqual([
      ['nb', 'usedBy'],
      ['na', 'uses'],
    ]);
  });
});

describe('fileTouches', () => {
  let demo: string;
  let index: ModelIndex;
  let system: SystemModel;

  beforeAll(async () => {
    demo = mkdtempSync(path.join(os.tmpdir(), 'lay-touches-demo-'));
    cpSync(fileURLToPath(new URL('../examples/system-demo', import.meta.url)), demo, { recursive: true });
    expect(await main(['scan', demo])).toBe(0);
    index = new ModelIndex((await loadModel(defaultOutDir(demo)))!);
    system = (await loadSystem(defaultOutDir(demo)))!;
  }, 60_000);

  afterAll(() => rmSync(demo, { recursive: true, force: true }));

  it('holds code and System links, each link on the side collectTouches gives it', () => {
    const file = 'website/src/checkout.ts';
    const r = fileTouches(index, system, 'ready', file)!;
    expect(r.file).toBe(file);
    expect(r.uses.some((g) => /stripe/i.test(g.name))).toBe(true);
    expect(r.usesTotal).toBe(r.uses.length);
    expect(r.issueTotal).toBeGreaterThan(0);
    expect(r.ancestors.length).toBeGreaterThan(0);
    const found = collectTouches(index, system, { entity: index.require(`file:${file}`) }, { direction: 'both', depth: 1 });
    const sided = found.links.filter((l) => l.side !== 'inside');
    expect(sided.length).toBeGreaterThan(0);
    for (const { link, side } of sided) {
      const groups = side === 'uses' ? r.uses : r.usedBy;
      expect(groups.map((g) => g.key)).toContain(side === 'uses' ? link.to : link.from);
    }
  });

  it('says what state the System model is in, and knows nothing of a file that is not in the scan', () => {
    expect(fileTouches(index, undefined, 'pending', 'website/src/checkout.ts')!.system).toBe('pending');
    expect(fileTouches(index, system, 'ready', 'no/such.ts')).toBeUndefined();
  });

  it('makes one row per other file and cuts each side at 100, counting them all', async () => {
    const many = mkdtempSync(path.join(os.tmpdir(), 'lay-touches-many-'));
    writeFileSync(path.join(many, 't.ts'), 'export function t() {}\n');
    for (let i = 0; i < 101; i++) writeFileSync(path.join(many, `u${i}.ts`), "import { t } from './t.js';\nexport function a() { t(); }\nexport function b() { t(); }\n");
    const r = fileTouches(new ModelIndex(await analyze({ root: many })), undefined, 'ready', 't.ts')!;
    rmSync(many, { recursive: true, force: true });
    expect(r.usedByTotal).toBe(101);
    expect(r.usedBy).toHaveLength(100);
    const group = r.usedBy.find((g) => g.name === 'u0.ts')!;
    expect(group.key).toBe('file:u0.ts');
    expect(group.items.map((i) => i.name)).toEqual(expect.arrayContaining(['a', 'b']));
    expect(group.relation.split(',')).toEqual(expect.arrayContaining(['imports', 'calls']));
    expect(group.at!.file).toBe('u0.ts');
  }, 60_000);
});

describe('SystemSession.peek', () => {
  it('never waits, is pending while a scan is queued or running, and keeps the last model', async () => {
    const outDir = path.join(dir, '.peek');
    const fake = { nodes: [], links: [], issues: [], packs: [], generatedAt: '' } as unknown as SystemModel;
    let next: 'answer' | 'hang' | 'fail' = 'answer';
    const scanner: SystemScanner = {
      scan: () => (next === 'answer' ? Promise.resolve(fake) : next === 'fail' ? Promise.reject(new Error('boom')) : new Promise<SystemModel>(() => {})),
      dispose: () => {},
    };
    const model = await analyze({ root: dir });
    const session = new SystemSession({ root: dir, outDir, log: () => {}, scanner });
    expect(session.peek()).toEqual({ state: 'pending' });
    await session.refresh(model);
    expect(session.peek()).toEqual({ model: fake, state: 'ready' });
    next = 'fail';
    await session.refresh(model);
    expect(session.peek()).toEqual({ model: fake, state: 'failed', failed: 'boom' });
    next = 'hang';
    void session.refresh(model);
    expect(session.peek()).toEqual({ model: fake, state: 'pending' }); // queued
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(session.peek()).toEqual({ model: fake, state: 'pending' }); // running
  });
});
