import { describe, expect, it } from 'vitest';
import { RELATION_KINDS, STRUCTURE_KINDS, SYMBOL_KINDS, compareEvidence, compareStrings, relationId } from '../src/model/types.js';
import type { Model } from '../src/model/types.js';
import { sampleModel, sampleModelChanged, sampleSources } from './helpers/sample-model.js';

function checkInvariants(model: Model, variant: 'base' | 'changed'): void {
  const src = sampleSources(variant);
  const ids = model.entities.map((e) => e.id);
  expect([...ids].sort(compareStrings)).toEqual(ids);
  expect(new Set(ids).size).toBe(ids.length);
  const relIds = model.relations.map((r) => r.id);
  expect([...relIds].sort(compareStrings)).toEqual(relIds);
  expect(new Set(relIds).size).toBe(relIds.length);

  const byId = new Map(model.entities.map((e) => [e.id, e]));
  for (const e of model.entities) {
    if (e.parent !== undefined) expect(byId.has(e.parent), `${e.id} parent ${e.parent}`).toBe(true);
    if (e.kind === 'external') expect(e.parent).toBeUndefined();
    if (e.tags) expect([...e.tags].sort(compareStrings)).toEqual(e.tags);
    if (e.kind === 'file') expect(src[e.file!].length).toBe(e.loc);
  }
  // Structure loc = sum of file loc underneath.
  for (const s of model.entities.filter((e) => e.kind === 'chunk' || e.kind === 'package' || e.kind === 'project')) {
    const sum = model.entities
      .filter((f) => f.kind === 'file')
      .filter((f) => {
        let cur = f.parent;
        while (cur) {
          if (cur === s.id) return true;
          cur = byId.get(cur)?.parent;
        }
        return false;
      })
      .reduce((n, f) => n + (f.loc ?? 0), 0);
    expect(s.loc, s.id).toBe(sum);
  }

  for (const r of model.relations) {
    expect(r.id).toBe(relationId(r.kind, r.from, r.to));
    expect(byId.has(r.from), r.from).toBe(true);
    expect(byId.has(r.to), r.to).toBe(true);
    expect(r.from).not.toBe(r.to);
    expect(r.evidence.length).toBeGreaterThan(0);
    expect([...r.evidence].sort(compareEvidence)).toEqual(r.evidence);
    const fromFile = byId.get(r.from)!.file!;
    for (const ev of r.evidence) {
      expect(ev.file).toBe(fromFile);
      const line = src[ev.file][ev.line - 1];
      expect(line, `${ev.file}:${ev.line}`).toBeDefined();
      expect(ev.text).toBe(line.trim());
      expect(ev.col).toBeGreaterThanOrEqual(1);
      expect(ev.col).toBeLessThanOrEqual(line.length);
    }
  }
}

describe('sample model helper', () => {
  it('base model satisfies substrate invariants', () => {
    checkInvariants(sampleModel(), 'base');
  });

  it('changed model satisfies substrate invariants', () => {
    checkInvariants(sampleModelChanged(), 'changed');
  });

  it('covers every entity kind and relation kind', () => {
    const m = sampleModel();
    const kinds = new Set(m.entities.map((e) => e.kind));
    for (const k of [...STRUCTURE_KINDS, ...SYMBOL_KINDS, 'external' as const]) expect(kinds.has(k), k).toBe(true);
    const rk = new Set(m.relations.map((r) => r.kind));
    for (const k of RELATION_KINDS) expect(rk.has(k), k).toBe(true);
    expect(m.entities.filter((e) => e.kind === 'file')).toHaveLength(10);
    expect(m.entities.find((e) => e.id === 'chunk:src/ui/components')?.name).toBe('ui/components');
    expect(m.entities.find((e) => e.id === 'file:test/users.test.ts')?.tags).toEqual(['test']);
  });

  it('returns fresh, independent objects', () => {
    const a = sampleModel();
    const b = sampleModel();
    expect(a).not.toBe(b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    a.entities.length = 0;
    a.relations[0].evidence.length = 0;
    expect(sampleModel().entities.length).toBe(b.entities.length);
    expect(sampleModel().relations[0].evidence.length).toBeGreaterThan(0);
  });
});
