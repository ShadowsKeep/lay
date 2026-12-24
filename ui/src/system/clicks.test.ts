import { describe, expect, it } from 'vitest';
import type { SystemNode } from '../../../src/system/types';
import { opens } from './clicks';

const node = (kind: string, id = `x:${kind}`) => ({ id, kind, name: id, pack: 'x' }) as SystemNode;

describe('a double click on a box', () => {
  it('opens the page of a function or a route, and the fields of a record', () => {
    expect(opens(node('function'))).toEqual({ page: { kind: 'function', id: 'x:function' } });
    expect(opens(node('endpoint'))).toEqual({ page: { kind: 'function', id: 'x:endpoint' } });
    expect(opens(node('object'))).toEqual({ page: { kind: 'fields', id: 'x:object' } });
  });

  it('goes one step deeper where the map has one', () => {
    const go = { level: 'unit', id: 'x:app' } as const;
    expect(opens(node('app'), { go })).toEqual({ place: go });
    expect(opens(node('datastore'), { go: { level: 'item', id: 'x:datastore' } })).toEqual({ place: { level: 'item', id: 'x:datastore' } });
    // the page of a function wins over the place around it
    expect(opens(node('function'), { go: { level: 'item', id: 'x:function' } })).toMatchObject({ page: { kind: 'function' } });
  });

  it('opens a folded list, and a box that holds others', () => {
    expect(opens(node('more'), { more: 'apps' })).toEqual({ unfold: 'apps' });
    expect(opens(node('group'), { list: ['a', 'b'], title: '2 timers' })).toEqual({ list: { title: '2 timers', ids: ['a', 'b'] } });
    expect(opens(node('app'), undefined, true)).toEqual({ fold: 'x:app' });
    expect(opens(node('object'), undefined, true)).toEqual({ fold: 'x:object' });
  });

  it('does nothing on a box that has nothing more to show', () => {
    expect(opens(node('external'))).toBeUndefined();
    expect(opens(node('note'), {})).toBeUndefined();
  });
});
