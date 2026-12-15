/**
 * The big-map limit: the map draws at most `maxNodes` parts, broken parts first, and says how many it left out.
 * Without a limit nothing changes.
 */
import { describe, expect, it } from 'vitest';
import type { Entity, Model, Relation } from '../src/model/types.js';
import { ModelIndex, aggregate, edgeDetail } from '../src/query/index.js';
import { parseAggregateRequest } from '../src/server/index.js';
import { ext, fileId } from './helpers/sample-model.js';

const FILES = 60;
const path = (i: number): string => `src/f${String(i).padStart(3, '0')}.ts`;
const evidence = (file: string) => [{ file, line: 1, col: 1, text: 'import x' }];

/** One chunk of 60 files; each file imports the next; every 5th file also imports "react"; the last-but-one file is broken. */
function bigModel(): Model {
  const entities: Entity[] = [
    { id: 'project:.', kind: 'project', name: 'big' },
    { id: 'chunk:src', kind: 'chunk', name: 'src', parent: 'project:.', file: 'src' },
    { id: ext('react'), kind: 'external', name: 'react' },
  ];
  const relations: Relation[] = [];
  const rel = (kind: Relation['kind'], from: string, to: string, file: string): void => {
    relations.push({ id: `${kind}|${from}|${to}`, kind, from, to, evidence: evidence(file) });
  };
  for (let i = 0; i < FILES; i++) {
    entities.push({ id: fileId(path(i)), kind: 'file', name: `f${i}.ts`, parent: 'chunk:src', file: path(i), loc: 10 });
    if (i + 1 < FILES) rel('imports', fileId(path(i)), fileId(path(i + 1)), path(i));
    if (i % 5 === 0) rel('imports', fileId(path(i)), ext('react'), path(i));
  }
  return {
    version: 1,
    tool: { name: 'lay', version: 'test' },
    root: '/x',
    rootName: 'big',
    generatedAt: '2026-01-01T00:00:00.000Z',
    tsconfigs: [],
    entities,
    relations,
    diagnostics: [],
    issues: [
      {
        id: 'unresolved-import|src/f058.ts|file:src/f058.ts|./gone|0',
        kind: 'unresolved-import',
        severity: 'error',
        message: "Cannot find module './gone'",
        file: path(58),
        line: 1,
        col: 1,
        text: "import './gone'",
        scope: fileId(path(58)),
        target: './gone',
        source: 'syntax',
      },
    ],
    typecheck: { enabled: false },
    dependenciesInstalled: true,
  } as unknown as Model;
}

const ix = new ModelIndex(bigModel());
const own = (g: ReturnType<typeof aggregate>) => g.nodes.filter((n) => n.kind !== 'external');

describe('the map limit', () => {
  it('draws everything when there is no limit, and says nothing is left out', () => {
    const g = aggregate(ix, { expanded: ['chunk:src'] });
    expect(own(g)).toHaveLength(1 + FILES);
    expect(g.hidden).toBeUndefined();
    expect(g.nodes.every((n) => n.hiddenChildren === undefined)).toBe(true);
    expect(aggregate(ix, { expanded: ['chunk:src'], maxNodes: 0 })).toEqual(g);
  });

  it('draws at most maxNodes parts, keeps the broken part, and counts what it left out', () => {
    const g = aggregate(ix, { expanded: ['chunk:src'], maxNodes: 10 });
    expect(own(g)).toHaveLength(10);
    expect(g.hidden).toBe(1 + FILES - 10);
    expect(g.nodes.find((n) => n.id === fileId(path(58)))?.issues).toBeDefined(); // late in the list, drawn anyway
    expect(g.nodes.find((n) => n.id === 'chunk:src')?.hiddenChildren).toBe(FILES - 9);
  });

  it('draws the shallow parts before the deep ones', () => {
    // the chunk itself takes the one place there is; nothing of the file level fits
    const g = aggregate(ix, { expanded: ['chunk:src'], maxNodes: 1 });
    expect(own(g).map((n) => n.id)).toEqual(['chunk:src']);
    expect(g.nodes.find((n) => n.id === 'chunk:src')?.hiddenChildren).toBe(FILES);
  });

  it('leaves out the links to the parts it does not draw, so every link has both ends', () => {
    const g = aggregate(ix, { expanded: ['chunk:src'], maxNodes: 10, externals: true });
    const drawn = new Set(g.nodes.map((n) => n.id));
    expect(g.edges.length).toBeGreaterThan(0);
    for (const e of g.edges) {
      expect(drawn.has(e.from)).toBe(true);
      expect(drawn.has(e.to)).toBe(true);
    }
    // a link between two parts that are not drawn is not lifted onto their container
    expect(g.edges.some((e) => e.from === 'chunk:src' || e.to === 'chunk:src')).toBe(false);
  });

  it('shows the same relations behind a link as the link says it has, under the same limit', () => {
    const req = { expanded: ['chunk:src'], maxNodes: 12, externals: true };
    const g = aggregate(ix, req);
    for (const e of g.edges) {
      expect(edgeDetail(ix, e.from, e.to, req).total).toBe(e.weight);
    }
  });

  it('keeps the most used packages first, and always some of them', () => {
    const many = bigModel();
    for (let p = 0; p < 40; p++) {
      many.entities.push({ id: ext(`pkg${p}`), kind: 'external', name: `pkg${p}` });
      many.relations.push({ id: `imports|${fileId(path(0))}|${ext(`pkg${p}`)}`, kind: 'imports', from: fileId(path(0)), to: ext(`pkg${p}`), evidence: evidence(path(0)) });
    }
    // "react" is used by 12 files: the most used of all
    const g = aggregate(new ModelIndex(many), { expanded: ['chunk:src'], maxNodes: 5, externals: true });
    const packages = g.nodes.filter((n) => n.kind === 'external' && !n.synthetic).map((n) => n.name);
    expect(packages.length).toBeGreaterThan(0);
    expect(packages.length).toBeLessThanOrEqual(20);
    expect(packages).toContain('react');
    expect(g.hidden).toBeGreaterThan(0);
    const drawn = new Set(g.nodes.map((n) => n.id));
    for (const e of g.edges) expect(drawn.has(e.from) && drawn.has(e.to)).toBe(true);
  });
});

describe('maxNodes in a request', () => {
  it('is read as a whole number of 0 or more', () => {
    expect(parseAggregateRequest({ expanded: [], maxNodes: 300 }).maxNodes).toBe(300);
    expect(parseAggregateRequest({ expanded: [], maxNodes: 0 }).maxNodes).toBe(0);
    expect(parseAggregateRequest({ expanded: [] }).maxNodes).toBeUndefined();
    for (const bad of [-1, 2.5, '10', true]) {
      expect(() => parseAggregateRequest({ expanded: [], maxNodes: bad })).toThrow(/maxNodes/);
    }
  });
});
