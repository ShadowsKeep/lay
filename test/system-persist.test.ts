import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSystem, saveSystem, systemPath } from '../src/system/persist.js';
import { SYSTEM_VERSION, type SystemModel } from '../src/system/types.js';

const at = { file: 'a.ts', line: 1, col: 1, text: 'fetch(url)' };
const model = {
  version: SYSTEM_VERSION,
  generatedAt: '2026-12-24T12:00:00.000Z',
  root: '/shop',
  rootName: 'shop',
  packs: [{ name: 'http', source: 'builtin', applied: true, nodes: 2, links: 1, issues: 1 }],
  nodes: [
    { id: 'a', kind: 'service', name: 'a', pack: 'http' },
    { id: 'b', kind: 'external', name: 'b', pack: 'http' },
  ],
  links: [{ id: 'http|a|b', kind: 'http', from: 'a', to: 'b', pack: 'http', evidence: [at], confidence: 'declared' }],
  issues: [{ id: 'http/unknown|a.ts|b|0', kind: 'http/unknown', pack: 'http', severity: 'warn', message: 'no such endpoint', ...at }],
  styles: { nodes: {}, links: {} },
} as unknown as SystemModel;

describe('the saved parts', () => {
  let dir: string;
  beforeAll(async () => void (dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lay-parts-'))));
  afterAll(() => fsp.rm(dir, { recursive: true, force: true }));
  const read = async (change: Record<string, unknown>) => {
    await fsp.writeFile(systemPath(dir), JSON.stringify({ ...model, ...change }));
    return loadSystem(dir);
  };

  it('come back as they were saved', async () => {
    await saveSystem(dir, model);
    expect(await loadSystem(dir)).toEqual(model);
  });

  // one bad row would make every page that lists them fail, until the parts have been read again
  it.each([
    ['packs', null],
    ['packs', {}],
    ['nodes', null],
    ['nodes', { id: 'a', kind: 'service' }],
    ['nodes', 'a'],
    ['links', null],
    ['links', { id: 'x', kind: 'http', from: 'a', to: 'b' }],
    ['links', { id: 'x', kind: 'http', from: 'a', evidence: [at] }],
    ['issues', null],
    ['issues', { id: 'x' }],
  ])('are left out when a row of %s is %j', async (list, bad) => {
    expect(await read({ [list]: [...(model[list as 'nodes'] as unknown[]), bad] })).toBeUndefined();
  });

  it('are left out without the names of their kinds', async () => {
    expect(await read({ styles: null })).toBeUndefined();
  });
});
