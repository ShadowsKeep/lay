import { describe, expect, it } from 'vitest';
import { normalizeSystemModel } from '../system/api';
import { buildIndex } from '../system/graph';
import { codePath, partPath } from './path';

const names = (steps: ReturnType<typeof codePath>) => steps.map((s) => s.text);

describe('the way to a piece of code', () => {
  it('is its folders, each under the one before', () => {
    const steps = codePath('sym:apps/shop/src/api/price.ts#total', ['file:apps/shop/src/api/price.ts', 'chunk:apps/shop/src/api', 'chunk:apps/shop/src', 'package:apps/shop', 'project:.']);
    expect(names(steps)).toEqual(['apps/shop', 'src', 'api', 'price.ts', 'total']);
    expect(steps[1].id).toBe('chunk:apps/shop/src');
    expect(steps[4].id).toBe('sym:apps/shop/src/api/price.ts#total');
  });
  it('names a member by itself, under what it is in', () => {
    expect(names(codePath('sym:a.ts#Cart.add', ['sym:a.ts#Cart', 'file:a.ts', 'project:.']))).toEqual(['a.ts', 'Cart', 'add']);
  });
  it('leaves out the project, and a folder that is the same as the one before', () => {
    expect(names(codePath('file:a.ts', ['chunk:.', 'package:.', 'project:.']))).toEqual(['a.ts']);
    expect(names(codePath('file:web/a.ts', ['chunk:web', 'package:web', 'project:.']))).toEqual(['web', 'a.ts']);
    expect(codePath('project:.', [])).toEqual([]);
  });
  it('is only the thing itself while its folders are not known', () => {
    expect(names(codePath('file:web/src/a.ts', undefined))).toEqual(['web/src/a.ts']);
    expect(names(codePath('external:preact', []))).toEqual(['preact']);
  });
});

describe('the way to a part', () => {
  const index = buildIndex(
    normalizeSystemModel({
      nodes: [
        { id: 'app', kind: 'app', name: 'Shipping', pack: 'twenty' },
        { id: 'group', kind: 'group', name: 'jobs', pack: 'twenty', parent: 'app' },
        { id: 'fn', kind: 'function', name: 'parcel-webhook', pack: 'twenty', parent: 'group' },
        { id: 'loop', kind: 'service', name: 'loop', pack: 'x', parent: 'loop' },
      ],
    }),
  );
  it('is what holds it', () => {
    expect(partPath('fn', index)).toEqual([{ text: 'Shipping', id: 'app' }, { text: 'jobs', id: 'group' }, { text: 'parcel-webhook', id: 'fn' }]);
  });
  it('ends, also for a part that is gone or that holds itself', () => {
    expect(partPath('loop', index).map((s) => s.text)).toEqual(['loop']);
    expect(partPath('twenty:function:gone', index)).toEqual([]);
    expect(partPath('fn', undefined)).toEqual([]);
  });
});
