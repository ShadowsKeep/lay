import { describe, expect, it } from 'vitest';
import type { SystemModel } from '../../../src/system/types';
import { SystemApiError, normalizeSystemModel } from './api';
import { createSystemData, isGone, partOn } from './data';

const model = (rootName: string): SystemModel => normalizeSystemModel({ rootName, nodes: [{ id: 'a', kind: 'service', name: 'a', pack: 'compose' }] });

/** A loader whose answers come when the test gives them. */
function setup() {
  const asked: Array<{ signal: AbortSignal; ok: (m: SystemModel) => void; fail: (e: unknown) => void }> = [];
  const data = createSystemData((signal) => new Promise((ok, fail) => asked.push({ signal, ok, fail })));
  let told = 0;
  data.subscribe(() => told++);
  return { data, asked, told: () => told, settled: () => new Promise((r) => setTimeout(r)) };
}

describe('the parts, once for the whole page', () => {
  it('are asked for once, by whoever needs them first', async () => {
    const { data, asked, settled } = setup();
    expect(data.get().loading).toBe(false);
    data.need();
    data.need();
    expect(asked).toHaveLength(1);
    expect(data.get()).toMatchObject({ loading: true });
    asked[0].ok(model('one'));
    await settled();
    data.need();
    expect(asked).toHaveLength(1);
    expect(data.get()).toMatchObject({ loading: false, model: { rootName: 'one' } });
    expect(data.get().index?.byId.has('a')).toBe(true);
    expect(data.get().report?.counts).toBeDefined();
    expect(data.get().facts?.unitOf.get('a')).toBe('a');
  });

  it('are not asked for again before anything needed them', () => {
    const { data, asked } = setup();
    data.refresh();
    expect(asked).toHaveLength(0);
  });

  it('drop the answer to an older question', async () => {
    const { data, asked, settled } = setup();
    data.need();
    data.refresh();
    expect(asked[0].signal.aborted).toBe(true);
    asked[1].ok(model('new'));
    await settled();
    asked[0].ok(model('old'));
    await settled();
    expect(data.get().model?.rootName).toBe('new');
  });

  it('stay when they cannot be read again, and the error is told', async () => {
    const { data, asked, settled } = setup();
    data.need();
    asked[0].ok(model('one'));
    await settled();
    data.refresh();
    expect(data.get()).toMatchObject({ loading: true, model: { rootName: 'one' } });
    asked[1].fail(new SystemApiError(500, 'no'));
    await settled();
    expect(data.get()).toMatchObject({ loading: false, model: { rootName: 'one' }, error: { status: 500, message: 'no' } });
    data.refresh();
    asked[2].ok(model('two'));
    await settled();
    expect(data.get().model?.rootName).toBe('two');
    expect(data.get().error).toBeUndefined();
  });

  it('are asked for again after a first answer that was an error', async () => {
    const { data, asked, settled } = setup();
    data.need();
    asked[0].fail(new Error('offline'));
    await settled();
    expect(data.get()).toMatchObject({ loading: false, error: { status: 0, message: 'offline' } });
    data.need(); // drawing the error again must not ask in a loop
    expect(asked).toHaveLength(1);
    data.refresh();
    expect(asked).toHaveLength(2);
  });

  it('are worked out once for each model, not for each reader or while loading', async () => {
    const { data, asked, settled, told } = setup();
    data.need();
    asked[0].ok(model('one'));
    await settled();
    const { index, report } = data.get();
    expect(data.get()).toBe(data.get());
    const before = told();
    data.refresh();
    expect(told()).toBe(before + 1);
    expect(data.get().index).toBe(index);
    expect(data.get().report).toBe(report);
  });
});

describe('a page about one part', () => {
  const model = normalizeSystemModel({
    nodes: [
      { id: 'fn', kind: 'function', name: 'parcel-webhook', pack: 'twenty' },
      { id: 'obj', kind: 'object', name: 'parcel', pack: 'twenty' },
    ],
  });
  it('is known to be gone when a new scan no longer has its part', () => {
    expect(isGone({ kind: 'function', id: 'fn' }, model)).toBe(false);
    expect(isGone({ kind: 'function', id: 'old' }, model)).toBe(true);
    expect(isGone({ kind: 'function', id: 'obj' }, model)).toBe(true);
    expect(isGone({ kind: 'fields', id: 'obj' }, model)).toBe(false);
    expect(isGone({ kind: 'fields', id: 'old' }, model)).toBe(true);
  });
  it('is not called gone while a newer answer is on its way', () => {
    const old = { kind: 'function', id: 'old' } as const;
    expect(partOn(old, model, false)).toBe('gone');
    expect(partOn(old, model, true)).toBe('coming');
    expect(partOn({ kind: 'function', id: 'fn' }, model, true)).toBe('here');
  });
  it('is never gone when it is about no part', () => {
    expect(isGone({ kind: 'function' }, model)).toBe(false);
    expect(isGone({ kind: 'timers' }, model)).toBe(false);
  });
});
