import { describe, expect, it } from 'vitest';
import type { SearchHit } from '../../src/model/api';
import { joinHits } from './search';
import type { Hit } from './system/focus';

const part = (id: string, kind = 'service', title = id): Hit => ({ id, title, sub: `in ${id}`, kind });
const code = (id: string, kind = 'function'): SearchHit => ({ entity: { id, name: id, kind } as SearchHit['entity'], score: 1, context: `src/${id}` });
const parts = (n: number) => Array.from({ length: n }, (_, i) => part(`p${i}`));
const codes = (n: number) => Array.from({ length: n }, (_, i) => code(`c${i}`));
const ids = (found: ReturnType<typeof joinHits>) => found.map((f) => f.id);

describe('one search for parts and code', () => {
  it('has the parts first', () => {
    expect(ids(joinHits(parts(2), codes(2), 10))).toEqual(['p0', 'p1', 'c0', 'c1']);
  });

  it('gives parts at most half of the rows when there is code for the other half', () => {
    expect(ids(joinHits(parts(9), codes(9), 6))).toEqual(['p0', 'p1', 'p2', 'c0', 'c1', 'c2']);
    expect(ids(joinHits(parts(9), codes(1), 6))).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'c0']);
    expect(ids(joinHits(parts(1), codes(9), 6))).toEqual(['p0', 'c0', 'c1', 'c2', 'c3', 'c4']);
    expect(ids(joinHits(parts(9), codes(9), 5))).toEqual(['p0', 'p1', 'c0', 'c1', 'c2']);
  });

  it('is only code without parts, and only parts without code', () => {
    expect(ids(joinHits([], codes(2), 10))).toEqual(['c0', 'c1']);
    expect(ids(joinHits(parts(2), [], 10))).toEqual(['p0', 'p1']);
    expect(joinHits([], [], 10)).toEqual([]);
  });

  it('opens the page of a part, or picks it on the map when it has none', () => {
    const [fn, route, record, app] = joinHits([part('f', 'function'), part('r', 'endpoint'), part('o', 'object'), part('a', 'app')], [], 10);
    expect(fn).toEqual({ id: 'f', name: 'f', where: 'in f', icon: 'function', page: { kind: 'function', id: 'f' } });
    expect(route.page).toEqual({ kind: 'function', id: 'r' });
    expect(record.page).toEqual({ kind: 'fields', id: 'o' });
    expect(app).toMatchObject({ icon: 'app', page: { kind: 'system' }, pick: 'a' });
  });

  it('picks code on the code map', () => {
    expect(joinHits([], [code('x', 'file')], 10)[0]).toEqual({ id: 'x', name: 'x', where: 'src/x', icon: 'file', page: { kind: 'map' }, pick: 'x' });
  });

  it('has a function that is both a part and code twice, each as what it is', () => {
    const both = joinHits([part('twenty:function:a', 'function', 'total')], [code('sym:a.ts#total')], 10);
    expect(both.map((f) => f.page.kind)).toEqual(['function', 'map']);
  });

  it('has an icon for kinds it does not know', () => {
    const [a, b] = joinHits([part('a', 'made-up-by-a-pack')], [code('b', 'something-new')], 10);
    expect([a.icon, b.icon]).toEqual(['group', 'value']);
  });
});
