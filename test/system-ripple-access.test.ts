import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { detailOf, encodeDetail } from '../src/system/access-detail.js';
import twenty from '../src/system/packs/twenty/index.js';
import { mergeAttrs } from '../src/system/runtime/store.js';
import { runPackOnFixture } from '../src/system/testing.js';
import type { SystemModel } from '../src/system/types.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/system-ripple');
const LOGIC = 'apps/billing/src/logic-functions';
const CHASE = `${LOGIC}/chase-overdue.ts`;

const FN = (name: string) => `twenty:function:acme-billing/${name}`;
/** 1-based line of the first line of a fixture file that contains the text. */
const lineOf = (file: string, needle: string): number => fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').findIndex((l) => l.includes(needle)) + 1;

describe('field detail on reads and writes', () => {
  let system: SystemModel;
  beforeAll(async () => {
    system = await runPackOnFixture(ROOT, [twenty]);
  });
  const link = (kind: 'reads' | 'writes', fn: string) => system.links.find((l) => l.id === `${kind}|${FN(fn)}|twenty:object:invoice`);
  const detail = (kind: 'reads' | 'writes', fn: string) => detailOf(link(kind, fn)?.attrs);

  it('lists the fields a query selects and filters on', () => {
    expect(detail('reads', 'chase-overdue')).toEqual([
      { file: CHASE, line: lineOf(CHASE, 'invoices: {'), op: 'find', fields: ['dueDate', 'id'], where: ['dueDate', 'status'] },
    ]);
    expect(detail('reads', 'on-status-change')[0]).toMatchObject({ op: 'find', fields: ['id', 'status'] });
    expect(detail('reads', 'on-status-change')[0].where).toBeUndefined();
  });

  it('lists written fields, and the comment above the statement', () => {
    const [d] = detail('writes', 'chase-overdue');
    expect(d).toMatchObject({ file: CHASE, line: lineOf(CHASE, 'updateInvoice: {'), op: 'update', fields: ['reminderSentAt'], why: 'Remind the customer once per overdue invoice.' });
    expect(d.set).toBeUndefined(); // the value is decided at run time
  });

  it('keeps a static value when the code states one', () => {
    expect(detail('writes', 'stamp-updated')[0]).toMatchObject({ op: 'update', fields: ['updatedNote'], set: { updatedNote: 'seen' } });
  });

  it('maps the mutation name to an operation', () => {
    const [d] = detail('writes', 'archive-old');
    expect(d.op).toBe('delete');
    expect(d.fields).toBeUndefined(); // the call names no fields
  });

  it('marks spread and computed keys, and does not invent a comment', () => {
    // Review Focus 3, 4
    const genql = detail('writes', 'bulk-import').find((e) => e.dynamic)!;
    expect(genql).toMatchObject({ op: 'create', fields: ['number'], set: { number: 'A-1' }, dynamic: true });
    expect(genql.why).toBeUndefined();
  });

  it('reads fields and values from a record helper call', () => {
    const helper = detail('writes', 'bulk-import').find((e) => !e.dynamic)!;
    expect(helper).toMatchObject({ op: 'create', fields: ['number', 'status'], set: { number: 'A-2', status: 'OPEN' } });
  });

  it('falls back to the first sentence of the enclosing doc comment', () => {
    expect(detail('writes', 'archive-old')[0].why).toBe('Archive paid invoices after a year.');
  });

  it('round-trips through the attribute encoding', () => {
    const d = { file: 'a.ts', line: 3, op: 'update' as const, fields: ['x', 'y'], why: 'w' };
    expect(detailOf({ detail: [encodeDetail(d)] })).toEqual([d]);
  });

  it('skips entries that do not parse', () => {
    expect(detailOf({ detail: ['{not json', encodeDetail({ file: 'a.ts', line: 1 })] })).toEqual([{ file: 'a.ts', line: 1 }]);
    expect(detailOf(undefined)).toEqual([]);
  });

  it('merges detail across sites as a sorted union', () => {
    expect(mergeAttrs({ detail: ['b'] }, { detail: ['a', 'b'] })).toEqual({ detail: ['a', 'b'] });
  });
});
