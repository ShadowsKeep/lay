import { describe, expect, it } from 'vitest';
import { DETAIL_ATTR, encodeDetail, type AccessDetail } from '../src/system/access-detail.js';
import { findFunctions, objectTable, rippleFor, subjects } from '../src/system/ripple.js';
import type { AttrValue, SystemLink, SystemModel, SystemNode } from '../src/system/types.js';

const node = (kind: string, name: string, attrs?: Record<string, AttrValue>): SystemNode => ({ id: `t:${kind}:${name}`, kind, name, pack: 't', ...(attrs ? { attrs } : {}) });
const route = (name: string) => node('endpoint', name);
const fn = (name: string, role?: string) => node('function', name, role ? { role } : undefined);
const table = (name: string) => node('object', name);

const at = (line: number, file = 'app/a.php') => ({ file, line, col: 1 });
const link = (from: SystemNode, kind: string, to: SystemNode, extra: { lines?: number[]; attrs?: Record<string, AttrValue> } = {}): SystemLink => ({
  id: `${from.id}|${kind}|${to.id}`,
  from: from.id,
  to: to.id,
  kind,
  pack: 't',
  confidence: 'declared',
  evidence: (extra.lines ?? [1]).map((l) => at(l)),
  ...(extra.attrs ? { attrs: extra.attrs } : {}),
});
const detail = (d: Omit<AccessDetail, 'file' | 'line'>) => ({ [DETAIL_ATTR]: [encodeDetail({ file: 'src/a.ts', line: 3, ...d })] });

const model = (nodes: SystemNode[], links: SystemLink[]): SystemModel => ({ version: 1, root: '/r', rootName: 'r', packs: [], nodes, links, issues: [], styles: {} }) as unknown as SystemModel;

describe('a route is a subject of its own', () => {
  const post = route('POST /invoices');
  const report = route('GET /reports');
  const invoices = table('invoices');
  const audit = table('audit');
  const system = model(
    [post, report, invoices, audit, route('GET /health')],
    [link(post, 'writes', invoices, { lines: [4, 9] }), link(report, 'reads', invoices), link(post, 'reads', audit)],
  );

  it('has a ripple, and the other route counts as who else uses the record', () => {
    const r = rippleFor(system, post.id)!;
    expect(r.fn.name).toBe('POST /invoices');
    expect(r.changes.map((c) => c.object)).toEqual(['invoices']);
    expect(r.sameRecord).toEqual([{ object: 'invoices', objectId: invoices.id, uses: [{ fn: report.id, how: ['reads'] }] }]);
    expect(objectTable(system, invoices.id)!.unnamed).toEqual({ reads: [report.id], writes: [post.id] });
  });

  it('keeps every evidence line, and says which records were matched without detail', () => {
    const r = rippleFor(system, post.id)!;
    expect(r.changes[0].sites).toEqual([
      { file: 'app/a.php', line: 4 },
      { file: 'app/a.php', line: 9 },
    ]);
    expect(r.undetailed).toEqual([audit.id, invoices.id]);
  });

  it('lists only routes that have something to show, and finds one by its path', () => {
    expect(subjects(system).map((n) => n.name)).toEqual(['POST /invoices', 'GET /reports']);
    expect(findFunctions(system, '/invoices').map((n) => n.name)).toEqual(['POST /invoices']);
  });
});

describe('a link the map declares but the code lacks', () => {
  it('is never a fact', () => {
    const post = route('POST /a');
    const job = fn('send');
    const rows = table('rows');
    const mail = node('external', 'mail.example.com');
    const missing = { attrs: { status: 'missing', intended: true } };
    const system = model(
      [post, job, rows, mail],
      [link(post, 'writes', rows, missing), link(post, 'http', mail, missing), link(post, 'emits', job, missing), link(mail, 'webhook', post, missing)],
    );
    const r = rippleFor(system, post.id)!;
    expect([r.changes, r.sends, r.setsOff, r.wake]).toEqual([[], [], [], []]);
    expect(subjects(system).map((n) => n.name)).toEqual(['send']);
  });
});

describe('matching that cannot be done by field', () => {
  const importer = fn('import');
  const reader = fn('read-note');
  const listener = fn('on-total');
  const rows = table('invoice');
  const system = model(
    [importer, reader, listener, rows],
    [
      link(importer, 'writes', rows, { attrs: detail({ op: 'update', fields: ['number'], dynamic: true }) }),
      link(reader, 'reads', rows, { attrs: detail({ op: 'find', fields: ['note'] }) }),
      link(rows, 'triggers', listener, { attrs: { event: ['invoice.updated'], updatedFields: ['total'] } }),
    ],
  );

  it('lists users of a record written with spread data, and a filtered trigger as may wake', () => {
    expect(rippleFor(system, importer.id)!.sameRecord).toEqual([
      {
        object: 'invoice',
        objectId: rows.id,
        uses: [
          { fn: listener.id, how: ['may wake'] },
          { fn: reader.id, how: ['reads'] },
        ],
      },
    ]);
  });

  it('names the writers of a record that is read without naming fields', () => {
    const a = fn('show');
    const b = route('POST /b');
    const t = table('things');
    const s = model([a, b, t], [link(a, 'reads', t), link(b, 'writes', t)]);
    expect(rippleFor(s, a.id)!.relies).toEqual([expect.objectContaining({ field: undefined, setBy: [b.id] })]);
  });
});

describe('what a subject sets off', () => {
  const post = route('POST /orders');
  const job = fn('pack-order', 'job');
  const mail = fn('OrderMail', 'mail');
  const event = fn('OrderPlaced', 'event');
  const handler = fn('stripe-handler');
  const orders = table('orders');
  const boxes = table('boxes');
  const courier = node('external', 'courier.example.com');
  const system = model(
    [post, job, mail, event, handler, orders, boxes, courier],
    [
      link(post, 'emits', job),
      link(post, 'emits', mail),
      link(post, 'emits', event),
      link(post, 'webhook', handler),
      link(post, 'writes', orders),
      link(job, 'writes', boxes),
      link(job, 'http', courier),
      link(job, 'emits', mail),
      link(event, 'writes', boxes),
      link(orders, 'triggers', handler, { attrs: { event: ['orders.*'] } }),
    ],
  );

  it('names jobs, mail, events and handlers with what they change and send', () => {
    expect(rippleFor(system, post.id)!.setsOff).toEqual([
      { fn: mail.id, how: 'sends mail', changes: [], sends: [], more: false },
      { fn: event.id, how: 'broadcasts', changes: [], sends: [], more: false },
      { fn: job.id, how: 'queues job', changes: [{ object: 'boxes', objectId: boxes.id }], sends: ['courier.example.com'], more: true },
      { fn: handler.id, how: 'handled by', changes: [], sends: [], more: false },
    ]);
  });

  it('says who sent a job', () => {
    expect(rippleFor(system, job.id)!.wake).toEqual([{ kind: 'sent', text: 'POST /orders', from: post.id, sites: [{ file: 'app/a.php', line: 1 }] }]);
  });

  it('counts a function woken by the saved record', () => {
    const save = fn('save');
    const woken = fn('on-save');
    const t = table('note');
    const s = model([save, woken, t], [link(save, 'writes', t, { attrs: detail({ op: 'create', fields: ['body'] }) }), link(t, 'triggers', woken, { attrs: { event: ['note.created'] } })]);
    expect(rippleFor(s, save.id)!.setsOff).toEqual([{ fn: woken.id, how: 'saving wakes', changes: [], sends: [], more: false }]);
  });
});

describe('what starts a subject', () => {
  it('names callers once, outside services, and a timer whose time is worked out at run time', () => {
    const post = route('POST /hook');
    const screen = node('screen', '/pay');
    const app = node('app', 'mobile');
    const stripe = node('external', 'stripe.com');
    const nightly = fn('nightly');
    const clock = node('scheduler', 'cron');
    const system = model(
      [post, screen, app, stripe, nightly, clock],
      [link(screen, 'http', post, { lines: [7] }), link(app, 'http', post, { lines: [7] }), link(stripe, 'webhook', post), link(clock, 'triggers', nightly)],
    );
    expect(rippleFor(system, post.id)!.wake).toEqual([
      { kind: 'call', text: '/pay', from: screen.id, sites: [{ file: 'app/a.php', line: 7 }] },
      { kind: 'call', text: 'stripe.com', from: stripe.id, sites: [{ file: 'app/a.php', line: 1 }] },
    ]);
    expect(rippleFor(system, nightly.id)!.wake).toEqual([{ kind: 'cron', text: 'a schedule decided at run time', sites: [{ file: 'app/a.php', line: 1 }] }]);
  });

  it('names the screen a route shows', () => {
    const get = route('GET /pay');
    const screen = node('screen', 'Pay');
    const system = model([get, screen], [link(get, 'renders', screen)]);
    expect(rippleFor(system, get.id)!.shows).toEqual([{ to: screen.id, name: 'Pay', sites: [{ file: 'app/a.php', line: 1 }] }]);
    expect(subjects(system).map((n) => n.name)).toEqual(['GET /pay']);
  });
});

describe('a use that field matching only half reaches', () => {
  const save = fn('save');
  const byCity = fn('list-by-city');
  const purge = fn('purge');
  const person = table('person');
  const system = model(
    [save, byCity, purge, person],
    [
      link(save, 'writes', person, { attrs: detail({ op: 'update', fields: ['status'] }) }),
      link(byCity, 'reads', person, { attrs: detail({ op: 'find', where: ['city'] }) }),
      link(purge, 'reads', person, { attrs: detail({ op: 'find', where: ['status'] }) }),
      link(purge, 'writes', person, { attrs: detail({ op: 'delete' }) }),
    ],
  );
  const r = rippleFor(system, save.id)!;

  it('counts a filtered read that names no fields as reading the whole record', () => {
    expect(r.sameRecord[0].uses).toContainEqual({ fn: byCity.id, how: ['reads'] });
  });

  it('keeps the delete of a function that is already listed for filtering', () => {
    expect(r.changes[0].others).toEqual([{ fn: purge.id, how: ['selects'] }]);
    expect(r.sameRecord[0].uses).toContainEqual({ fn: purge.id, how: ['writes'] });
  });
});

describe('code lines of what goes out', () => {
  const post = route('POST /pay');
  const stripe = node('external', 'stripe.com');
  const screen = node('screen', 'Pay');
  const system = model(
    [post, stripe, screen],
    [link(post, 'http', stripe, { lines: [5] }), link(stripe, 'webhook', post, { lines: [30] }), link(post, 'renders', screen, { lines: [3] }), link(screen, 'http', post, { lines: [9] })],
  );
  const r = rippleFor(system, post.id)!;

  it('are those of that link only, not of one coming the other way', () => {
    expect(r.sends[0].sites).toEqual([{ file: 'app/a.php', line: 5 }]);
    expect(r.shows[0].sites).toEqual([{ file: 'app/a.php', line: 3 }]);
  });
});

describe('a function that reads the field and may also be started', () => {
  const save = fn('save');
  const other = fn('other');
  const rows = table('bill');
  const system = model(
    [save, other, rows],
    [
      link(save, 'writes', rows, { attrs: detail({ op: 'update', fields: ['status'], dynamic: true }) }),
      link(other, 'reads', rows, { attrs: detail({ op: 'find', fields: ['status'] }) }),
      link(rows, 'triggers', other, { attrs: { event: ['bill.updated'], updatedFields: ['total'] } }),
    ],
  );

  it('keeps the may wake', () => {
    expect(rippleFor(system, save.id)!.sameRecord[0].uses).toContainEqual({ fn: other.id, how: ['may wake'] });
  });
});
