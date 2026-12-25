import { describe, expect, it } from 'vitest';
import { textWidth } from '../measure';
import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkNode } from 'elkjs/lib/elk-api';
import { IDS, bigModel, twentyModel } from './fixture';
import { buildIndex, buildViewGraph, defaultCollapsed, emptyFilters, isAncestorOf, type ViewGraph } from './graph';
import {
  anchorTransform,
  wordsX,
  arrowHead,
  frameBoxes,
  buildSysElk,
  centerOn,
  fitTransform,
  gridSysLayout,
  inSight,
  layoutSystem,
  midpoint,
  pathFor,
  scrolledTo,
  type ElkRunner,
  type SysLayout,
  type SysPNode,
} from './layout';

describe('moving the drawing', () => {
  it('the wheel stops at the ends', () => {
    // 1000 high in a window of 400: from 20 at the top to -644 at the bottom
    expect(scrolledTo(20, 100, 1000, 400)).toBe(-80);
    expect(scrolledTo(20, -100, 1000, 400)).toBe(20);
    expect(scrolledTo(-600, 100, 1000, 400)).toBe(-644);
    // moved further out by hand: the wheel only brings it back
    expect(scrolledTo(-800, 100, 1000, 400)).toBe(-800);
    expect(scrolledTo(-800, -100, 1000, 400)).toBe(-700);
  });

  it('the wheel does not move what is there as a whole', () => {
    expect(scrolledTo(100, 50, 200, 400)).toBe(100);
  });

  it('a drag leaves some of it in the window', () => {
    expect(inSight(50, 1000, 400)).toBe(50);
    expect(inSight(900, 1000, 400)).toBe(352);
    expect(inSight(-3000, 1000, 400)).toBe(-952);
    expect(inSight(900, 20, 400)).toBe(380);
  });
});

const run: ElkRunner = (g: ElkNode) => new ELK().layout(g) as Promise<ElkNode>;

function viewOf(m = twentyModel(), collapsed: ReadonlySet<string> = new Set()): ViewGraph {
  return buildViewGraph(m, buildIndex(m), { filters: emptyFilters(), collapsed });
}

const inside = (child: SysPNode, parent: SysPNode) =>
  child.x >= parent.x - 0.5 &&
  child.y >= parent.y - 0.5 &&
  child.x + child.w <= parent.x + parent.w + 0.5 &&
  child.y + child.h <= parent.y + parent.h + 0.5;

const overlaps = (a: SysPNode, b: SysPNode) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Distance from a point to a box outline (0 = on it or inside). */
function gap(p: { x: number; y: number }, b: SysPNode): number {
  const dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.w));
  const dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.h));
  return Math.hypot(dx, dy);
}

function checkGeometry(layout: SysLayout, view: ViewGraph): void {
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  expect(byId.size).toBe(view.nodes.length);
  for (const vn of view.nodes) {
    const p = byId.get(vn.id)!;
    if (vn.parent) expect(inside(p, byId.get(vn.parent)!), `${vn.id} inside ${vn.parent}`).toBe(true);
  }
  const siblings = new Map<string | undefined, SysPNode[]>();
  for (const vn of view.nodes) siblings.set(vn.parent, [...(siblings.get(vn.parent) ?? []), byId.get(vn.id)!]);
  for (const list of siblings.values())
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) expect(overlaps(list[i], list[j]), `${list[i].id} / ${list[j].id}`).toBe(false);
  expect(layout.edges).toHaveLength(view.edges.length);
  for (const e of layout.edges) {
    expect(gap(e.points[0], byId.get(e.from)!), `${e.key} starts at its source`).toBeLessThan(2);
    expect(gap(e.points[e.points.length - 1], byId.get(e.to)!), `${e.key} ends at its target`).toBeLessThan(2);
  }
}

describe('buildSysElk', () => {
  it('nests children and never declares an edge between a node and its ancestor', () => {
    const m = twentyModel();
    const idx = buildIndex(m);
    const view = viewOf(m);
    const { elk, edgeSeeds } = buildSysElk(view);
    expect(edgeSeeds.size).toBe(view.edges.length);
    for (const ve of edgeSeeds.values()) {
      expect(isAncestorOf(idx, ve.from, ve.to)).toBe(false);
      expect(isAncestorOf(idx, ve.to, ve.from)).toBe(false);
    }
    const rt = elk.children!.find((c) => c.id === IDS.RT)!;
    const srv = rt.children!.find((c) => c.id === IDS.SRV)!;
    expect(srv.children!.map((c) => c.id)).toEqual([IDS.APP]);
  });
});

describe('layoutSystem', () => {
  it('lays out the hierarchy with ELK in root coordinates', async () => {
    const m = twentyModel();
    const view = viewOf(m);
    const layout = await layoutSystem(view, run);
    expect(layout.fallback).toBeUndefined();
    checkGeometry(layout, view);
    // containers are painted first, outermost first
    expect(layout.nodes[0].id).toBe(IDS.RT);
  });

  it('is deterministic', async () => {
    const m = twentyModel();
    const a = await layoutSystem(viewOf(m), run);
    const b = await layoutSystem(viewOf(m), run);
    expect(b).toEqual(a);
  });

  it('gives a box one line of text, and the room that line needs', async () => {
    const m = twentyModel();
    const layout = await layoutSystem(viewOf(m), run);
    const leaves = layout.nodes.filter((n) => !n.container);
    expect(new Set(leaves.map((n) => n.h))).toEqual(new Set([28]));
    for (const n of leaves) expect(n.w).toBeGreaterThanOrEqual(Math.min(300, textWidth(n.vn.node.name) + 30));
  });

  it('handles a larger collapsed and expanded graph', async () => {
    const m = bigModel(6, 14);
    const collapsed = defaultCollapsed(buildIndex(m));
    const small = await layoutSystem(viewOf(m, collapsed), run);
    checkGeometry(small, viewOf(m, collapsed));
    const full = await layoutSystem(viewOf(m), run);
    expect(full.fallback).toBeUndefined();
    checkGeometry(full, viewOf(m));
  });

  it('returns an empty layout for an empty view', async () => {
    const m = { ...twentyModel(), nodes: [], links: [] };
    expect(await layoutSystem(viewOf(m), run)).toEqual({ width: 0, height: 0, nodes: [], edges: [] });
  });

  it('falls back to a grid when ELK fails', async () => {
    const view = viewOf();
    const layout = await layoutSystem(view, () => Promise.reject(new Error('boom')));
    expect(layout.fallback).toBe(true);
    expect(layout).toEqual(gridSysLayout(view));
    const byId = new Map(layout.nodes.map((n) => [n.id, n]));
    for (const vn of view.nodes) if (vn.parent) expect(inside(byId.get(vn.id)!, byId.get(vn.parent)!)).toBe(true);
    expect(layout.edges).toHaveLength(view.edges.length);
  });
});

describe('geometry helpers', () => {
  const pts = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
  ];

  it('paths, midpoints, arrowheads', () => {
    expect(pathFor(pts)).toBe('M0,0 L100,0 L100,100');
    expect(midpoint(pts)).toEqual({ x: 100, y: 0 });
    const ah = arrowHead(pts, 1.3)!;
    expect(ah.head.startsWith('M100,100')).toBe(true);
    expect(ah.line[ah.line.length - 1].y).toBeLessThan(100);
    expect(arrowHead([{ x: 1, y: 1 }], 1)).toBeNull();
  });

  it('keeps a toggled box in place, nudging it into view', () => {
    const box = { x: 100, y: 50, w: 200, h: 100 };
    expect(anchorTransform(box, 40, 30, 800, 600, 1)).toEqual({ k: 1, x: -60, y: -20 });
    // would stick out on the right: shifted left
    expect(anchorTransform(box, 700, 30, 800, 600, 1).x).toBe(800 - 16 - 200 - 100);
    // wider than the viewport: left edge stays visible
    expect(anchorTransform({ ...box, w: 2000 }, 400, 30, 800, 600, 1).x).toBe(16 - 100);
  });

  it('frames one box or both ends of a link', () => {
    const a = { x: 0, y: 0, w: 100, h: 40 };
    const b = { x: 900, y: 0, w: 100, h: 40 };
    expect(frameBoxes([], 800, 600, 1)).toBeUndefined();
    expect(frameBoxes([a], 800, 600, 1)).toEqual({ k: 1, x: 350, y: 280 });
    // both ends: zoomed out until the pair fits, centred
    const pair = frameBoxes([a, b], 800, 600, 1)!;
    expect(pair.k).toBeCloseTo(768 / 1000);
    expect(a.x * pair.k + pair.x).toBeGreaterThanOrEqual(15.9);
    expect((b.x + b.w) * pair.k + pair.x).toBeLessThanOrEqual(784.1);
    // too far apart to stay readable: show the first end
    expect(frameBoxes([a, { ...b, x: 9000 }], 800, 600, 1)).toEqual({ k: 1, x: 350, y: 280 });
    // a box wider than the viewport shows its left edge
    expect(frameBoxes([{ ...a, w: 2000 }], 800, 600, 1)!.x).toBe(16);
  });

  it('fits and centres', () => {
    expect(fitTransform(1000, 500, 500, 500).k).toBeCloseTo(0.476, 3);
    expect(fitTransform(100, 100, 800, 800).k).toBe(1.25);
    expect(centerOn({ x: 90, y: 40, w: 20, h: 20 }, 400, 300, 2)).toEqual({ k: 2, x: 0, y: 50 });
  });
});

describe('the words on a line', () => {
  it('move no further than needed to keep off the boxes at both sides', () => {
    expect(wordsX(150, [100, 210], 40)).toBe(150);
    expect(wordsX(205, [100, 210], 40)).toBe(186);
    expect(wordsX(101, [100, 210], 40)).toBe(124);
    // no room for them: over both boxes by as much
    expect(wordsX(101, [100, 210], 200)).toBe(155);
    expect(wordsX(7, undefined, 200)).toBe(7);
  });
});
