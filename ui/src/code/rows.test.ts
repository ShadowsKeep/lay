import { describe, expect, it } from 'vitest';
import type { Cycle, EntitySummary, FlowNode } from '../../../src/model/api';
import { callRows, contentsText, cycleRows, flowFacts, linksText, linkTitle, sitesOf } from './rows';

const one = (name: string): EntitySummary => ({ id: `sym:a.ts#${name}`, kind: 'function', name, file: 'a.ts', line: 1 });
const step = (name: string, children: FlowNode[] = [], extra: Partial<FlowNode> = {}): FlowNode => ({
  entity: one(name),
  via: { relationId: `r ${name}`, kind: 'calls', evidence: [{ file: 'a.ts', line: 3, col: 1, text: `${name}()` }] },
  children,
  ...extra,
});
const root: FlowNode = { entity: one('main'), children: [step('one', [step('two', [], { cycle: true })]), step('three', [], { truncated: true })] };

describe('the tree of calls', () => {
  it('is one row for each, with how deep it is', () => {
    expect(callRows(root, new Set()).map((r) => [r.node.entity.name, r.depth, r.open])).toEqual([
      ['main', 0, true],
      ['one', 1, true],
      ['two', 2, undefined],
      ['three', 1, undefined],
    ]);
  });
  it('leaves out what is in a folded one: the same function elsewhere stays open', () => {
    const rows = callRows(root, new Set(['0/0']));
    expect(rows.map((r) => [r.node.entity.name, r.open])).toEqual([['main', true], ['one', false], ['three', undefined]]);
  });
  it('counts what is in it', () => {
    expect(flowFacts(root)).toEqual({ found: 3, again: 1, more: 1 });
  });
});

const file = (name: string): EntitySummary => ({ id: `file:src/${name}`, kind: 'file', name, file: `src/${name}` });
const cycles: Cycle[] = [
  { files: [file('a.ts'), file('b.ts')], loop: ['imports|file:src/a.ts|file:src/b.ts', 'imports|file:src/b.ts|file:src/a.ts'] },
  { files: [file('c.ts'), file('d.ts')], loop: ['imports|file:src/c.ts|file:src/d.ts', 'imports|file:src/d.ts|file:src/c.ts'] },
] as Cycle[];

describe('the import cycles', () => {
  it('are a row for each, and under it who imports whom', () => {
    const rows = cycleRows(cycles, '', new Set());
    expect(rows.map((r) => ('step' in r ? `${r.step.from.name} > ${r.step.to.name}` : `${r.number}: ${r.files}`))).toEqual(['1: 2', 'a.ts > b.ts', 'b.ts > a.ts', '2: 2', 'c.ts > d.ts', 'd.ts > c.ts']);
  });
  it('keep their number when only some are shown, and can be folded', () => {
    expect(cycleRows(cycles, 'D.TS', new Set()).map((r) => 'number' in r && r.number)).toEqual([2, false, false]);
    expect(cycleRows(cycles, '', new Set([1]))).toHaveLength(4);
  });
});

it('places in the code: those without a file are left out', () => {
  expect(sitesOf([{ file: 'a.ts', line: 2, col: 1 }, { line: 3 }])).toEqual([{ file: 'a.ts', line: 2, col: 1 }]);
  expect(sitesOf(undefined)).toEqual([]);
});

describe('words', () => {
  it('for how much of what, without what there is none of', () => {
    expect(contentsText({ function: 2, class: 1, file: 1200, chunk: 1, enum: 0 })).toBe('1 folder, 1,200 files, 2 functions, 1 class');
    expect(contentsText({})).toBe('');
    expect(linksText({ calls: 12, imports: 1, renders: 0 })).toBe('1 import, 12 calls');
  });
  it('for the links of one thing, from its side', () => {
    expect(linkTitle('calls', 'out')).toBe('Calls');
    expect(linkTitle('calls', 'in')).toBe('Called by');
    expect(linkTitle('imports', 'in')).toBe('Imported by');
  });
});
