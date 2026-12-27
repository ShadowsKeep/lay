import { describe, expect, it } from 'vitest';
import { DETAIL_ATTR, encodeDetail, type AccessDetail } from '../../../src/system/access-detail';
import { rippleFor } from '../../../src/system/ripple';
import type { AttrValue, SystemLink, SystemModel, SystemNode } from '../../../src/system/types';
import { columnLayout, sceneView, type Scene } from './focus';
import type { ViewEdge } from './graph';
import { TALL_H, type SysLayout } from './layout';
import { orderTrunks, rippleLayout, rowY, type Lane, type Row, type Trunk } from './ripple-layout';
import { rippleScene } from './ripple-scene';

const node = (kind: string, name: string): SystemNode => ({ id: `t:${kind}:${name}`, kind, name, pack: 't' });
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

const fn = node('function', 'subject');
const EVERYTHING = new Set(['started', 'reads', 'changes', 'setsoff', 'woken', 'sends', 'shows', 'users', 'after']);
const sceneOf = (system: SystemModel, open: ReadonlySet<string> = EVERYTHING): Scene => rippleScene(system, rippleFor(system, fn.id)!, open).scene;
const layoutOf = (scene: Scene): SysLayout => rippleLayout(scene, sceneView(scene));
const update = (r: SystemNode) => link(fn, 'writes', r, detail({ op: 'update', fields: ['a'] }));
const many = (kind: string, name: string, n: number) => Array.from({ length: n }, (_, i) => node(kind, `${name}${String(i).padStart(2, '0')}`));

/** A record that others wake on, read and write, with and without known fields. */
function oneRecord(): SystemModel {
  const [bill, wakes, reads, writes] = [node('object', 'bill'), node('function', 'on-bill'), node('function', 'report'), node('function', 'export')];
  return model([fn, bill, wakes, reads, writes], [update(bill), link(bill, 'triggers', wakes, { event: ['bill.updated'] }), link(wakes, 'reads', bill, detail({ op: 'find', where: ['a'], fields: ['a'] })), link(wakes, 'writes', bill, detail({ op: 'delete' })), link(reads, 'reads', bill, detail({ op: 'find', where: ['a'] })), link(writes, 'writes', bill)]);
}

/** One woken function that changes twelve records. */
function wideAfter(): SystemModel {
  const [bill, wakes, out] = [node('object', 'bill'), node('function', 'on-bill'), many('object', 'out', 12)];
  return model([fn, bill, wakes, ...out], [update(bill), link(bill, 'triggers', wakes, { event: ['bill.updated'] }), ...out.map((o) => link(wakes, 'writes', o))]);
}

/** A record changed by what the function starts itself, and by what a saved record wakes: its line passes a column. */
function pastAColumn(): SystemModel {
  const [bill, wakes, job, log, readers] = [node('object', 'bill'), node('function', 'on-bill'), node('function', 'job'), node('object', 'log'), many('function', 'reader', 3)];
  return model(
    [fn, bill, wakes, job, log, ...readers],
    [update(bill), link(fn, 'emits', job), link(bill, 'triggers', wakes, { event: ['bill.updated'] }), link(wakes, 'writes', log), link(job, 'writes', log), ...readers.map((u) => link(u, 'reads', bill, detail({ op: 'find', fields: ['a'] })))],
  );
}

/** Every one of `n` records is read by every one of `m` functions. */
function everyone(n: number, m: number): SystemModel {
  const [records, users] = [many('object', 'record', n), many('function', 'user', m)];
  return model([fn, ...records, ...users], [...records.map(update), ...users.flatMap((u) => records.map((r) => link(u, 'reads', r, detail({ op: 'find', where: ['a'], fields: ['a'] }))))]);
}

/** Two records, and only one of the two readers reads both. */
function oneOfTwo(): SystemModel {
  const [a, b, both, one] = [node('object', 'a-order'), node('object', 'b-invoice'), node('function', 'both'), node('function', 'one')];
  const reads = (u: SystemNode, r: SystemNode) => link(u, 'reads', r, detail({ op: 'find', where: ['a'], fields: ['a'] }));
  return model([fn, a, b, both, one], [update(a), update(b), reads(both, a), reads(both, b), reads(one, a)]);
}

/** Any mix of the above, the same for the same seed. */
function mixed(seed: number): SystemModel {
  let at = seed * 7919 + 1;
  const chance = () => (at = (at * 1103515245 + 12345) % 2147483648) / 2147483648;
  const upTo = (n: number) => 1 + Math.floor(chance() * n);
  const [records, out, users] = [many('object', 'record', upTo(12)), many('object', 'out', upTo(12)), many('function', 'user', upTo(12))];
  const links = records.map(update);
  for (const u of users) {
    if (chance() < 0.25) links.push(link(fn, 'emits', u));
    for (const r of records) {
      if (chance() < 0.25) links.push(link(u, 'reads', r, detail({ op: 'find', where: ['a'], ...(chance() < 0.5 ? { fields: ['a'] } : {}) })));
      if (chance() < 0.2) links.push(link(u, 'writes', r, chance() < 0.5 ? detail({ op: 'update', fields: ['a'] }) : undefined));
      if (chance() < 0.15) links.push(link(r, 'triggers', u, { event: [`${r.name}.updated`] }));
    }
    for (const o of out) if (chance() < 0.3) links.push(link(u, 'writes', o));
  }
  return model([fn, ...records, ...out, ...users], links);
}

const SCENES: Array<[string, Scene]> = [
  ['one record with every kind of use', sceneOf(oneRecord())],
  ['a woken function with twelve changes', sceneOf(wideAfter())],
  ['the same, folded', sceneOf(wideAfter(), new Set())],
  ['a line that passes a column', sceneOf(pastAColumn())],
  ['4 records and 4 users', sceneOf(everyone(4, 4))],
  ['two records with one reader in common', sceneOf(oneOfTwo())],
  ['one record and 40 users', sceneOf(everyone(1, 40))],
  ['12 records and 12 users', sceneOf(everyone(12, 12))],
  ['12 records and 12 users, folded', sceneOf(everyone(12, 12), new Set())],
  ...Array.from({ length: 60 }, (_, i): [string, Scene] => [`mix ${i}`, sceneOf(mixed(i), i % 3 ? EVERYTHING : new Set())]),
];

const styleOf = (e: ViewEdge) => (e.dashed ? 'dashed' : e.weak ? 'weak' : 'solid');
interface Piece {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}
const pieces = (points: ReadonlyArray<{ x: number; y: number }>): Piece[] =>
  points.slice(1).map((q, i) => ({ x1: Math.min(points[i].x, q.x), x2: Math.max(points[i].x, q.x), y1: Math.min(points[i].y, q.y), y2: Math.max(points[i].y, q.y) }));
/** What the two have in common is longer or higher than a point where they cross. */
const onTop = (a: Piece, b: Piece) => {
  // a turn is short and aslant: it crosses, and runs on nothing
  if ([a, b].some((p) => p.x1 !== p.x2 && p.y1 !== p.y2)) return false;
  const [w, h] = [Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1), Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1)];
  return w > -0.5 && h > -0.5 && (w > 1 || h > 1);
};

describe('the lines of the diagram of a function', () => {
  it('has scenes to look at', () => {
    expect(SCENES.reduce((n, [, s]) => n + s.lines.length, 0)).toBeGreaterThan(2000);
    // every kind of line, and one that passes a column
    const lines = SCENES.flatMap(([, s]) => s.lines);
    expect([lines.some((l) => l.dashed), lines.some((l) => l.weak), lines.some((l) => !l.label)]).toEqual([true, true, true]);
    const col = (s: Scene, id: string) => s.boxes.find((b) => b.id === id)!.col;
    expect(SCENES.some(([, s]) => s.lines.some((l) => col(s, l.to) - col(s, l.from) > 1))).toBe(true);
  });

  it.each(SCENES)('run from the right of a box to the left of a later one: %s', (_, scene) => {
    const layout = layoutOf(scene);
    const at = new Map(layout.nodes.map((n) => [n.id, n]));
    expect(layout.nodes.map((n) => n.id).sort()).toEqual(scene.boxes.map((b) => b.id).sort());
    expect(layout.edges).toHaveLength(scene.lines.length);
    for (const e of layout.edges) {
      const [from, to] = [at.get(e.from)!, at.get(e.to)!];
      const [start, end] = [e.points[0], e.points.at(-1)!];
      expect(start.x).toBe(from.x + from.w);
      expect(end.x).toBe(to.x);
      expect(start.y).toBeGreaterThan(from.y);
      expect(start.y).toBeLessThan(from.y + from.h);
      expect(end.y).toBeGreaterThan(to.y);
      expect(end.y).toBeLessThan(to.y + to.h);
      // never back
      e.points.slice(1).forEach((q, i) => expect(q.x).toBeGreaterThanOrEqual(e.points[i].x));
      expect(end.y).toBe(e.points.at(-2)!.y);
    }
  });

  /** What a person can follow: from the right of a box along the line, on where it goes on without a sharp corner, to an arrow. */
  const followed = (layout: SysLayout): string[] => {
    const style = new Map(layout.edges.map((e) => [e.key, styleOf(e.ve)]));
    const id = (p: { x: number; y: number }) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
    const turn = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.atan2(q.y - p.y, q.x - p.x);
    interface Part {
      style: string;
      from: string;
      to: string;
      start: number;
      stop: number;
      end?: { x: number; y: number };
    }
    const parts: Part[] = layout.wires!.flatMap((w) => {
      const of = (points: typeof w.points, end?: boolean): Part => ({ style: style.get(w.edges[0])!, from: id(points[0]), to: id(points.at(-1)!), start: turn(points[0], points[1]), stop: turn(points.at(-2)!, points.at(-1)!), ...(end ? { end: points.at(-1)! } : {}) });
      // an upright piece can be followed both ways, all others only to the right
      return w.points.every((p) => p.x === w.points[0].x) ? [of(w.points), of([...w.points].reverse())] : [of(w.points, w.end)];
    });
    const starting = new Map<string, Part[]>();
    for (const p of parts) starting.set(p.from, [...(starting.get(p.from) ?? []), p]);
    const smooth = (a: number, b: number) => Math.cos(a - b) > Math.cos(Math.PI / 6);
    const out = new Set<string>();
    for (const box of layout.nodes) {
      const todo = parts.filter((p) => { const [x, y] = p.from.split(',').map(Number); return Math.abs(x - box.x - box.w) < 0.1 && y > box.y && y < box.y + box.h && smooth(p.start, 0); });
      const seen = new Set(todo);
      while (todo.length) {
        const p = todo.pop()!;
        if (p.end) out.add(`${box.id} ${p.style} ${layout.nodes.find((n) => n.x === p.end!.x && p.end!.y > n.y && p.end!.y < n.y + n.h)!.id}`);
        for (const q of starting.get(p.to) ?? []) if (!seen.has(q) && q.style === p.style && smooth(p.stop, q.start)) seen.add(q), todo.push(q);
      }
    }
    return [...out].sort();
  };

  it.each(SCENES)('say which box goes to which, and nothing else, to a person who follows them: %s', (_, scene) => {
    const layout = layoutOf(scene);
    expect(followed(layout)).toEqual([...new Set(layout.edges.map((e) => `${e.from} ${styleOf(e.ve)} ${e.to}`))].sort());
  });

  it.each(SCENES)('never run through a box: %s', (_, scene) => {
    const layout = layoutOf(scene);
    const bad = layout.edges.flatMap((e) => layout.nodes.filter((n) => pieces(e.points).some((p) => p.x2 > n.x + 1 && p.x1 < n.x + n.w - 1 && p.y2 > n.y - 1 && p.y1 < n.y + n.h + 1)).map((n) => `${e.key} through ${n.id}`));
    expect(bad).toEqual([]);
  });

  it.each(SCENES)('have words that cover no other words, no box and no other line: %s', (_, scene) => {
    const layout = layoutOf(scene);
    const labels = layout.labels!.map((l) => ({ ...l, x1: l.x - l.w / 2, x2: l.x + l.w / 2, y1: l.y - 8, y2: l.y + 8 }));
    const touch = (a: Piece, b: Piece) => a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
    const bad: string[] = [];
    labels.forEach((a, i) => {
      for (const b of labels.slice(i + 1)) if (touch(a, b)) bad.push(`${a.text} on ${b.text}`);
      for (const n of layout.nodes) if (touch(a, { x1: n.x, x2: n.x + n.w, y1: n.y, y2: n.y + n.h })) bad.push(`${a.text} on ${n.id}`);
      for (const e of layout.edges) if (!a.edges.includes(e.key) && pieces(e.points).some((p) => touch(a, p))) bad.push(`${a.text} on ${e.key}`);
    });
    expect(bad).toEqual([]);
    // every line that has words has them once
    const said = labels.flatMap((l) => l.edges.map((key) => `${key}: ${l.text}`)).sort();
    expect(said).toEqual(layout.edges.filter((e) => e.ve.label).map((e) => `${e.key}: ${e.ve.label}`).sort());
  });

  it.each(SCENES)('are drawn once where they share their way, with all that run there: %s', (_, scene) => {
    const { wires, edges } = layoutOf(scene);
    const all = wires!.map((w) => ({ w, pieces: pieces(w.points) }));
    all.forEach((a, i) => {
      for (const b of all.slice(i + 1)) expect(a.pieces.some((p) => b.pieces.some((q) => onTop(p, q)))).toBe(false);
    });
    const long = (points: Parameters<typeof pieces>[0]) => pieces(points).reduce((n, p) => n + p.x2 - p.x1 + p.y2 - p.y1, 0);
    for (const e of edges) {
      const own = wires!.filter((w) => w.edges.includes(e.key));
      expect(own.reduce((n, w) => n + long(w.points), 0)).toBeCloseTo(long(e.points), 3);
      expect(own.filter((w) => w.end)).toHaveLength(1);
    }
  });

  it.each(SCENES.slice(0, 12))('stay inside the drawing, the same every time: %s', (_, scene) => {
    const layout = layoutOf(scene);
    for (const p of layout.edges.flatMap((e) => e.points)) {
      expect(p.x).toBeLessThan(layout.width);
      expect(p.y).toBeLessThan(layout.height);
    }
    for (const n of layout.nodes) expect([n.x + n.w < layout.width, n.y + n.h < layout.height]).toEqual([true, true]);
    expect(layoutOf(scene)).toEqual(layout);
  });
});

describe('what the lines into one box share', () => {
  it('is one line, one arrow and one label for all that do the same', () => {
    const layout = layoutOf(sceneOf(everyone(4, 4)));
    const into = layout.nodes.filter((n) => n.id.startsWith('user:'));
    expect(into).toHaveLength(4);
    for (const n of into) {
      expect(layout.edges.filter((e) => e.to === n.id)).toHaveLength(4);
      expect(layout.labels!.filter((l) => l.edges.some((key) => key.endsWith(n.id))).map((l) => [l.text, l.edges.length])).toEqual([['selects, reads', 4]]);
    }
  });

  it('is nothing for those that do something else: the box grows until each has its own place', () => {
    const layout = layoutOf(sceneOf(oneRecord()));
    const box = layout.nodes.find((n) => n.id === 'off:t:function:on-bill')!;
    const ends = [...new Set(layout.edges.filter((e) => e.to === box.id).map((e) => e.points.at(-1)!.y))].sort((a, b) => a - b);
    expect(ends).toHaveLength(3);
    ends.slice(1).forEach((y, i) => expect(y - ends[i]).toBeGreaterThanOrEqual(18));
    expect(box.h).toBeGreaterThanOrEqual(TALL_H);
  });
});

describe('a long list of users', () => {
  /** Where the list begins. */
  const leftOf = (system: SystemModel) => layoutOf(sceneOf(system)).nodes.find((n) => n.id.startsWith('user:'))!.x;
  it('is no further away than a short one when all of them use the same records', () => {
    expect(leftOf(everyone(1, 200))).toBe(leftOf(everyone(1, 8)));
    expect(leftOf(everyone(5, 200))).toBe(leftOf(everyone(5, 8)));
  });

  it('is not pushed out of the window when every one uses others', () => {
    const [records, users] = [many('object', 'record', 8), many('function', 'user', 200)];
    const links = users.flatMap((u, i) => records.filter((_, bit) => ((i + 1) >> bit) & 1).map((r) => link(u, 'reads', r, detail({ op: 'find', where: ['a'], fields: ['a'] }))));
    expect(leftOf(model([fn, ...records, ...users], [...records.map(update), ...links]))).toBeLessThan(leftOf(everyone(1, 8)) + 650);
  });
});

describe('a line between two boxes at one height', () => {
  it('is straight', () => {
    const [bill, reader] = [node('object', 'bill'), node('function', 'report')];
    const layout = layoutOf(sceneOf(model([fn, bill, reader], [update(bill), link(reader, 'reads', bill, detail({ op: 'find', fields: ['a'] }))])));
    expect(layout.edges.map((e) => e.points.length)).toEqual([2, 2]);
    expect(layout.wires).toHaveLength(2);
  });
});

describe('a scene with a line that does not run to the right', () => {
  it('is drawn as the System map draws it', () => {
    const scene = sceneOf(oneRecord());
    const back: Scene = { ...scene, lines: [...scene.lines, { from: 'change:t:object:bill', to: fn.id, kind: 'reads', links: [] }] };
    expect(layoutOf(back)).toEqual(columnLayout(back, sceneView(back)));
  });
});

describe('the height at which a line leaves its box', () => {
  const lane = (key: string, y: number, rows: Row[] = []): Lane => ({ key, y, rows });
  const row = (lanes: Lane[]): Row => {
    const r: Row = { key: 'r', y: 0, lanes };
    for (const l of lanes) l.rows.push(r);
    return r;
  };
  const box = { y: 100, h: 44 };

  it('is that of the place it goes to, when it can be', () => {
    const to = lane('to', 110);
    expect(rowY(row([to]), box, [to], [])).toBe(110);
  });

  it('is the middle, when the place is above or below the box', () => {
    const to = lane('to', 300);
    expect(rowY(row([to]), box, [to], [])).toBe(122);
  });

  it('keeps away from what goes in at the other side of the gap, and from the other lines of the box', () => {
    const [to, other] = [lane('to', 300), lane('other', 122)];
    const y = rowY(row([to]), box, [to, other], [130]);
    expect(Math.abs(y - 122)).toBeGreaterThanOrEqual(4);
    expect(Math.abs(y - 130)).toBeGreaterThanOrEqual(6);
    expect(y).toBeGreaterThan(100);
    expect(y).toBeLessThan(144);
  });

  it('is that of one of its places, when all of them have the same sources', () => {
    const [here, below] = [lane('here', 110), lane('below', 300)];
    const [r, other] = [row([here, below]), row([here, below])];
    expect(rowY(r, box, [here, below], [])).toBe(110);
    expect(other.lanes).toEqual(r.lanes);
  });

  it('does not take a place that others share too, while it goes elsewhere as well', () => {
    const [shared, elsewhere] = [lane('shared', 122), lane('elsewhere', 300)];
    row([shared]);
    expect(rowY(row([shared, elsewhere]), box, [shared, elsewhere], [])).not.toBe(122);
  });
});

describe('the order of the upright lines in a gap', () => {
  /** Lines that cross when the uprights stand in this order. */
  const crossings = (trunks: readonly Trunk[]) => {
    const inside = (t: Trunk, y: number) => { const all = [...t.lanes, ...t.rows].map((x) => x.y); return y > Math.min(...all) && y < Math.max(...all); };
    return trunks.reduce((n, a, i) => n + trunks.slice(i + 1).reduce((m, b) => m + a.lanes.filter((l) => inside(b, l.y)).length + b.rows.filter((r) => !a.rows.includes(r) && inside(a, r.y)).length, 0), 0);
  };
  const trunk = (key: string, from: number, ...to: number[]): Trunk => {
    const rows: Row[] = [{ key: `r${key}`, y: from, lanes: [] }];
    return { rows, lanes: to.map((y, i) => ({ key: `${key}${i}`, y, rows })) };
  };

  it('keeps apart what need not cross', () => {
    // both go down: the one that starts higher has to stand further right
    expect(crossings(orderTrunks([trunk('a', 10, 100), trunk('b', 30, 120)]))).toBe(0);
    expect(crossings(orderTrunks([trunk('a', 100, 10), trunk('b', 120, 30)]))).toBe(0);
  });

  it('is never worse than from top to bottom, and does not depend on the order it is given', () => {
    let at = 5;
    const next = (n: number) => (at = (at * 1103515245 + 12345) % 2147483648) % n;
    for (let t = 0; t < 200; t++) {
      const trunks = Array.from({ length: 2 + next(9) }, (_, i) => trunk(`l${i}`, next(400), ...Array.from({ length: 1 + next(3) }, () => next(400))));
      const top = (x: Trunk) => Math.min(...x.lanes.map((l) => l.y));
      const byHeight = [...trunks].sort((a, b) => top(a) - top(b) || (a.lanes[0].key < b.lanes[0].key ? -1 : 1));
      expect(crossings(orderTrunks(trunks))).toBeLessThanOrEqual(crossings(byHeight));
      expect(orderTrunks([...trunks].reverse())).toEqual(orderTrunks(trunks));
    }
  });
});
