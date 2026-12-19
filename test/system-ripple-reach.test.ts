import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { detailOf } from '../src/system/access-detail.js';
import http from '../src/system/packs/http/index.js';
import twenty from '../src/system/packs/twenty/index.js';
import { runPackOnFixture } from '../src/system/testing.js';
import type { SystemModel } from '../src/system/types.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/system-ripple');
const FN = (name: string) => `twenty:function:acme-billing/${name}`;
const INVOICE = 'twenty:object:invoice';

describe('effects credited through the helpers a function calls', () => {
  let system: SystemModel;
  beforeAll(async () => {
    system = await runPackOnFixture(ROOT, [http, twenty]);
  });
  const link = (kind: string, fn: string, to = INVOICE) => system.links.find((l) => l.id === `${kind}|${FN(fn)}|${to}`);
  const attrsOf = (fn: string) => system.nodes.find((n) => n.id === FN(fn))!.attrs;

  it("credits a helper's write to the function that calls it", () => {
    const l = link('writes', 'settle-invoice')!;
    expect(l.confidence).toBe('inferred');
    expect(detailOf(l.attrs)).toContainEqual(
      expect.objectContaining({
        file: 'apps/billing/src/utils/mark-paid.ts',
        op: 'update',
        fields: ['paidAt', 'status'],
        set: { status: 'PAID' },
        why: 'Payment cleared, so the reminders can stop.',
        via: ['markPaid'],
      }),
    );
  });

  it("keeps the function's own accesses without a via", () => {
    const own = detailOf(link('reads', 'settle-invoice')!.attrs);
    expect(own).toHaveLength(1);
    expect(own[0].via).toBeUndefined();
    expect(own[0].file).toBe('apps/billing/src/logic-functions/settle-invoice.ts');
  });

  it('ends on a loop and credits the site once', () => {
    // Review Focus 1: markPaid and finish call each other
    const fromHelper = detailOf(link('writes', 'settle-invoice')!.attrs).filter((d) => d.file.endsWith('mark-paid.ts'));
    expect(fromHelper).toHaveLength(1);
  });

  it('names a call it cannot follow instead of guessing', () => {
    // Review Focus 2: `notify` is a parameter
    expect(attrsOf('settle-invoice')!.notFollowed).toEqual(['notify']);
    expect(attrsOf('chase-overdue')?.notFollowed).toBeUndefined();
  });

  it('stops at the depth cap and says so', () => {
    // step1 .. step8 are followed, step9 would be the ninth helper in the chain
    expect(link('writes', 'deep-call')).toBeUndefined();
    expect(attrsOf('deep-call')!.notFollowed).toEqual(['step9']);
  });

  it('credits an outbound call made inside a helper', () => {
    const sent = system.links.find((l) => l.kind === 'http' && l.from === FN('settle-invoice'))!;
    expect(sent.confidence).toBe('inferred');
    expect(sent.attrs).toMatchObject({ through: ['sendReceipt'] }); // `via` is the http pack's own library name
    expect(system.nodes.find((n) => n.id === sent.to)!.attrs).toMatchObject({ host: 'mail.example.com' });
  });

  it('does not report promise plumbing or a function it was handed and can see', () => {
    // found on a real app: a wrapper that calls the function it is given, and new Promise((resolve, reject) => ...)
    expect(attrsOf('wrapped-sync')?.notFollowed).toBeUndefined();
    // and the function is really known to the scan, not missing
    expect(system.nodes.some((n) => n.id === FN('wrapped-sync'))).toBe(true);
  });

  it('follows a named function passed to a wrapper, through the wrapper', () => {
    const l = link('writes', 'wrapped-sync', 'twenty:object:note')!;
    expect(l.confidence).toBe('inferred');
    expect(detailOf(l.attrs)).toEqual([expect.objectContaining({ file: 'apps/billing/src/utils/file-note.ts', op: 'create', fields: ['title'], via: ['traced', 'fileNote'] })]);
  });

  it('still says so when the function it was handed cannot be seen', () => {
    expect(attrsOf('opaque-sync')!.notFollowed).toEqual(['handler']);
  });

  it('does not credit the app too for a call every user of the helper carries', () => {
    expect(system.links.some((l) => l.kind === 'http' && l.from === 'twenty:app:acme-billing')).toBe(false);
  });
});
