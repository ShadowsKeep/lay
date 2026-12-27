import { describe, expect, it } from 'vitest';
import { DETAIL_ATTR, encodeDetail, type AccessDetail } from '../../../src/system/access-detail';
import { rippleFor } from '../../../src/system/ripple';
import type { AttrValue, SystemLink, SystemModel, SystemNode } from '../../../src/system/types';
import { sceneView, type Scene } from './focus';
import { rippleLayout } from './ripple-layout';
import { opensTo, rippleScene, shortName } from './ripple-scene';

const node = (kind: string, name: string, attrs?: Record<string, AttrValue>): SystemNode => ({ id: `t:${kind}:${name}`, kind, name, pack: 't', ...(attrs ? { attrs } : {}) });
const link = (from: SystemNode, kind: string, to: SystemNode, attrs?: Record<string, AttrValue>): SystemLink => ({
  id: `${from.id}|${kind}|${to.id}`,
  from: from.id,
  to: to.id,
  kind,
  pack: 't',
  confidence: 'declared',
  evidence: [{ file: 'a.ts', line: 1, col: 1, text: '' }],
  ...(attrs ? { attrs } : {}),
});
const detail = (d: Omit<AccessDetail, 'file' | 'line'>) => ({ [DETAIL_ATTR]: [encodeDetail({ file: 'a.ts', line: 1, ...d })] });
const model = (nodes: SystemNode[], links: SystemLink[]): SystemModel => ({ version: 1, root: '/r', rootName: 'r', packs: [], nodes, links, issues: [], styles: {} }) as unknown as SystemModel;

const draw = (system: SystemModel, id: string, open: string[] = []) => rippleScene(system, rippleFor(system, id)!, new Set(open));
const box = (scene: Scene, id: string) => scene.boxes.find((b) => b.id === id);
const inGroup = (scene: Scene, group: string) => scene.boxes.filter((b) => b.group === group);
const lines = (scene: Scene) => scene.lines.map((l) => `${l.from} ${l.kind} ${l.to}`).sort();

const save = node('function', 'save');
const invoices = node('object', 'invoice');
const chase = node('function', 'chase');

describe('the diagram of a function', () => {
  const system = model(
    [save, invoices, chase],
    [
      link(save, 'reads', invoices, detail({ op: 'find', fields: ['total'] })),
      link(save, 'writes', invoices, detail({ op: 'update', fields: ['status'], set: { status: 'PAID' } })),
      link(chase, 'reads', invoices, detail({ op: 'find', where: ['status'] })),
    ],
  );
  const { scene, actions } = draw(system, save.id);

  it('puts what it reads left of it, what it changes right, and who else uses that further right', () => {
    expect(scene.boxes.filter((b) => b.tone !== 'note').sort((a, b) => a.col - b.col).map((b) => [b.id, b.col])).toEqual([
      [`read:${invoices.id}`, 0],
      [save.id, 1],
      [`change:${invoices.id}`, 2],
      [`user:${chase.id}`, 3],
    ]);
    expect(lines(scene)).toEqual(
      [`read:${invoices.id} reads ${save.id}`, `${save.id} writes change:${invoices.id}`, `change:${invoices.id} reads user:${chase.id}`].sort(),
    );
  });

  it('names the fields in the box and keeps values for the panel', () => {
    expect(box(scene, `change:${invoices.id}`)!.sub).toBe('status');
    expect(box(scene, `read:${invoices.id}`)!.sub).toBe('total');
    expect(scene.lines.find((l) => l.to === `change:${invoices.id}`)!.label).toBe('update');
    expect(scene.lines.find((l) => l.to === `user:${chase.id}`)!.label).toBe('selects');
  });

  it('says what a box stands for', () => {
    expect(actions.get(`user:${chase.id}`)).toEqual({ type: 'open', id: chase.id });
    expect(actions.get(`change:${invoices.id}`)).toEqual({ type: 'record', objectId: invoices.id, side: 'change' });
    expect(actions.get(`read:${invoices.id}`)).toEqual({ type: 'record', objectId: invoices.id, side: 'read' });
  });

  it('can be laid out and drawn', () => {
    const view = sceneView(scene);
    const layout = rippleLayout(scene, view);
    expect(layout.nodes).toHaveLength(scene.boxes.length);
    expect(layout.edges).toHaveLength(scene.lines.length);
    expect(new Set(view.edges.map((e) => e.key)).size).toBe(view.edges.length);
  });
});

describe('an empty side', () => {
  it('says so in a box instead of disappearing', () => {
    const quiet = node('function', 'quiet');
    const { scene } = draw(model([quiet], []), quiet.id);
    expect(inGroup(scene, 'started').map((b) => b.title)).toEqual(['nothing in the code']);
    expect(inGroup(scene, 'reads').map((b) => b.title)).toEqual(['no record reads']);
    expect(inGroup(scene, 'changes').map((b) => b.title)).toEqual(['no record writes']);
    expect(scene.boxes.every((b) => b.id === quiet.id || b.tone === 'note')).toBe(true);
    expect(scene.lines).toEqual([]);
  });

  it('says when nobody else uses what it changes', () => {
    const lone = node('function', 'lone');
    const t = node('object', 'log');
    const { scene } = draw(model([lone, t], [link(lone, 'writes', t, detail({ op: 'create', fields: ['text'] }))]), lone.id);
    expect(inGroup(scene, 'users').map((b) => b.title)).toEqual(['no one else']);
  });
});

describe('long lists', () => {
  const readers = Array.from({ length: 12 }, (_, i) => node('function', `reader-${String(i).padStart(2, '0')}`));
  const system = model([save, invoices, ...readers], [link(save, 'writes', invoices, detail({ op: 'update', fields: ['status'] })), ...readers.map((r) => link(r, 'reads', invoices, detail({ op: 'find', fields: ['status'] })))]);

  it('shows eight and folds the rest into one box that opens them', () => {
    const { scene, actions } = draw(system, save.id);
    const users = inGroup(scene, 'users');
    expect(users).toHaveLength(9);
    expect([users[8].title, users[8].node.name]).toEqual(['+ 4 more', '+ 4 more']);
    expect(actions.get(users[8].id)).toEqual({ type: 'more', key: 'users' });
    expect(inGroup(draw(system, save.id, ['users']).scene, 'users').filter((b) => b.tone !== 'more')).toHaveLength(12);
  });

  it('draws one summary box when many uses cannot be matched by field', () => {
    const post = node('endpoint', 'POST /x');
    const others = Array.from({ length: 7 }, (_, i) => node('endpoint', `GET /x/${i}`));
    const t = node('object', 'x');
    const s = model([post, t, ...others], [link(post, 'writes', t), ...others.map((o, i) => link(o, i < 2 ? 'writes' : 'reads', t))]);
    const { scene, actions } = draw(s, post.id);
    const summary = box(scene, `same:${t.id}`)!;
    expect([summary.title, summary.sub]).toEqual(['7 others use it', '2 write · 5 read']);
    expect(actions.get(summary.id)).toEqual({ type: 'same', objectId: t.id });
    const line = scene.lines.find((l) => l.to === summary.id)!;
    expect(line).toMatchObject({ weak: true, label: 'same record' });
    expect(line.tip).toContain('which fields is not known');
    expect(sceneView(scene).edges.find((e) => e.to === summary.id)).toMatchObject({ weak: true, tip: line.tip });
  });

  it('draws few same-record users one by one, with weak lines', () => {
    const post = node('endpoint', 'POST /y');
    const get = node('endpoint', 'GET /y');
    const t = node('object', 'y');
    const { scene } = draw(model([post, get, t], [link(post, 'writes', t), link(get, 'reads', t)]), post.id);
    expect(box(scene, `user:${get.id}`)).toBeDefined();
    expect(scene.lines.find((l) => l.to === `user:${get.id}`)!.weak).toBe(true);
    // a route always starts with a request, even when no caller is in the code
    expect(inGroup(scene, 'started').map((b) => b.title)).toEqual(['a web request']);
  });
});

describe('what it sets off', () => {
  const post = node('endpoint', 'POST /orders');
  const job = node('function', 'pack-order', { role: 'job' });
  const woken = node('function', 'on-order');
  const orders = node('object', 'orders');
  const boxes = node('object', 'boxes');
  const courier = node('external', 'courier.example.com');
  const system = model(
    [post, job, woken, orders, boxes, courier],
    [
      link(post, 'writes', orders, detail({ op: 'create', fields: ['ref'] })),
      link(post, 'emits', job),
      link(post, 'http', courier),
      link(job, 'writes', boxes),
      link(orders, 'triggers', woken, { event: ['orders.created'] }),
    ],
  );
  const { scene } = draw(system, post.id);

  it('shows the job, what it changes, and the outside call', () => {
    expect(box(scene, `off:${job.id}`)).toMatchObject({ col: 2, sub: 'queues job' });
    expect(box(scene, `after:${boxes.id}`)).toMatchObject({ col: 3, title: 'boxes' });
    expect(box(scene, `send:${courier.id}`)).toMatchObject({ col: 2, title: 'courier.example.com' });
    expect(lines(scene)).toContain(`off:${job.id} writes after:${boxes.id}`);
  });

  it('draws a function woken by a saved record from that record, dashed', () => {
    expect(scene.lines.find((l) => l.to === `off:${woken.id}`)).toMatchObject({ from: `change:${orders.id}`, dashed: true });
    expect(box(scene, `user:${woken.id}`)).toBeUndefined();
  });
});

describe('route names in a box', () => {
  it('keeps the method and the end of the path', () => {
    const long = node('endpoint', 'DELETE /api/organisations/{organisation}/events/{event}/tickets');
    const short = shortName(long);
    expect(short.length).toBeLessThanOrEqual(31);
    expect(short.startsWith('DELETE …')).toBe(true);
    expect(short.endsWith('/{event}/tickets')).toBe(true);
    expect(shortName(node('endpoint', 'GET /a'))).toBe('GET /a');
  });
});

describe('a function woken by the saved record', () => {
  const pay = node('function', 'pay');
  const watch = node('function', 'watch');
  const bill = node('object', 'bill');
  const trail = node('object', 'trail');
  const system = model(
    [pay, watch, bill, trail],
    [
      link(pay, 'writes', bill, detail({ op: 'update', fields: ['state'] })),
      link(watch, 'reads', bill, detail({ op: 'find', fields: ['state'] })),
      link(watch, 'writes', trail, detail({ op: 'create', fields: ['note'] })),
      link(bill, 'triggers', watch, { event: ['bill.updated'] }),
    ],
  );
  const { scene } = draw(system, pay.id);

  it('is drawn once, right of the record that wakes it, with what it changes right of that', () => {
    expect(scene.boxes.filter((b) => b.members.includes(watch.id))).toHaveLength(1);
    expect(box(scene, `off:${watch.id}`)).toMatchObject({ col: 3, group: 'woken' });
    expect(box(scene, `after:${trail.id}`)).toMatchObject({ col: 4 });
    expect(lines(scene)).toContain(`change:${bill.id} triggers off:${watch.id}`);
    expect(lines(scene)).toContain(`change:${bill.id} reads off:${watch.id}`);
  });
});

describe('a route that changes many records', () => {
  const post = node('endpoint', 'POST /bulk');
  const tables = Array.from({ length: 12 }, (_, i) => node('object', `t${String(i).padStart(2, '0')}`));
  const others = Array.from({ length: 6 }, (_, i) => node('endpoint', `GET /all/${i}`));
  const system = model([post, ...tables, ...others], [...tables.map((t) => link(post, 'writes', t)), ...tables.flatMap((t) => others.map((o) => link(o, 'reads', t)))]);

  it('keeps the summaries of folded records folded with them', () => {
    expect(inGroup(draw(system, post.id).scene, 'users')).toHaveLength(8);
    expect(inGroup(draw(system, post.id, ['changes']).scene, 'users')).toHaveLength(12);
  });

  it('labels a write only when the operation is known, and calls a route a route', () => {
    const { scene } = draw(system, post.id);
    expect(scene.lines.filter((l) => l.from === post.id && l.kind === 'writes').every((l) => l.label === undefined)).toBe(true);
    expect(box(scene, post.id)!.sub).toBe('route');
  });
});

describe('a starter with no page of its own', () => {
  const nightly = node('function', 'nightly');
  const clock = node('scheduler', 'cron');
  const bill = node('object', 'bill');
  const system = model([nightly, clock, bill], [link(clock, 'triggers', nightly, { schedule: ['0 2 * * *'] }), link(bill, 'triggers', nightly, { event: ['bill.created'] })]);
  const { scene, actions } = draw(system, nightly.id);

  it('keeps its own title and code line for the panel', () => {
    for (const b of inGroup(scene, 'started')) {
      expect(actions.get(b.id)).toEqual({ type: 'info', id: b.id, title: b.title, sites: [{ file: 'a.ts', line: 1 }] });
    }
    expect(inGroup(scene, 'started')).toHaveLength(2);
  });
});

describe('two routes of one name', () => {
  const a: SystemNode = { ...node('endpoint', 'POST /intake'), id: 't:endpoint:a/intake' };
  const b: SystemNode = { ...node('endpoint', 'POST /intake'), id: 't:endpoint:b/intake' };
  const handler = node('function', 'handle');
  const { actions } = draw(model([a, b, handler], [link(b, 'webhook', handler)]), handler.id);

  it('opens the one that is linked', () => {
    expect([...actions.values()]).toContainEqual({ type: 'open', id: b.id });
    expect([...actions.values()]).not.toContainEqual({ type: 'open', id: a.id });
  });
});

describe('a use that may only start a function', () => {
  const save = node('function', 'save');
  const onTotal = node('function', 'on-total');
  const bill = node('object', 'bill');
  const system = model(
    [save, onTotal, bill],
    [link(save, 'writes', bill, detail({ op: 'update', fields: ['number'], dynamic: true })), link(bill, 'triggers', onTotal, { event: ['bill.updated'], updatedFields: ['total'] })],
  );
  const { scene } = draw(system, save.id);

  it('is drawn as may wake, not as reading the record', () => {
    expect(scene.lines.filter((l) => l.to === `user:${onTotal.id}`)).toEqual([expect.objectContaining({ kind: 'triggers', label: 'may wake', weak: true })]);
  });
});

describe('a woken function that also writes the record without naming fields', () => {
  const save = node('function', 'save');
  const stamp = node('function', 'stamp');
  const bill = node('object', 'bill');
  const system = model(
    [save, stamp, bill],
    [link(save, 'writes', bill, detail({ op: 'update', fields: ['state'] })), link(bill, 'triggers', stamp, { event: ['bill.updated'] }), link(stamp, 'writes', bill, detail({ op: 'delete' }))],
  );
  const { scene } = draw(system, save.id);

  it('draws that use as a write', () => {
    expect(lines(scene)).toContain(`change:${bill.id} writes off:${stamp.id}`);
    expect(lines(scene)).not.toContain(`change:${bill.id} reads off:${stamp.id}`);
  });
});

describe('a write whose fields are only known at run time', () => {
  const save = node('function', 'save');
  const bill = node('object', 'bill');
  const { scene } = draw(model([save, bill], [link(save, 'writes', bill, detail({ op: 'update', dynamic: true }))]), save.id);

  it('does not claim the whole record is written', () => {
    expect(box(scene, `change:${bill.id}`)!.sub).toBe('fields decided at run time');
  });
});

describe('many users folded into one box', () => {
  const save = node('function', 'save');
  const t = node('object', 't');
  const readers = Array.from({ length: 30 }, (_, i) => node('function', `r${String(i).padStart(2, '0')}`));
  const system = model(
    [save, t, ...readers],
    [
      link(save, 'writes', t, detail({ op: 'update', fields: ['a'] })),
      ...readers.map((r, i) => link(r, 'reads', t, detail(i < 9 ? { op: 'find', where: ['a'] } : { op: 'find', fields: ['a'] }))),
    ],
  );
  const { scene } = draw(system, save.id);

  it('says each word once on the line into it', () => {
    const into = scene.lines.find((l) => l.to === 'more:users')!;
    expect(into.label!.split(', ').sort()).toEqual(['reads', 'selects']);
  });
});

describe('users that belong only to folded records', () => {
  const post = node('endpoint', 'POST /bulk');
  const tables = Array.from({ length: 12 }, (_, i) => node('object', `t${String(i).padStart(2, '0')}`));
  const others = Array.from({ length: 6 }, (_, i) => node('endpoint', `GET /all/${i}`));
  const system = model([post, ...tables, ...others], [...tables.map((t) => link(post, 'writes', t)), ...others.map((o) => link(o, 'reads', tables[11]))]);

  it('says so instead of leaving the column out', () => {
    expect(inGroup(draw(system, post.id).scene, 'users').map((b) => b.title)).toEqual(['others use them']);
    expect(inGroup(draw(system, post.id, ['changes']).scene, 'users').map((b) => b.title)).toEqual(['6 others use it']);
  });
});

describe('an outside service box', () => {
  const pay = node('function', 'pay');
  const stripe = node('external', 'stripe.com');
  const { actions } = draw(model([pay, stripe], [link(pay, 'http', stripe)]), pay.id);

  it('brings the code lines of the call', () => {
    expect(actions.get(`send:${stripe.id}`)).toEqual({ type: 'info', id: stripe.id, sites: [{ file: 'a.ts', line: 1 }] });
  });
});

describe('a function woken by one record that may also be woken by another', () => {
  const save = node('function', 'save');
  const watch = node('function', 'watch');
  const alpha = node('object', 'alpha');
  const beta = node('object', 'beta');
  const system = model(
    [save, watch, alpha, beta],
    [
      link(save, 'writes', alpha, detail({ op: 'update', fields: ['a'] })),
      link(save, 'writes', beta, detail({ op: 'update', fields: ['b'], dynamic: true })),
      link(alpha, 'triggers', watch, { event: ['alpha.updated'] }),
      link(beta, 'triggers', watch, { event: ['beta.updated'], updatedFields: ['total'] }),
    ],
  );
  const { scene } = draw(system, save.id);

  it('says may wake on the line from the second', () => {
    expect(scene.lines.filter((l) => l.from === `change:${beta.id}` && l.to === `off:${watch.id}`)).toEqual([expect.objectContaining({ kind: 'triggers', label: 'may wake', weak: true })]);
  });
});

describe('what a double click opens', () => {
  it('is the page of another function or route, and the fields of a record', () => {
    expect(opensTo({ type: 'open', id: 'b' }, 'a')).toEqual({ page: 'function', id: 'b' });
    expect(opensTo({ type: 'record', objectId: 'r', side: 'change' }, 'a')).toEqual({ page: 'fields', id: 'r' });
    expect(opensTo({ type: 'same', objectId: 'r' }, 'a')).toEqual({ page: 'fields', id: 'r' });
  });

  it('is nothing for the function itself, for what has no page, and for a box that says there is nothing', () => {
    expect(opensTo({ type: 'open', id: 'a' }, 'a')).toBeUndefined();
    expect(opensTo({ type: 'info', id: 'a' }, 'a')).toBeUndefined();
    expect(opensTo({ type: 'more', key: 'users' }, 'a')).toBeUndefined();
    expect(opensTo(undefined, 'a')).toBeUndefined();
  });
});

describe('the boxes of the diagram on the screen', () => {
  const system = model([save, invoices, chase], [link(save, 'writes', invoices, detail({ op: 'update', fields: ['status'] })), link(chase, 'reads', invoices, detail({ op: 'find', where: ['status'] }))]);
  const { scene } = draw(system, save.id);
  const action = (id: string) => sceneView(scene).nodes.find((n) => n.id === id)!.action;

  it('can be picked, but those that say there is nothing', () => {
    for (const b of scene.boxes) expect([b.id, action(b.id)]).toEqual([b.id, b.tone === 'note' ? undefined : 'open']);
  });
});

describe('the rest of a long list of what is changed further on', () => {
  const run = node('function', 'run');
  const bill = node('object', 'bill');
  const [job, watch] = [node('function', 'job'), node('function', 'watch')];
  const records = Array.from({ length: 14 }, (_, i) => node('object', `r${String(i).padStart(2, '0')}`));
  const system = model(
    [run, bill, job, watch, ...records],
    [
      link(run, 'writes', bill, detail({ op: 'update', fields: ['state'] })),
      link(run, 'emits', job),
      link(bill, 'triggers', watch, { event: ['bill.updated'] }),
      ...records.map((r, i) => link(i < 9 ? job : watch, 'writes', r)),
    ],
  );

  it('stands right of everything that changes one of them', () => {
    for (const open of [[], ['after']]) {
      const { scene } = draw(system, run.id, open);
      expect(box(scene, 'more:after')).toBeDefined();
      const col = new Map(scene.boxes.map((b) => [b.id, b.col]));
      expect(scene.lines.filter((l) => col.get(l.to)! <= col.get(l.from)!)).toEqual([]);
    }
  });
});

describe('the words on the lines into a folded list', () => {
  it('are the same words in the same order, whichever of those functions comes first', () => {
    const [a, b] = [node('object', 'a'), node('object', 'b')];
    const all = Array.from({ length: 14 }, (_, i) => node('function', `u${String(i).padStart(2, '0')}`));
    // the last ones are folded: of a they only read first, of b they select first
    const uses = all.flatMap((u, i) => [link(u, 'reads', a, detail(i % 2 ? { op: 'find', where: ['x'], fields: ['x'] } : { op: 'find', fields: ['x'] })), link(u, 'reads', b, detail(i % 2 ? { op: 'find', fields: ['x'] } : { op: 'find', where: ['x'], fields: ['x'] }))]);
    const { scene } = draw(model([save, a, b, ...all], [...[a, b].map((r) => link(save, 'writes', r, detail({ op: 'update', fields: ['x'] }))), ...uses]), save.id);
    expect(scene.lines.filter((l) => l.to === 'more:users').map((l) => l.label)).toEqual(['selects, reads', 'selects, reads']);
  });
});

describe('the page of a route', () => {
  it('has a first box that can be picked like the others', () => {
    const [route, r] = [{ ...node('endpoint', 'POST /x'), file: 'src/x.ts', line: 7 }, node('object', 'a')];
    const system = model([route, r], [link(route, 'writes', r, detail({ op: 'update', fields: ['x'] }))]);
    const { scene, actions } = rippleScene(system, rippleFor(system, route.id)!, new Set());
    const box = scene.boxes.find((b) => b.title === 'a web request')!;
    expect(box.picks).toBe(true);
    expect(actions.get(box.id)).toMatchObject({ type: 'info', title: 'a web request', sites: [{ file: 'src/x.ts', line: 7 }] });
  });
});
