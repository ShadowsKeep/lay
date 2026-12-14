import { describe, expect, it } from 'vitest';
import type { Model } from '../src/model/types.js';
import {
  ModelIndex,
  aggregate,
  cycles,
  edgeDetail,
  entityDetail,
  findPaths,
  flow,
  issues,
  meta,
  search,
  summarize,
  table,
  tree,
} from '../src/query/index.js';
import { P, sampleModel, sym } from './helpers/sample-model.js';
import { shuffled, syntheticModel } from './helpers/synthetic-model.js';

function projections(ix: ModelIndex, ids: { a: string; b: string; chunk: string; file: string }): unknown[] {
  return [
    meta(ix, { revision: 1, watching: false, hasDiff: false }),
    issues(ix, { limit: 100000 }),
    issues(ix, { severity: ['error'], scope: ids.chunk, q: 'a' }),
    tree(ix),
    tree(ix, ids.chunk),
    search(ix, 'use', { limit: 200 }),
    search(ix, 'sU', { limit: 200 }),
    entityDetail(ix, ids.a),
    aggregate(ix, { expanded: [] }),
    aggregate(ix, { expanded: [ids.chunk], externals: true, hideTests: true }),
    flow(ix, { id: ids.a, direction: 'out', depth: 3 }),
    flow(ix, { id: ids.b, direction: 'in', depth: 2 }),
    findPaths(ix, ids.a, ids.b),
    summarize(ix, 'project:.'),
    summarize(ix, ids.chunk),
    summarize(ix, ids.file),
    table(ix, { kind: 'symbol', sort: 'fanIn', limit: 500 }),
    table(ix, { sort: 'name', limit: 500 }),
    cycles(ix),
  ];
}

function reordered(model: Model, seed: number): Model {
  return { ...model, entities: shuffled(model.entities, seed), relations: shuffled(model.relations, seed + 1) };
}

/** Shared CI runners are several times slower than a dev machine; the budget scales, the check stays. */
// test files run in parallel, so these wall-clock limits have to be generous
const SLOW = 4;

describe('determinism', () => {
  it('sample model: projections are identical regardless of input order', () => {
    const model = sampleModel();
    const ids = { a: sym(P.INDEX, 'main'), b: sym(P.USERS, 'User'), chunk: 'chunk:src', file: `file:${P.USERS}` };
    const expected = JSON.stringify(projections(new ModelIndex(model), ids));
    for (const seed of [1, 2, 3]) {
      expect(JSON.stringify(projections(new ModelIndex(reordered(model, seed)), ids))).toBe(expected);
    }
  });

  it('synthetic model: projections are identical regardless of input order', () => {
    const model = syntheticModel({ topChunks: 2, subChunks: 3, filesPerChunk: 6 });
    const syms = model.entities.filter((e) => e.kind === 'function');
    const ids = { a: syms[0].id, b: syms[syms.length - 1].id, chunk: 'chunk:pkg0', file: model.entities.find((e) => e.kind === 'file')!.id };
    const expected = JSON.stringify(projections(new ModelIndex(model), ids));
    expect(JSON.stringify(projections(new ModelIndex(reordered(model, 11)), ids))).toBe(expected);
  });
});

describe('performance (~5k entities, ~30k relations)', () => {
  const model = syntheticModel();
  const time = <T>(fn: () => T): { ms: number; value: T } => {
    const t0 = performance.now();
    const value = fn();
    return { ms: performance.now() - t0, value };
  };

  it('has the intended size', () => {
    expect(model.entities.length).toBeGreaterThan(4500);
    expect(model.entities.length).toBeLessThan(6000);
    expect(model.relations.length).toBeGreaterThan(25000);
  });

  it('builds the index and answers aggregate/summary well under 200 ms', () => {
    const built = time(() => new ModelIndex(model));
    expect(built.ms).toBeLessThan(1500 * SLOW);
    const ix = built.value;
    const chunks = model.entities.filter((e) => e.kind === 'chunk').map((e) => e.id);
    const results: Record<string, number> = { index: built.ms };
    const run = (name: string, fn: () => unknown): void => {
      results[name] = time(fn).ms;
    };
    run('aggregate (cold)', () => aggregate(ix, { expanded: [] }));
    run('aggregate (all chunks expanded, externals)', () => aggregate(ix, { expanded: chunks, externals: true }));
    run('aggregate (hideTests)', () => aggregate(ix, { expanded: chunks.slice(0, 5), hideTests: true }));
    run('summarize project', () => summarize(ix, 'project:.'));
    run('summarize chunk', () => summarize(ix, chunks[3]));
    run('search', () => search(ix, 'sU', { limit: 100 }));
    run('table', () => table(ix, { kind: 'symbol', sort: 'fanIn', limit: 200 }));
    run('cycles', () => cycles(ix));
    const sample = model.entities.find((e) => e.kind === 'function')!.id;
    run('entityDetail', () => entityDetail(ix, sample));
    run('flow', () => flow(ix, { id: sample, direction: 'out', depth: 4 }));
    run('findPaths', () => findPaths(ix, sample, model.entities.filter((e) => e.kind === 'hook').at(-1)!.id));
    run('edgeDetail', () => edgeDetail(ix, chunks[0], chunks[1], {}));
    run('issues (all)', () => issues(ix, { limit: 100000 }));
    run('issues (scoped, filtered)', () => issues(ix, { severity: ['error', 'warn'], scope: chunks[2], q: 'x' }));
    for (const [name, ms] of Object.entries(results)) {
      if (name !== 'index') expect(ms, `${name} took ${ms.toFixed(1)} ms`).toBeLessThan(200 * SLOW);
    }
    // eslint-disable-next-line no-console
    console.log(Object.entries(results).map(([k, v]) => `${k}: ${v.toFixed(1)} ms`).join('\n'));
  });
});
