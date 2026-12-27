/**
 * A folder whose programs do not fit in memory together: lay reads one at a time and lets it go. What it finds is the
 * same, whichever way it read.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { type AnalyzeOptions, analyze } from '../src/analyze/index.js';
import { Programs, SourceFileCache, discoverPrograms } from '../src/analyze/program.js';
import { AWKWARD, at, comparable, folder, oneByOne, together } from './one-at-a-time.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

describe('Programs', () => {
  const programs = (holdMb: number) => {
    const root = folder().replace(/\\/g, '/');
    const { specs } = discoverPrograms(root, undefined, []);
    return { programs: new Programs(specs, new SourceFileCache(), holdMb), count: specs.length };
  };

  it('holds no more than one when they do not fit', () => {
    const { programs: set, count } = programs(0);
    expect(count).toBe(4);
    for (let i = 0; i < count; i++) {
      set.at(i);
      expect(set.held).toEqual([i]);
    }
    expect(set.at(0).getSourceFiles().some((sf) => sf.fileName.endsWith('one/src/index.ts'))).toBe(true);
    expect(set.held).toEqual([0]);
    expect(set.letGo).toBe(true);
  });

  it('holds them all when they fit, and builds none twice', () => {
    const { programs: set, count } = programs(Number.POSITIVE_INFINITY);
    const first = Array.from({ length: count }, (_, i) => set.at(i));
    expect(set.held).toEqual(first.map((_, i) => i));
    expect(first.map((p, i) => set.at(i) === p)).toEqual(first.map(() => true));
    expect(set.letGo).toBe(false);
  });

  it('lets the files go with the program that read them', () => {
    const root = folder().replace(/\\/g, '/');
    const cache = new SourceFileCache();
    const set = new Programs(discoverPrograms(root, undefined, []).specs, cache, 0);
    set.at(0);
    set.at(1);
    const names = new Set(set.at(1).getSourceFiles().map((sf) => sf.fileName.toLowerCase()));
    expect(cache.names().filter((name) => !names.has(name.toLowerCase()))).toEqual([]);
  });
});

describe('a folder read one program at a time', () => {
  for (const typecheck of ['off', 'auto', 'on'] as const) {
    it(`gives the same map as one held in memory (typecheck ${typecheck})`, async () => {
      const root = folder();
      const held = await together({ root, typecheck });
      expect(comparable(await oneByOne({ root, typecheck }))).toBe(comparable(held));
      // the folder has to be worth comparing
      expect(held.entities.filter((e) => e.kind === 'file')).toHaveLength(9);
      expect(held.relations.some((r) => r.from === 'sym:two/src/name.ts#build' && r.to === 'sym:one/src/index.ts#One'), 'one app uses a class of another').toBe(true);
      expect(held.relations.some((r) => r.from === 'file:one/src/index.ts' && r.to === 'file:two/src/name.ts'), 'and the other way round').toBe(true);
      expect(held.issues.some((i) => i.kind === 'unresolved-import')).toBe(true);
      expect(held.issues.some((i) => i.kind === 'missing-export')).toBe(true);
      expect(held.issues.some((i) => i.source === 'typecheck')).toBe(typecheck !== 'off');
    });
  }

  it('gives the same map of apps that nothing holds together', async () => {
    const { 'package.json': _, ...apart } = AWKWARD;
    const root = folder(apart);
    expect(comparable(await oneByOne({ root }))).toBe(comparable(await together({ root })));
  });

  it.each(['broken-app', 'sample-app', 'system-ripple', 'system-twenty'])('gives the same map of the example %s', async (name) => {
    const options: AnalyzeOptions = { root: path.join(HERE, 'fixtures', name), typecheck: 'on' };
    expect(comparable(await oneByOne(options))).toBe(comparable(await together(options)));
  });

  it('says so once, and says nothing when everything fits', async () => {
    const root = folder();
    const told = async (holdMb: number) => {
      const lines: string[] = [];
      await analyze({ root, holdMb, onProgress: (m) => lines.push(m) });
      return lines.filter((m) => m.includes('one at a time'));
    };
    expect(await told(0)).toEqual(['the programs of this folder do not fit in memory together: reading them one at a time']);
    expect(await told(Number.POSITIVE_INFINITY)).toEqual([]);
  });

  it('leaves out a file that goes away while the others are read', async () => {
    const root = folder();
    const lost = at(root, 'one/src/uses.ts');
    const model = await analyze({
      root,
      holdMb: 0,
      onProgress: (m) => {
        if (m.startsWith('programs built')) fs.rmSync(lost, { force: true });
      },
    });
    const files = model.entities.filter((e) => e.kind === 'file').map((e) => e.file);
    expect(files).not.toContain('one/src/uses.ts');
    expect(files).toContain('three/src/main.ts');
  });
});
