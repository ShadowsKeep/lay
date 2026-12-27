/**
 * System topology layout: ViewGraph -> ELK JSON (layered, hierarchical: expanded nodes are
 * containers) -> positioned boxes and routed edges in root coordinates. Pure except for
 * `layoutSystem`, which takes the ELK runner as a parameter (tests pass the bundled ELK in node).
 */
import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api';
import { attrLine, truncateText, type ViewEdge, type ViewGraph, type ViewNode } from './graph';
import { textWidth } from '../measure';
import { nodeMarker } from './present';

export interface Point {
  x: number;
  y: number;
}

export interface SysPNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  container: boolean;
  vn: ViewNode;
}

export interface SysPEdge {
  key: string;
  from: string;
  to: string;
  points: Point[];
  ve: ViewEdge;
  /** Where the line's label goes. */
  labelAt?: Point;
  /** From where to where no box is in the way of the words. */
  labelRoom?: readonly [number, number];
}

/** A piece of line that is drawn once, for all the lines that run there. */
export interface Wire {
  points: Point[];
  /** Keys of those lines. */
  edges: string[];
  /** It goes into a box: an arrow stands there. */
  end?: boolean;
}

export interface SysLayout {
  width: number;
  height: number;
  /** Containers (outermost first), then leaves: paint order. */
  nodes: SysPNode[];
  edges: SysPEdge[];
  /** ELK failed; deterministic grid used instead. */
  fallback?: boolean;
  /** Column headings of the focus views. */
  captions?: Array<{ x: number; y: number; text: string; col: number }>;
  /** Of a drawing whose lines share their way (a function's diagram): what is drawn, piece by piece. */
  wires?: Wire[];
  /** The words on such lines, once for all that say the same; `x` and `y` are the middle. */
  labels?: Array<{ text: string; x: number; y: number; w: number; edges: string[] }>;
}

/** A box with a name, and one with a second line below it. */
export const LEAF_H = 28;
export const TALL_H = 44;
export const HEADER_H = 28;
/** Where the name starts: after the icon. */
export const NAME_X = 30;
export const SMALL = 12;
export const MAX_NAME = 40;
const MAX_ATTR = 28;
const PAD_X = 10;

export const ROOT_ID = '__lay_system_root__';

export function nodeLabel(vn: ViewNode): string {
  return truncateText(vn.node.name || vn.id, MAX_NAME);
}

/** What stands at the right in a box: how many are in it while it is closed, and how many problems it has. */
export function boxEnd(vn: ViewNode): { more?: string; marker?: { text: string; level: string; title: string }; w: number } {
  const more = vn.collapsed ? `+${vn.hiddenCount}` : undefined;
  const marker = nodeMarker(vn) ?? undefined;
  const turn = vn.expandable || vn.collapsed ? 16 : 0;
  return { more, marker, w: (more ? textWidth(more, SMALL) + 8 : 0) + (marker ? textWidth(marker.text, SMALL) + 8 : 0) + turn };
}

export function leafSize(vn: ViewNode): { w: number; h: number } {
  const w = Math.ceil(NAME_X + textWidth(nodeLabel(vn)) + boxEnd(vn).w + PAD_X);
  return { w: Math.max(72, Math.min(340, w)), h: LEAF_H };
}

/** The second text in the head of an open box. */
export const headText = (vn: ViewNode): string => truncateText(attrLine(vn.node), MAX_ATTR);

export function headerWidth(vn: ViewNode): number {
  const text = headText(vn);
  return Math.max(120, Math.ceil(NAME_X + textWidth(nodeLabel(vn)) + (text ? 10 + textWidth(text, SMALL) : 0) + boxEnd(vn).w + PAD_X));
}

export function rootLayoutOptions(nodeCount: number): Record<string, string> {
  const speed: Record<string, string> =
    nodeCount > 80
      ? {
          'elk.layered.thoroughness': nodeCount > 160 ? '1' : '3',
          'elk.layered.crossingMinimization.greedySwitch.type': 'OFF',
          'elk.layered.crossingMinimization.greedySwitchHierarchical.type': 'OFF',
        }
      : { 'elk.layered.thoroughness': '7' };
  return {
    ...speed,
    'elk.algorithm': 'layered',
    'elk.direction': 'RIGHT',
    'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
    'elk.json.shapeCoords': 'ROOT',
    'elk.json.edgeCoords': 'ROOT',
    'elk.edgeRouting': 'ORTHOGONAL',
    'elk.padding': '[top=16,left=16,bottom=16,right=16]',
    'elk.spacing.nodeNode': '16',
    'elk.spacing.edgeNode': '12',
    'elk.spacing.edgeEdge': '6',
    'elk.spacing.componentComponent': '32',
    'elk.layered.spacing.nodeNodeBetweenLayers': '54',
    'elk.layered.spacing.edgeNodeBetweenLayers': '14',
    'elk.layered.spacing.edgeEdgeBetweenLayers': '6',
    'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  };
}

function containerOptions(minW: number, minH: number): Record<string, string> {
  return {
    'elk.direction': 'RIGHT',
    'elk.padding': `[top=${HEADER_H + 12},left=12,bottom=12,right=12]`,
    'elk.nodeSize.constraints': '[MINIMUM_SIZE]',
    'elk.nodeSize.minimum': `(${minW},${minH})`,
    'elk.spacing.nodeNode': '14',
    'elk.layered.spacing.nodeNodeBetweenLayers': '44',
  };
}

export interface SysElkBuild {
  elk: ElkNode;
  /** ELK edge id -> view edge. */
  edgeSeeds: Map<string, ViewEdge>;
  nodeCount: number;
}

export function buildSysElk(view: ViewGraph): SysElkBuild {
  const elkById = new Map<string, ElkNode>();
  for (const vn of view.nodes) {
    if (vn.container) {
      elkById.set(vn.id, { id: vn.id, children: [], layoutOptions: containerOptions(headerWidth(vn), HEADER_H + 24) });
    } else {
      const s = leafSize(vn);
      elkById.set(vn.id, { id: vn.id, width: s.w, height: s.h });
    }
  }
  const root: ElkNode = { id: ROOT_ID, layoutOptions: rootLayoutOptions(view.nodes.length), children: [], edges: [] };
  // view.nodes is parent-before-child, so parents exist when children are attached.
  for (const vn of view.nodes) {
    const el = elkById.get(vn.id)!;
    const parentEl = vn.parent ? elkById.get(vn.parent) : undefined;
    if (parentEl?.children) parentEl.children.push(el);
    else root.children!.push(el);
  }
  const edgeSeeds = new Map<string, ViewEdge>();
  const elkEdges: ElkExtendedEdge[] = [];
  let i = 0;
  for (const e of view.edges) {
    if (e.from === e.to || !elkById.has(e.from) || !elkById.has(e.to)) continue;
    const id = `se${i++}`;
    elkEdges.push({ id, sources: [e.from], targets: [e.to] });
    edgeSeeds.set(id, e);
  }
  root.edges = elkEdges;
  return { elk: root, edgeSeeds, nodeCount: view.nodes.length };
}

export function readSysLayout(result: ElkNode, view: ViewGraph, build: SysElkBuild): SysLayout {
  const byId = new Map(view.nodes.map((n) => [n.id, n] as const));
  const containers: SysPNode[] = [];
  const leaves: SysPNode[] = [];
  const walk = (el: ElkNode, depth: number) => {
    for (const c of el.children ?? []) {
      const vn = byId.get(c.id);
      if (vn) {
        const p: SysPNode = { id: c.id, x: c.x ?? 0, y: c.y ?? 0, w: c.width ?? 0, h: c.height ?? 0, depth, container: vn.container, vn };
        (vn.container ? containers : leaves).push(p);
      }
      walk(c, depth + 1);
    }
  };
  walk(result, 0);
  containers.sort((a, b) => a.depth - b.depth);
  const nodeIndex = new Map([...containers, ...leaves].map((p) => [p.id, p] as const));
  const edges: SysPEdge[] = [];
  const routed = new Set<string>();
  for (const e of (result.edges ?? []) as ElkExtendedEdge[]) {
    const ve = build.edgeSeeds.get(e.id);
    if (!ve) continue;
    const points: Point[] = [];
    for (const s of e.sections ?? []) {
      const last = points[points.length - 1];
      if (!last || last.x !== s.startPoint.x || last.y !== s.startPoint.y) points.push({ x: s.startPoint.x, y: s.startPoint.y });
      for (const b of s.bendPoints ?? []) points.push({ x: b.x, y: b.y });
      points.push({ x: s.endPoint.x, y: s.endPoint.y });
    }
    if (points.length < 2) continue;
    routed.add(e.id);
    edges.push({ key: ve.key, from: ve.from, to: ve.to, points, ve });
  }
  for (const [id, ve] of build.edgeSeeds) {
    if (routed.has(id)) continue;
    const a = nodeIndex.get(ve.from);
    const b = nodeIndex.get(ve.to);
    if (a && b) edges.push({ key: ve.key, from: ve.from, to: ve.to, points: straightPoints(a, b), ve });
  }
  edges.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { width: result.width ?? 0, height: result.height ?? 0, nodes: [...containers, ...leaves], edges };
}

// ------------------------------------------------------------------ fallback grid

export function clipToBox(a: { x: number; y: number; w: number; h: number }, target: Point): Point {
  const cx = a.x + a.w / 2;
  const cy = a.y + a.h / 2;
  const dx = target.x - cx;
  const dy = target.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const sx = dx !== 0 ? a.w / 2 / Math.abs(dx) : Infinity;
  const sy = dy !== 0 ? a.h / 2 / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return { x: cx + dx * s, y: cy + dy * s };
}

export function straightPoints(a: SysPNode, b: SysPNode): Point[] {
  const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  return [clipToBox(a, cb), clipToBox(b, ca)];
}

/** Deterministic grid layout used when ELK fails. */
export function gridSysLayout(view: ViewGraph): SysLayout {
  const kids = new Map<string | undefined, ViewNode[]>();
  for (const vn of view.nodes) {
    const list = kids.get(vn.parent) ?? [];
    list.push(vn);
    kids.set(vn.parent, list);
  }
  const placed = new Map<string, SysPNode>();
  const offsets = new Map<string, Point>();
  const GAP = 16;
  const size = (vn: ViewNode, depth: number): { w: number; h: number } => {
    const children = vn.container ? kids.get(vn.id) ?? [] : [];
    if (!children.length) {
      const s = vn.container ? { w: headerWidth(vn), h: HEADER_H + 24 } : leafSize(vn);
      placed.set(vn.id, { id: vn.id, x: 0, y: 0, w: s.w, h: s.h, depth, container: vn.container, vn });
      return s;
    }
    const inner = pack(children, depth + 1);
    const w = Math.max(headerWidth(vn), inner.w + 24);
    const h = inner.h + HEADER_H + 24;
    placed.set(vn.id, { id: vn.id, x: 0, y: 0, w, h, depth, container: true, vn });
    return { w, h };
  };
  const pack = (list: ViewNode[], depth: number): { w: number; h: number } => {
    const sizes = list.map((vn) => ({ vn, ...size(vn, depth) }));
    const area = sizes.reduce((a, s) => a + s.w * s.h, 0);
    const rowW = Math.max(320, Math.sqrt(area) * 1.6);
    let x = 0;
    let y = 0;
    let rowH = 0;
    let maxW = 0;
    for (const s of sizes) {
      if (x > 0 && x + s.w > rowW) {
        x = 0;
        y += rowH + GAP;
        rowH = 0;
      }
      offsets.set(s.vn.id, { x, y });
      x += s.w + GAP;
      rowH = Math.max(rowH, s.h);
      maxW = Math.max(maxW, x - GAP);
    }
    return { w: maxW, h: y + rowH };
  };
  const top = pack(kids.get(undefined) ?? [], 0);
  const place = (list: ViewNode[], ox: number, oy: number) => {
    for (const vn of list) {
      const off = offsets.get(vn.id) ?? { x: 0, y: 0 };
      const p = placed.get(vn.id)!;
      p.x = ox + off.x;
      p.y = oy + off.y;
      if (vn.container) place(kids.get(vn.id) ?? [], p.x + 12, p.y + HEADER_H + 12);
    }
  };
  place(kids.get(undefined) ?? [], 16, 16);
  const all = [...placed.values()];
  const containers = all.filter((p) => p.container).sort((a, b) => a.depth - b.depth);
  const leaves = all.filter((p) => !p.container);
  const edges: SysPEdge[] = [];
  for (const ve of view.edges) {
    const a = placed.get(ve.from);
    const b = placed.get(ve.to);
    if (!a || !b || a === b) continue;
    edges.push({ key: ve.key, from: ve.from, to: ve.to, points: straightPoints(a, b), ve });
  }
  return { width: top.w + 32, height: top.h + 32, nodes: [...containers, ...leaves], edges, fallback: true };
}

export type ElkRunner = (graph: ElkNode) => Promise<ElkNode>;

/** Full layout with grid fallback on ELK failure. */
export async function layoutSystem(view: ViewGraph, run: ElkRunner): Promise<SysLayout> {
  if (!view.nodes.length) return { width: 0, height: 0, nodes: [], edges: [] };
  const build = buildSysElk(view);
  try {
    const result = await run(build.elk);
    return readSysLayout(result, view, build);
  } catch {
    return gridSysLayout(view);
  }
}

// ------------------------------------------------------------------ geometry

function r(n: number): number {
  return Math.round(n * 10) / 10;
}

export function pathFor(points: readonly Point[]): string {
  if (!points.length) return '';
  let d = `M${r(points[0].x)},${r(points[0].y)}`;
  for (let i = 1; i < points.length; i++) d += ` L${r(points[i].x)},${r(points[i].y)}`;
  return d;
}

/** Arrowhead triangle at the polyline end, plus the polyline shortened so the stroke does not poke through. */
export function arrowHead(points: readonly Point[], strokeW: number): { line: Point[]; head: string } | null {
  if (points.length < 2) return null;
  const end = points[points.length - 1];
  let i = points.length - 2;
  while (i >= 0 && points[i].x === end.x && points[i].y === end.y) i--;
  if (i < 0) return null;
  const prev = points[i];
  const dx = end.x - prev.x;
  const dy = end.y - prev.y;
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  const headLen = Math.max(6, strokeW * 2.4);
  const halfW = Math.max(3, strokeW * 1.35);
  const bx = end.x - ux * headLen;
  const by = end.y - uy * headLen;
  const nx = -uy;
  const ny = ux;
  const head = `M${r(end.x)},${r(end.y)} L${r(bx + nx * halfW)},${r(by + ny * halfW)} L${r(bx - nx * halfW)},${r(by - ny * halfW)} Z`;
  const cut = Math.min(headLen * 0.7, len * 0.9);
  const line = points.slice(0, i + 1).map((p) => ({ x: p.x, y: p.y }));
  line.push({ x: end.x - ux * cut, y: end.y - uy * cut });
  return { line, head };
}

/** Point at half the polyline's length (label / status marker anchor). */
export function midpoint(points: readonly Point[]): Point {
  if (!points.length) return { x: 0, y: 0 };
  if (points.length === 1) return { ...points[0] };
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  let half = total / 2;
  for (let i = 1; i < points.length; i++) {
    const seg = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    if (seg >= half && seg > 0) {
      const t = half / seg;
      return { x: points[i - 1].x + (points[i].x - points[i - 1].x) * t, y: points[i - 1].y + (points[i].y - points[i - 1].y) * t };
    }
    half -= seg;
  }
  return { ...points[points.length - 1] };
}

export function fitTransform(w: number, h: number, vw: number, vh: number, maxScale = 1.25): { x: number; y: number; k: number } {
  if (w <= 0 || h <= 0 || vw <= 0 || vh <= 0) return { x: 0, y: 0, k: 1 };
  const margin = 24;
  const k = Math.max(0.03, Math.min(maxScale, (vw - margin) / w, (vh - margin) / h));
  return { x: (vw - w * k) / 2, y: (vh - h * k) / 2, k };
}

/** Where the wheel takes a drawing of `size` along one side of a window of `room`: to its ends, with space for the key at the bottom, and no further. */
export function scrolledTo(at: number, by: number, size: number, room: number, before = 20, after = 44): number {
  const end = room - after - size;
  return end >= before ? at : Math.max(Math.min(at, end), Math.min(Math.max(at, before), at - by));
}

/** Leaves at least a corner of the drawing in the window. */
export function inSight(at: number, size: number, room: number, least = 48): number {
  const some = Math.min(least, size);
  return Math.min(room - some, Math.max(some - size, at));
}

/** The middle of the words on a line, moved no further than needed to keep them off the boxes at both sides. */
export function wordsX(x: number, room: readonly [number, number] | undefined, w: number): number {
  if (!room) return x;
  const [from, to] = [room[0] + w / 2 + 4, room[1] - w / 2 - 4];
  return from > to ? (from + to) / 2 : Math.min(to, Math.max(from, x));
}

/**
 * After a box was expanded or collapsed: keep its top-left where it was on screen (`sx`, `sy`) at the
 * same zoom, then nudge left / up as far as needed (and possible) so the new box is in view.
 */
export function anchorTransform(
  b: { x: number; y: number; w: number; h: number },
  sx: number,
  sy: number,
  vw: number,
  vh: number,
  k: number,
): { x: number; y: number; k: number } {
  const margin = 16;
  const place = (at: number, size: number, view: number) => Math.max(margin, Math.min(at, view - margin - size));
  return { k, x: place(sx, b.w * k, vw) - b.x * k, y: place(sy, b.h * k, vh) - b.y * k };
}

/**
 * Show one box, or both ends of a link: centre the union of `boxes` at zoom `k`, zooming out (never
 * below a readable 0.35) until it fits. A union that cannot fit falls back to the first box; a single box
 * bigger than the viewport shows its top-left (its header), not its middle.
 */
export function frameBoxes(
  boxes: ReadonlyArray<{ x: number; y: number; w: number; h: number }>,
  vw: number,
  vh: number,
  k: number,
): { x: number; y: number; k: number } | undefined {
  const first = boxes[0];
  if (!first || vw <= 0 || vh <= 0) return undefined;
  const margin = 16;
  if (boxes.length > 1) {
    const x = Math.min(...boxes.map((b) => b.x));
    const y = Math.min(...boxes.map((b) => b.y));
    const union = { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
    const fitK = Math.min(k, (vw - 2 * margin) / union.w, (vh - 2 * margin) / union.h);
    if (fitK >= 0.35) return centerOn(union, vw, vh, fitK);
  }
  const t = centerOn(first, vw, vh, k);
  if (first.w * k > vw) t.x = margin - first.x * k;
  if (first.h * k > vh) t.y = margin - first.y * k;
  return t;
}

/** Transform that centres box `b` at scale k (clamped to [minK, current k] sensible range). */
export function centerOn(b: { x: number; y: number; w: number; h: number }, vw: number, vh: number, k: number): { x: number; y: number; k: number } {
  return { k, x: vw / 2 - (b.x + b.w / 2) * k, y: vh / 2 - (b.y + b.h / 2) * k };
}
