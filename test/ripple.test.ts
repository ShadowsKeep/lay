import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { DETAIL_ATTR } from '../src/system/access-detail.js';
import http from '../src/system/packs/http/index.js';
import twenty from '../src/system/packs/twenty/index.js';
import { findFunctions, objectTable, rippleFor } from '../src/system/ripple.js';
import { runPackOnFixture } from '../src/system/testing.js';
import type { SystemModel } from '../src/system/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FN = (name: string) => `twenty:function:acme-billing/${name}`;

/** The same model with every `detail` attribute removed: what a scan made before this feature looks like. */
function withoutDetail(m: SystemModel): SystemModel {
  return {
    ...m,
    links: m.links.map((l) => {
      if (!l.attrs || !(DETAIL_ATTR in l.attrs)) return l;
      const { [DETAIL_ATTR]: _dropped, ...rest } = l.attrs;
      return { ...l, attrs: rest };
    }),
  };
}

describe('ripple of a function', () => {
  let system: SystemModel;
  beforeAll(async () => {
    system = await runPackOnFixture(path.join(HERE, 'fixtures/system-ripple'), [http, twenty]);
  });

  it('names the function, app and wake-up', () => {
    const r = rippleFor(system, FN('settle-invoice'))!;
    expect(r.fn.name).toBe('settle-invoice');
    expect(r.app?.name).toBe('acme-billing');
    expect(r.wake).toEqual([expect.objectContaining({ kind: 'event', text: 'invoice.created' })]);
    expect(rippleFor(system, FN('chase-overdue'))!.wake).toEqual([expect.objectContaining({ kind: 'cron', text: '0 9 * * 1-5', words: 'every Monday to Friday at 09:00' })]);
    expect(rippleFor(system, FN('on-status-change'))!.wake).toEqual([expect.objectContaining({ kind: 'event', text: 'invoice.updated', onlyFields: ['status'] })]);
    expect(rippleFor(system, 'twenty:function:nope/none')).toBeUndefined();
  });

  it('shows a written field with its purpose and who else uses it', () => {
    const status = rippleFor(system, FN('settle-invoice'))!.changes.find((c) => c.field === 'status')!;
    expect(status).toMatchObject({ object: 'invoice', objectId: 'twenty:object:invoice', ops: ['update'], values: ['PAID'], valueUnknown: false, why: ['Payment cleared, so the reminders can stop.'], via: [['markPaid']] });
    expect(status.sites).toEqual([expect.objectContaining({ file: 'apps/billing/src/utils/mark-paid.ts' })]);
    expect(status.others).toEqual([
      { fn: FN('audit-all'), how: ['wakes'] },
      { fn: FN('bulk-import'), how: ['writes'] },
      { fn: FN('chase-overdue'), how: ['selects'] },
      { fn: FN('on-status-change'), how: ['wakes', 'reads'] },
      { fn: FN('stamp-updated'), how: ['wakes'] },
    ]);
  });

  it('says a value is decided at run time, and honours the filter of a trigger', () => {
    const paid = rippleFor(system, FN('settle-invoice'))!.changes.find((c) => c.field === 'paidAt')!;
    expect(paid).toMatchObject({ values: [], valueUnknown: true });
    // on-status-change listens to status only, so paidAt does not wake it
    expect(paid.others).toEqual([
      { fn: FN('audit-all'), how: ['wakes'] },
      { fn: FN('stamp-updated'), how: ['wakes'] },
    ]);
  });

  it('shows a function that wakes itself', () => {
    // Review Focus 5
    const own = rippleFor(system, FN('stamp-updated'))!.changes[0];
    expect(own.others).toContainEqual({ fn: FN('stamp-updated'), how: ['wakes'] });
  });

  it('wakes the created triggers when a record is created, and says more fields are decided at run time', () => {
    // Review Focus 3: bulk-import spreads a row into its data
    const r = rippleFor(system, FN('bulk-import'))!;
    const number = r.changes.find((c) => c.field === 'number')!;
    expect(number.ops).toEqual(['create']);
    expect(number.others).toEqual([
      { fn: FN('deep-call'), how: ['wakes'] },
      { fn: FN('settle-invoice'), how: ['wakes'] },
    ]);
    expect(r.moreFields).toEqual([{ object: 'invoice', objectId: 'twenty:object:invoice', sites: [expect.objectContaining({ file: 'apps/billing/src/logic-functions/bulk-import.ts' })] }]);
    expect(rippleFor(system, FN('settle-invoice'))!.moreFields).toEqual([]);
  });

  it('lists what it sends out, through helpers', () => {
    expect(rippleFor(system, FN('settle-invoice'))!.sends).toEqual([expect.objectContaining({ name: 'mail.example.com', via: ['sendReceipt'] })]);
    expect(rippleFor(system, FN('chase-overdue'))!.sends).toEqual([]);
  });

  it('lists what it relies on and who sets it', () => {
    const r = rippleFor(system, FN('settle-invoice'))!;
    expect(r.relies.find((x) => x.field === 'amountDue')).toMatchObject({ object: 'invoice', setBy: [] });
    expect(r.relies.find((x) => x.field === 'status')).toMatchObject({ setBy: [FN('bulk-import')] });
    expect(r.notFollowed).toEqual(['notify']);
  });

  it('lists a write that names no field at object level', () => {
    expect(rippleFor(system, FN('archive-old'))!.changes).toEqual([
      expect.objectContaining({ object: 'invoice', field: undefined, ops: ['delete'], why: ['Archive paid invoices after a year.'], others: [] }),
    ]);
  });

  it('opens an old scan that has no detail', () => {
    const rr = rippleFor(withoutDetail(system), FN('settle-invoice'))!;
    expect(rr.hasDetail).toBe(false);
    expect(rr.changes.length).toBeGreaterThan(0);
    expect(rr.changes.every((c) => c.field === undefined)).toBe(true);
    expect(rippleFor(system, FN('settle-invoice'))!.hasDetail).toBe(true);
  });

  it('finds functions by name, object or field', () => {
    expect(findFunctions(system, 'chase').map((n) => n.name)).toEqual(['chase-overdue']);
    expect(findFunctions(system, 'reminderSentAt').map((n) => n.name)).toEqual(['chase-overdue']);
    // name first, then functions that touch an object or field of that name, each group by name
    expect(findFunctions(system, 'invoice').map((n) => n.name)).toEqual(['settle-invoice', 'archive-old', 'bulk-import', 'chase-overdue', 'on-status-change', 'stamp-updated']);
    expect(findFunctions(system, 'zzz')).toEqual([]);
    expect(findFunctions(system, 'invoice', 2)).toHaveLength(2);
  });
});

describe('field table of an object', () => {
  let system: SystemModel;
  beforeAll(async () => {
    system = await runPackOnFixture(path.join(HERE, 'fixtures/system-ripple'), [http, twenty]);
  });

  it('lists who writes, reads, selects on and is woken by each field', () => {
    const t = objectTable(system, 'twenty:object:invoice')!;
    expect(t.object.name).toBe('invoice');
    const status = t.fields.find((f) => f.field === 'status')!;
    expect(status.writes).toEqual([FN('bulk-import'), FN('settle-invoice')]);
    expect(status.reads).toEqual([FN('on-status-change'), FN('settle-invoice')]);
    expect(status.selects).toEqual([FN('chase-overdue'), FN('settle-invoice')]);
    expect(status.wakes).toEqual([FN('audit-all'), FN('on-status-change'), FN('stamp-updated')]);
    // a trigger that listens to status only is not woken by paidAt
    expect(t.fields.find((f) => f.field === 'paidAt')!.wakes).toEqual([FN('audit-all'), FN('stamp-updated')]);
    expect(t.fields.map((f) => f.field)).toEqual([...t.fields.map((f) => f.field)].sort());
  });

  it('lists functions that touch the object without naming fields', () => {
    const t = objectTable(system, 'twenty:object:invoice')!;
    expect(t.unnamed.writes).toEqual([FN('archive-old')]);
    expect(t.unnamed.reads).toEqual([]);
  });

  it('has an answer for an old scan and none for a node that is not an object', () => {
    const old = objectTable(withoutDetail(system), 'twenty:object:invoice')!;
    expect(old.fields).toEqual([]);
    expect(old.unnamed.writes).toContain(FN('settle-invoice'));
    expect(objectTable(system, FN('settle-invoice'))).toBeUndefined();
    expect(objectTable(system, 'twenty:object:nope')).toBeUndefined();
  });
});

describe('wake-up by route and install', () => {
  it('names the route and the install step', async () => {
    const system = await runPackOnFixture(path.join(HERE, 'fixtures/system-twenty/workspace'), [http, twenty]);
    const route = rippleFor(system, 'twenty:function:acme-shipping/shipping-status')!;
    expect(route.wake).toEqual([expect.objectContaining({ kind: 'route', text: 'GET /s/shipping/status' })]);
    expect(rippleFor(system, 'twenty:function:acme-shipping/setup')!.wake).toEqual([expect.objectContaining({ kind: 'install' })]);
  });
});
