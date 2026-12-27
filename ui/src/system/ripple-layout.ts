/**
 * Where the boxes and lines of a function's diagram go.
 *
 * Twelve records that twelve functions use are 144 lines between two columns. They can be followed when they are laid
 * like rails: what leaves a box leaves it as one level line (its row), what does the same to a box goes into it as one
 * (its lane, with one arrow and one label), and where a row and a lane meet, a line turns from one into the other. A line
 * goes on where it bends, never round a sharp corner: two that only cross are not joined. So the drawing says which box
 * goes to which and nothing else, also where lines share their way. Lines that look different (seen, started by saving,
 * same record) never share it.
 *
 * No DOM, and the same scene always gives the same drawing.
 */
import { compareStrings } from '../../../src/model/types';
import { textWidth } from '../measure';
import { CAPTION_H, PAD, columnLayout, stackBoxes, type Scene } from './focus';
import type { ViewEdge, ViewGraph } from './graph';
import { LEAF_H, TALL_H, type SysLayout, type SysPEdge, type SysPNode, type Wire } from './layout';

interface Point {
  x: number;
  y: number;
}

/** A level line out of a box, as far right as the last lane it is joined to. */
export interface Row {
  key: string;
  y: number;
  lanes: Lane[];
}

/** A level line into a box, at `y`, for all that does the same to it. */
export interface Lane {
  key: string;
  y: number;
  label?: string;
  rows: Row[];
}

/** An upright line between rows and lanes. Every one of its rows goes to every one of its lanes. */
export interface Trunk {
  rows: Row[];
  lanes: Lane[];
}

/** From one line into a box to the next: a label fits between them. */
const ENTRY = 18;
/** Between two upright lines; less when there are so many that they would take more than MOST together. */
const APART = 10;
const LEAST_APART = 3;
const MOST = 480;
/** How wide a line turns, where there is room for it. */
const TURN = 6;
/** From a box to the first upright line, and from the arrow's tip to the label. */
const STUB = 16;
const HEAD = 14;
/** What leaves a box stays this far from what goes into the next one, and from what else leaves it. */
const CLEAR = 4;
const PORT = 6;
const MIN_GAP = 64;
/** The size of the words on a line (system.css). */
export const LABEL = 10.5;

const styleOf = (e: ViewEdge) => (e.dashed ? 'dashed' : e.weak ? 'weak' : 'solid');

const sameRows = (a: Lane, b: Lane) => a.rows.length === b.rows.length && a.rows.every((r) => b.rows.includes(r));

/** How high a row leaves its box. `lanes` are all in the gap at the right of it, `taken` the heights of the box's other rows. */
export function rowY(row: Row, box: { y: number; h: number }, lanes: readonly Lane[], taken: readonly number[], want = box.y + box.h / 2): number {
  const middle = box.y + box.h / 2;
  const reach = box.h / 2 - PORT;
  // straight on is best, but only where that is not mistaken for a way to something else
  const straight = (l: Lane) => row.lanes.includes(l) && (l.rows.length === 1 || row.lanes.every((o) => sameRows(o, l)));
  const room = (y: number) => Math.min(9, ...lanes.filter((l) => l.y !== y || !straight(l)).map((l) => Math.abs(l.y - y) / CLEAR), ...taken.map((t) => Math.abs(t - y) / PORT));
  const tries = [...row.lanes.map((l) => l.y), want];
  for (let step = 1; step <= 2 * reach; step++) tries.push(want + step, want - step);
  const inside = tries.filter((y) => Math.abs(y - middle) <= reach);
  return inside.find((y) => room(y) >= 1) ?? inside.reduce((best, y) => (room(y) > room(best) ? y : best), middle);
}

/** The upright lines from left to right, so that few lines cross. */
export function orderTrunks(trunks: readonly Trunk[]): Trunk[] {
  const facts = new Map(
    trunks.map((t) => {
      const ends = t.lanes.map((l) => l.y);
      const all = [...ends, ...t.rows.map((r) => r.y)];
      const first = t.lanes.reduce((a, b) => (b.y < a.y || (b.y === a.y && b.key < a.key) ? b : a));
      return [t, { top: Math.min(...all), bottom: Math.max(...all), first, rows: new Set(t.rows) }] as const;
    }),
  );
  const out = [...trunks].sort((a, b) => facts.get(a)!.first.y - facts.get(b)!.first.y || compareStrings(facts.get(a)!.first.key, facts.get(b)!.first.key));
  const inside = (t: Trunk, y: number) => y > facts.get(t)!.top && y < facts.get(t)!.bottom;
  // `a` left of `b`: what goes from `a` into a box crosses `b`, and the rows of `b` cross `a` unless they are its own too
  const cost = (a: Trunk, b: Trunk) => a.lanes.filter((l) => inside(b, l.y)).length + b.rows.filter((r) => !facts.get(a)!.rows.has(r) && inside(a, r.y)).length;
  // what two of them cost does not depend on the others, so every change makes it less and this ends
  for (let moved = true; moved; ) {
    moved = false;
    for (let i = 1; i < out.length; i++) {
      if (cost(out[i], out[i - 1]) >= cost(out[i - 1], out[i])) continue;
      [out[i - 1], out[i]] = [out[i], out[i - 1]];
      moved = true;
    }
  }
  return out;
}

/** Without the points in the middle of a straight piece. */
const plain = (points: readonly Point[]): Point[] =>
  points.filter((p, i) => {
    const [a, b] = [points[i - 1], points[i + 1]];
    return !a || !b || !((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y));
  });

/** A quarter of a circle from `p` round `corner` to `q`. */
function bend(p: Point, corner: Point, q: Point): Point[] {
  const at = (turn: number): Point => {
    const [a, b] = [1 - Math.sin(turn), 1 - Math.cos(turn)];
    return { x: corner.x + (p.x - corner.x) * a + (q.x - corner.x) * b, y: corner.y + (p.y - corner.y) * a + (q.y - corner.y) * b };
  };
  return [p, ...[1, 2, 3].map((i) => at((i * Math.PI) / 8)), q];
}

/** Every piece once, with all that run there. */
function share(ways: ReadonlyArray<{ key: string; pieces: Point[][] }>): Wire[] {
  const id = (p: Point) => `${p.x},${p.y}`;
  // an upright piece may be gone along both ways
  const idOf = (piece: Point[]) => [id(piece[0]), id(piece.at(-1)!)].sort().join(' ');
  const on = new Map<string, string[]>();
  for (const { key, pieces } of ways) {
    for (const piece of pieces) {
      const have = on.get(idOf(piece));
      if (have) have.push(key);
      else on.set(idOf(piece), [key]);
    }
  }
  const wires: Wire[] = [];
  const drawn = new Set<string>();
  for (const { pieces } of ways) {
    let wire: Wire | undefined;
    pieces.forEach((piece, i) => {
      const edges = on.get(idOf(piece))!;
      if (drawn.has(idOf(piece))) {
        wire = undefined;
        return;
      }
      drawn.add(idOf(piece));
      // the same lines further on: one wire, so that its dashes go on too
      if (wire && wire.edges.length === edges.length && wire.edges.every((key, n) => key === edges[n])) wire.points.push(...piece.slice(1));
      else wires.push((wire = { points: [...piece], edges }));
      if (i === pieces.length - 1) wire.end = true;
    });
  }
  return wires.map((w) => ({ ...w, points: plain(w.points) }));
}

function groupBy<T>(items: Iterable<T>, keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const have = out.get(keyOf(item));
    if (have) have.push(item);
    else out.set(keyOf(item), [item]);
  }
  return out;
}

/** Lines into one box that look and say the same. */
interface Group {
  key: string;
  to: string;
  label?: string;
  edges: ViewEdge[];
  y: number;
}

/** One gap between two columns, with what crosses it. */
interface Gap {
  rows: Map<string, Row & { box?: string }>;
  lanes: Map<string, Lane>;
}

export function rippleLayout(scene: Scene, view: ViewGraph): SysLayout {
  const groups = new Map<string, Group>();
  for (const e of view.edges) {
    const key = `${e.to}\n${styleOf(e)}\n${e.label ?? ''}`;
    const have = groups.get(key);
    if (have) have.edges.push(e);
    else groups.set(key, { key, to: e.to, label: e.label, edges: [e], y: 0 });
  }
  const into = groupBy(groups.values(), (g) => g.to);

  const { cols, widths, boxes, captions, heights } = stackBoxes(scene, (box) => Math.max(box.sub ? TALL_H : LEAF_H, (into.get(box.id)?.length ?? 0) * ENTRY - (ENTRY - 2 * CLEAR)));
  // the function itself has no heading: it stands level with the first box at both sides, so that a line can be straight
  for (const b of boxes) {
    if (scene.captions[b.box.group]) continue;
    b.y += CAPTION_H;
    heights[b.at] += CAPTION_H;
  }
  const at = new Map(boxes.map((b) => [b.box.id, b]));
  // every scene of a ripple runs to the right; the System map's drawing can do any other
  if (!view.edges.every((e) => at.has(e.from) && at.has(e.to) && at.get(e.from)!.at < at.get(e.to)!.at)) return columnLayout(scene, view);

  const middle = (id: string) => at.get(id)!.y + at.get(id)!.h / 2;
  /** Below the last box of a column. */
  const under = (i: number) => heights[i] - PAD;
  for (const [to, list] of into) {
    // in the order in which they arrive: one that passes a column comes from below it
    const from = (e: ViewEdge) => (at.get(e.from)!.at < at.get(to)!.at - 1 ? under(at.get(to)!.at - 1) : middle(e.from));
    const mean = new Map(list.map((g) => [g, g.edges.reduce((sum, e) => sum + from(e), 0) / g.edges.length]));
    list.sort((a, b) => mean.get(a)! - mean.get(b)! || compareStrings(a.key, b.key));
    list.forEach((g, i) => (g.y = middle(to) + (i - (list.length - 1) / 2) * ENTRY));
  }

  // which rows and lanes there are, gap by gap
  const gaps: Gap[] = cols.map(() => ({ rows: new Map(), lanes: new Map() }));
  const rowIn = (gap: number, key: string, box: string | undefined, y: number) => {
    const { rows } = gaps[gap];
    if (!rows.has(key)) rows.set(key, { key, y, lanes: [], box });
    return rows.get(key)!;
  };
  const laneIn = (gap: number, key: string, y: number, label?: string) => {
    const { lanes } = gaps[gap];
    if (!lanes.has(key)) lanes.set(key, { key, y, label, rows: [] });
    return lanes.get(key)!;
  };
  /** Where a row passes a column: below its last box, one under the other. */
  const passes = new Map<string, number>();
  const passY = (col: number, row: string) => {
    const key = `${col}\n${row}`;
    if (!passes.has(key)) {
      const ends = [...groups.values()].filter((g) => at.get(g.to)!.at === col + 1).map((g) => g.y);
      let y = under(col) + CLEAR + PORT;
      while (ends.some((end) => Math.abs(end - y) < CLEAR) || [...passes.values()].some((p) => Math.abs(p - y) < PORT)) y++;
      passes.set(key, y);
    }
    return passes.get(key)!;
  };
  const hops = new Map<string, Array<{ gap: number; row: Row; lane: Lane }>>();
  for (const g of groups.values()) {
    for (const e of g.edges) {
      const [first, last] = [at.get(e.from)!.at, at.get(g.to)!.at - 1];
      const key = `${e.from}\n${styleOf(e)}`;
      const way: Array<{ gap: number; row: Row; lane: Lane }> = [];
      let row: Row = rowIn(first, key, e.from, middle(e.from));
      for (let gap = first; gap <= last; gap++) {
        const lane = gap < last ? laneIn(gap, key, passY(gap + 1, key)) : laneIn(gap, g.key, g.y, g.label);
        if (!lane.rows.includes(row)) {
          lane.rows.push(row);
          row.lanes.push(lane);
        }
        way.push({ gap, row, lane });
        if (gap < last) row = rowIn(gap + 1, key, undefined, lane.y);
      }
      hops.set(e.key, way);
    }
  }

  // how high every row leaves its box, which lanes are needed, and how wide each gap is for that
  const upright = gaps.map(({ rows, lanes }) => {
    const all = [...lanes.values()];
    for (const [id, own] of groupBy(rows.values(), (r) => r.box ?? '')) {
      const box = at.get(id);
      // one that passes the column has its height already
      if (!box) continue;
      const mean = (r: Row) => r.lanes.reduce((sum, l) => sum + l.y, 0) / r.lanes.length;
      own.sort((a, b) => mean(a) - mean(b) || compareStrings(a.key, b.key));
      own.forEach((r, i) => (r.y = rowY(r, box, all, own.slice(0, i).map((o) => o.y), middle(id) + (i - (own.length - 1) / 2) * PORT * 1.5)));
    }
    // lanes with the same rows share one upright: a list of a hundred that use one record is one line with a hundred turns
    const trunks = [...groupBy(all, (l) => l.rows.map((r) => r.key).sort(compareStrings).join('\n\n')).values()].map((same): Trunk => ({ rows: same[0].rows, lanes: same }));
    return orderTrunks(trunks.filter((t) => t.rows.length * t.lanes.length > 1 || t.rows[0].y !== t.lanes[0].y));
  });
  const apart = upright.map((trunks) => Math.max(LEAST_APART, Math.min(APART, Math.floor(MOST / Math.max(1, trunks.length - 1)))));
  const labelW = (text: string) => textWidth(text, LABEL) + 10;
  const lefts: number[] = [];
  let x = PAD;
  widths.forEach((w, i) => {
    lefts.push(x);
    x += w;
    if (i === widths.length - 1) return;
    const words = Math.max(0, ...[...gaps[i].lanes.values()].map((l) => (l.label ? APART + labelW(l.label) : 0)));
    x += Math.max(MIN_GAP, STUB + Math.max(0, upright[i].length - 1) * apart[i] + words + HEAD + 8);
  });
  // where each upright stands, and how wide the turns from a row into it and out of it into a lane are, up (-1) and down (1)
  const trunkOf = new Map<Lane, { x: number; trunk: Trunk }>();
  upright.forEach((trunks, gap) => trunks.forEach((trunk, i) => trunk.lanes.forEach((l) => trunkOf.set(l, { x: lefts[gap] + widths[gap] + STUB + i * apart[gap], trunk }))));
  const nearest = (from: number, all: ReadonlyArray<{ y: number }>, way: number) => Math.min(...all.map((o) => (o.y - from) * way).filter((d) => d > 0));
  const wide = (gap: number, room: number) => Math.min(TURN, apart[gap] - 1, room / 2);

  // what turns off a level or an upright line cuts it there: up to that point it is shared
  const cuts = new Map<string, Set<number>>();
  const cut = (line: string, at: number) => cuts.set(line, (cuts.get(line) ?? new Set()).add(at));
  const ways = view.edges.map((e) => {
    /** Straight ones by the line they are on, turns by themselves. */
    const pieces: Array<{ line?: string; points: Point[] }> = [];
    for (const { gap, row, lane } of hops.get(e.key)!) {
      const [start, end] = [lefts[gap] + widths[gap], lefts[gap + 1]];
      const level = (y: number) => `${gap} ${y}`;
      if (row.y === lane.y) {
        pieces.push({ line: level(row.y), points: [{ x: start, y: row.y }, { x: end, y: row.y }] });
        continue;
      }
      const { x: at, trunk } = trunkOf.get(lane)!;
      const way = Math.sign(lane.y - row.y);
      const [off, on] = [wide(gap, nearest(row.y, trunk.lanes, way)), wide(gap, nearest(lane.y, trunk.rows, -way))];
      const [a, b, c, d] = [{ x: at - off, y: row.y }, { x: at, y: row.y + way * off }, { x: at, y: lane.y - way * on }, { x: at + on, y: lane.y }];
      cut(level(row.y), a.x);
      cut(`| ${at}`, b.y);
      cut(`| ${at}`, c.y);
      cut(level(lane.y), d.x);
      pieces.push({ line: level(row.y), points: [{ x: start, y: row.y }, a] }, { points: bend(a, { x: at, y: row.y }, b) });
      if (b.y !== c.y) pieces.push({ line: `| ${at}`, points: [b, c] });
      pieces.push({ points: bend(c, { x: at, y: lane.y }, d) }, { line: level(lane.y), points: [d, { x: end, y: lane.y }] });
    }
    return { key: e.key, pieces };
  });
  const between = (from: number, to: number, all: Iterable<number>) => [...all].filter((v) => v > Math.min(from, to) && v < Math.max(from, to)).sort((a, b) => (from < to ? a - b : b - a));
  const parted = ways.map(({ key, pieces }) => ({
    key,
    pieces: pieces.flatMap(({ line, points }) => {
      if (line === undefined) return [points];
      const [p, q] = points;
      const stops = p.y === q.y ? between(p.x, q.x, cuts.get(line) ?? []).map((x) => ({ x, y: p.y })) : between(p.y, q.y, cuts.get(line) ?? []).map((y) => ({ x: p.x, y }));
      const all = [p, ...stops, q];
      return all.slice(1).map((to, i) => [all[i], to]);
    }),
  }));

  const vn = new Map(view.nodes.map((n) => [n.id, n]));
  const nodes: SysPNode[] = boxes.map((b) => ({ id: b.box.id, x: lefts[b.at], y: b.y, w: widths[b.at], h: b.h, depth: 0, container: false, vn: vn.get(b.box.id)! }));
  const edges: SysPEdge[] = view.edges.map((e, i) => ({ key: e.key, from: e.from, to: e.to, points: plain(ways[i].pieces.flatMap((piece, n) => (n ? piece.points.slice(1) : piece.points))), ve: e }));
  const labels = [...groups.values()].flatMap((g) => {
    if (!g.label) return [];
    const w = labelW(g.label);
    return [{ text: g.label, x: lefts[at.get(g.to)!.at] - HEAD - w / 2, y: g.y, w, edges: g.edges.map((e) => e.key) }];
  });
  return {
    width: boxes.length ? x + PAD : 0,
    height: Math.max(0, ...heights, ...[...passes.values()].map((y) => y + PAD)),
    nodes,
    edges,
    captions: captions.map((c) => ({ x: lefts[c.at], y: c.y, text: c.text, col: cols[c.at] })),
    labels,
    wires: share(parted),
  };
}
