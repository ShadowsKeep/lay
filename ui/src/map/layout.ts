/**
 * Map layout: AggregateGraph -> ELK JSON graph (hierarchical, expanded nodes are containers)
 * -> positioned nodes/edges in absolute (root) coordinates. Pure: no DOM, no ELK instance.
 */
import { textWidth } from '../measure';
import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api';
import type { AggregateEdge, AggregateGraph, AggregateNode } from '../../../src/model/api';
import { fmtCompact, idTouchesFiles, isStructureKind, truncate } from '../util';

export interface Point {
  x: number;
  y: number;
}

export type EdgeStatus = 'added' | 'removed' | 'changed';

/** Diff overlay annotation for an edge (structure-level before/after relation counts). */
export interface EdgeDiffInfo {
  status: EdgeStatus;
  before: number;
  after: number;
}

/** An edge that exists only in the diff baseline (drawn dashed). */
export interface ExtraEdge {
  from: string;
  to: string;
  info: EdgeDiffInfo;
}

export interface LayoutInput {
  graph: AggregateGraph;
  extraEdges?: ExtraEdge[];
}

export interface PNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  /** Drawn as a container (expanded node). */
  container: boolean;
  node: AggregateNode;
}

export interface PEdge {
  /** Stable key: the aggregate edge id, or `removed:${from}->${to}` for baseline-only edges. */
  key: string;
  from: string;
  to: string;
  points: Point[];
  edge: AggregateEdge | null;
  extra?: ExtraEdge;
}

export interface MapLayout {
  width: number;
  height: number;
  /** Containers first (outermost first), then leaves: paint order. */
  nodes: PNode[];
  edges: PEdge[];
  /** True when ELK failed and the simple grid fallback was used. */
  fallback?: boolean;
}

// ------------------------------------------------------------------ sizing

export const LEAF_H = 28;
export const HEADER_H = 28;
export const MAX_NAME = 40;
/** Where the name starts, after the icon. */
export const NAME_X = 30;
const SMALL = 12;

export function displayName(n: AggregateNode): string {
  return truncate(n.name || n.id, MAX_NAME);
}

/** How much is in an opened box, beside its name. */
export function headerCounts(n: AggregateNode): string {
  if (n.kind === 'external') return '';
  if (isStructureKind(n.kind)) return `${fmtCompact(n.files)} ${n.files === 1 ? 'file' : 'files'}`;
  return n.symbols ? `${fmtCompact(n.symbols)} inside` : '';
}

/** One line: the icon, the name, and an arrow when there is more in it. */
export function leafSize(n: AggregateNode): { w: number; h: number } {
  return { w: Math.ceil(NAME_X + textWidth(displayName(n)) + (n.expandable ? 26 : 10)), h: LEAF_H };
}

export function headerWidth(n: AggregateNode): number {
  return Math.ceil(NAME_X + textWidth(displayName(n)) + 10 + textWidth(headerCounts(n), SMALL) + 30);
}

// ------------------------------------------------------------------ ELK graph

export const ROOT_ID = '__lay_root__';

export interface ElkBuild {
  elk: ElkNode;
  /** ELK edge id -> PEdge seed (without points). */
  edgeSeeds: Map<string, Omit<PEdge, 'points'>>;
  nodeCount: number;
}

/** Resolve each node's drawable parent: its container if present in the graph (cycle-safe). */
/** The boxes that hold these files, each the innermost one that is drawn. */
export function touchedBy(nodes: readonly AggregateNode[], files: readonly string[]): Set<string> {
  const touched = nodes.filter((n) => idTouchesFiles(n.id, files)).map((n) => n.id);
  const parents = resolveParents(nodes);
  const around = new Set<string>();
  for (const id of touched) for (let p = parents.get(id); p && !around.has(p); p = parents.get(p)) around.add(p);
  return new Set(touched.filter((id) => !around.has(id)));
}

export function resolveParents(nodes: readonly AggregateNode[]): Map<string, string | undefined> {
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const out = new Map<string, string | undefined>();
  for (const n of nodes) {
    const c = n.container;
    if (!c || c === n.id || !byId.has(c)) {
      out.set(n.id, undefined);
      continue;
    }
    // Guard against container cycles in malformed data.
    const seen = new Set<string>([n.id]);
    let cur: string | undefined = c;
    let ok = true;
    while (cur) {
      if (seen.has(cur)) {
        ok = false;
        break;
      }
      seen.add(cur);
      const p: AggregateNode | undefined = byId.get(cur);
      const next: string | undefined = p?.container;
      cur = next && byId.has(next) && next !== cur ? next : undefined;
    }
    out.set(n.id, ok ? c : undefined);
  }
  return out;
}

/**
 * Root layout options. Large graphs trade crossing-minimisation quality for speed
 * (measured: ~140 nodes / ~400 cross-hierarchy edges drops from ~3 s to ~0.6 s warm).
 */
export function rootLayoutOptions(nodeCount: number): Record<string, string> {
  const speed: Record<string, string> =
    nodeCount > 60
      ? {
          'elk.layered.thoroughness': nodeCount > 120 ? '1' : '3',
          'elk.layered.crossingMinimization.greedySwitch.type': 'OFF',
          'elk.layered.crossingMinimization.greedySwitchHierarchical.type': 'OFF',
          'elk.layered.mergeEdges': 'true',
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
    'elk.spacing.nodeNode': '14',
    'elk.spacing.edgeNode': '10',
    'elk.spacing.edgeEdge': '5',
    'elk.spacing.componentComponent': '28',
    'elk.layered.spacing.nodeNodeBetweenLayers': '42',
    'elk.layered.spacing.edgeNodeBetweenLayers': '12',
    'elk.layered.spacing.edgeEdgeBetweenLayers': '5',
    'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  };
}

function containerLayoutOptions(minW: number, minH: number): Record<string, string> {
  return {
    'elk.direction': 'RIGHT',
    'elk.padding': `[top=${HEADER_H + 10},left=10,bottom=10,right=10]`,
    'elk.nodeSize.constraints': '[MINIMUM_SIZE]',
    'elk.nodeSize.minimum': `(${minW},${minH})`,
    'elk.spacing.nodeNode': '12',
    'elk.layered.spacing.nodeNodeBetweenLayers': '36',
  };
}

export function buildElkGraph(input: LayoutInput): ElkBuild {
  const nodes = input.graph.nodes ?? [];
  const parents = resolveParents(nodes);
  const childCount = new Map<string, number>();
  for (const n of nodes) {
    const p = parents.get(n.id);
    if (p) childCount.set(p, (childCount.get(p) ?? 0) + 1);
  }
  const elkById = new Map<string, ElkNode>();
  for (const n of nodes) {
    const hasKids = (childCount.get(n.id) ?? 0) > 0;
    if (hasKids) {
      const minW = headerWidth(n);
      elkById.set(n.id, {
        id: n.id,
        children: [],
        layoutOptions: containerLayoutOptions(minW, HEADER_H + 20),
      });
    } else if (n.expanded) {
      // Expanded but nothing visible inside: draw as an empty container.
      elkById.set(n.id, { id: n.id, width: headerWidth(n), height: HEADER_H + 22 });
    } else {
      const s = leafSize(n);
      elkById.set(n.id, { id: n.id, width: s.w, height: s.h });
    }
  }
  const root: ElkNode = {
    id: ROOT_ID,
    layoutOptions: rootLayoutOptions(nodes.length),
    children: [],
    edges: [],
  };
  for (const n of nodes) {
    const el = elkById.get(n.id)!;
    const p = parents.get(n.id);
    const parentEl = p ? elkById.get(p) : undefined;
    if (parentEl && parentEl.children) parentEl.children.push(el);
    else root.children!.push(el);
  }

  const edgeSeeds = new Map<string, Omit<PEdge, 'points'>>();
  const elkEdges: ElkExtendedEdge[] = [];
  let i = 0;
  for (const e of input.graph.edges ?? []) {
    if (!e || e.from === e.to || !elkById.has(e.from) || !elkById.has(e.to)) continue;
    const id = `e${i++}`;
    elkEdges.push({ id, sources: [e.from], targets: [e.to] });
    edgeSeeds.set(id, { key: e.id || `${e.from}->${e.to}`, from: e.from, to: e.to, edge: e });
  }
  for (const x of input.extraEdges ?? []) {
    if (x.from === x.to || !elkById.has(x.from) || !elkById.has(x.to)) continue;
    const id = `e${i++}`;
    elkEdges.push({ id, sources: [x.from], targets: [x.to] });
    edgeSeeds.set(id, { key: `removed:${x.from}->${x.to}`, from: x.from, to: x.to, edge: null, extra: x });
  }
  root.edges = elkEdges;
  return { elk: root, edgeSeeds, nodeCount: nodes.length };
}

/** Read an ELK result (ROOT coordinates) back into a MapLayout. */
export function readLayout(result: ElkNode, input: LayoutInput, build: ElkBuild): MapLayout {
  const byId = new Map((input.graph.nodes ?? []).map((n) => [n.id, n] as const));
  const containers: PNode[] = [];
  const leaves: PNode[] = [];
  const walk = (el: ElkNode, depth: number) => {
    for (const c of el.children ?? []) {
      const n = byId.get(c.id);
      if (n) {
        const isContainer = (c.children?.length ?? 0) > 0 || n.expanded;
        const p: PNode = {
          id: c.id,
          x: c.x ?? 0,
          y: c.y ?? 0,
          w: c.width ?? 0,
          h: c.height ?? 0,
          depth,
          container: isContainer,
          node: n,
        };
        (isContainer ? containers : leaves).push(p);
      }
      walk(c, depth + 1);
    }
  };
  walk(result, 0);
  containers.sort((a, b) => a.depth - b.depth);
  const edges: PEdge[] = [];
  for (const e of (result.edges ?? []) as ElkExtendedEdge[]) {
    const seed = build.edgeSeeds.get(e.id);
    if (!seed) continue;
    const points: Point[] = [];
    for (const s of e.sections ?? []) {
      if (!points.length || points[points.length - 1].x !== s.startPoint.x || points[points.length - 1].y !== s.startPoint.y)
        points.push({ x: s.startPoint.x, y: s.startPoint.y });
      for (const b of s.bendPoints ?? []) points.push({ x: b.x, y: b.y });
      points.push({ x: s.endPoint.x, y: s.endPoint.y });
    }
    edges.push({ ...seed, points });
  }
  // Edges ELK did not route (should not happen): straight lines between boxes.
  const routed = new Set(edges.map((e) => e.key));
  const nodeIndex = new Map([...containers, ...leaves].map((p) => [p.id, p] as const));
  for (const seed of build.edgeSeeds.values()) {
    if (routed.has(seed.key)) continue;
    const a = nodeIndex.get(seed.from);
    const b = nodeIndex.get(seed.to);
    if (a && b) edges.push({ ...seed, points: straightPoints(a, b) });
  }
  return {
    width: result.width ?? 0,
    height: result.height ?? 0,
    nodes: [...containers, ...leaves],
    edges,
  };
}

// ------------------------------------------------------------------ fallback

/** Clip the segment from the centre of `a` toward `target` at a's border. */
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

export function straightPoints(a: PNode, b: PNode): Point[] {
  const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  return [clipToBox(a, cb), clipToBox(b, ca)];
}

/**
 * Deterministic grid layout used when ELK fails: containers pack their children in rows,
 * edges are straight lines between box borders.
 */
export function gridLayout(input: LayoutInput): MapLayout {
  const nodes = input.graph.nodes ?? [];
  const parents = resolveParents(nodes);
  const kids = new Map<string | undefined, AggregateNode[]>();
  for (const n of nodes) {
    const p = parents.get(n.id);
    const list = kids.get(p) ?? [];
    list.push(n);
    kids.set(p, list);
  }
  const placed = new Map<string, PNode>();
  const GAP = 14;
  const size = (n: AggregateNode, depth: number): { w: number; h: number } => {
    const children = kids.get(n.id) ?? [];
    if (!children.length) {
      const s = n.expanded ? { w: headerWidth(n), h: HEADER_H + 22 } : leafSize(n);
      placed.set(n.id, { id: n.id, x: 0, y: 0, w: s.w, h: s.h, depth, container: n.expanded, node: n });
      return s;
    }
    const inner = pack(children, depth + 1);
    const w = Math.max(headerWidth(n), inner.w + 20);
    const h = inner.h + HEADER_H + 20;
    placed.set(n.id, { id: n.id, x: 0, y: 0, w, h, depth, container: true, node: n });
    return { w, h };
  };
  const offsets = new Map<string, Point>();
  const pack = (list: AggregateNode[], depth: number): { w: number; h: number } => {
    const sizes = list.map((n) => ({ n, ...size(n, depth) }));
    const totalArea = sizes.reduce((a, s) => a + s.w * s.h, 0);
    const rowW = Math.max(300, Math.sqrt(totalArea) * 1.6);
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
      offsets.set(s.n.id, { x, y });
      x += s.w + GAP;
      rowH = Math.max(rowH, s.h);
      maxW = Math.max(maxW, x - GAP);
    }
    return { w: maxW, h: y + rowH };
  };
  const top = pack(kids.get(undefined) ?? [], 0);
  // Resolve absolute positions top-down.
  const place = (list: AggregateNode[], ox: number, oy: number) => {
    for (const n of list) {
      const off = offsets.get(n.id) ?? { x: 0, y: 0 };
      const p = placed.get(n.id)!;
      p.x = ox + off.x;
      p.y = oy + off.y;
      place(kids.get(n.id) ?? [], p.x + 10, p.y + HEADER_H + 10);
    }
  };
  place(kids.get(undefined) ?? [], 16, 16);
  const all = [...placed.values()];
  const containers = all.filter((p) => p.container).sort((a, b) => a.depth - b.depth);
  const leaves = all.filter((p) => !p.container);
  const edges: PEdge[] = [];
  for (const e of input.graph.edges ?? []) {
    const a = placed.get(e.from);
    const b = placed.get(e.to);
    if (!a || !b || a === b) continue;
    edges.push({ key: e.id || `${e.from}->${e.to}`, from: e.from, to: e.to, edge: e, points: straightPoints(a, b) });
  }
  for (const x of input.extraEdges ?? []) {
    const a = placed.get(x.from);
    const b = placed.get(x.to);
    if (!a || !b || a === b) continue;
    edges.push({ key: `removed:${x.from}->${x.to}`, from: x.from, to: x.to, edge: null, extra: x, points: straightPoints(a, b) });
  }
  return { width: top.w + 32, height: top.h + 32, nodes: [...containers, ...leaves], edges, fallback: true };
}

// ------------------------------------------------------------------ geometry helpers

export function pathFor(points: readonly Point[]): string {
  if (!points.length) return '';
  let d = `M${r(points[0].x)},${r(points[0].y)}`;
  for (let i = 1; i < points.length; i++) d += ` L${r(points[i].x)},${r(points[i].y)}`;
  return d;
}

/**
 * Arrowhead sized to the stroke (SVG markers in userSpace units vanish on thick edges, and
 * strokeWidth units balloon them). Returns the polyline shortened so a thick stroke does not
 * poke through the tip, plus the closed triangle path. Null for degenerate polylines.
 */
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
  const headLen = Math.max(7, strokeW * 2.4);
  const halfW = Math.max(3.4, strokeW * 1.35);
  const bx = end.x - ux * headLen;
  const by = end.y - uy * headLen;
  const nx = -uy;
  const ny = ux;
  const head =
    `M${r(end.x)},${r(end.y)} L${r(bx + nx * halfW)},${r(by + ny * halfW)} L${r(bx - nx * halfW)},${r(by - ny * halfW)} Z`;
  const cut = Math.min(headLen * 0.7, len * 0.9);
  const line = points.slice(0, i + 1).map((p) => ({ x: p.x, y: p.y }));
  line.push({ x: end.x - ux * cut, y: end.y - uy * cut });
  return { line, head };
}

function r(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Ids of every node drawn inside `id` (transitively), from the layout's container links. */
export function descendantsInGraph(graph: AggregateGraph, id: string): string[] {
  const parents = resolveParents(graph.nodes ?? []);
  const out: string[] = [];
  for (const n of graph.nodes ?? []) {
    let p = parents.get(n.id);
    let guard = 0;
    while (p && guard++ < 64) {
      if (p === id) {
        out.push(n.id);
        break;
      }
      p = parents.get(p);
    }
  }
  return out;
}

/** Fit transform for content of size (w,h) into a viewport (vw,vh). */
export function fitTransform(w: number, h: number, vw: number, vh: number, maxScale = 1.25): { x: number; y: number; k: number } {
  if (w <= 0 || h <= 0 || vw <= 0 || vh <= 0) return { x: 0, y: 0, k: 1 };
  const margin = 24;
  const k = Math.max(0.03, Math.min(maxScale, (vw - margin) / w, (vh - margin) / h));
  return { x: (vw - w * k) / 2, y: (vh - h * k) / 2, k };
}
