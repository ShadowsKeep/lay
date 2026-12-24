/**
 * Map projection: POST /api/aggregate -> ELK layered (hierarchical) -> SVG.
 * Layout is keyed on the graph data only; selection / hover / flash are applied as classes
 * (hover via direct DOM class toggles, so pointer movement never re-renders 150+ nodes).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AggregateGraph, AggregateRequest, ModelDiff } from '../../../src/model/api';
import type { RelationKind } from '../../../src/model/types';
import { api } from '../api';
import { iconPath } from '../frame/icons';
import { IconButton } from '../frame/TitleRow';
import { textWidth } from '../measure';
import { codeIcon } from '../search';
import { codeMap } from './handle';
import { ErrorBox, Loading } from '../components/common';
import { useActiveRev, useAsync } from '../hooks';
import { badgeFor, countsLabel } from '../issues';
import {
  openBroken,
  requestFit,
  select,
  setExpanded,
  store,
  toggleExpanded,
  useStore,
} from '../state';
import {
  dominantKind,
  edgeStrokeWidth,
  errorMessage,
  fmtNum,
  fmtCompact,
  idTouchesFiles,
  isSyntheticNode,
  kindsSummary,
  MAP_LIMIT_STEP,
} from '../util';
import { EMPTY_OVERLAY, computeDiffOverlay, type DiffOverlay } from './diffOverlay';
import { LayoutSuperseded, runElk } from './elk';
import {
  HEADER_H,
  NAME_X,
  arrowHead,
  buildElkGraph,
  descendantsInGraph,
  displayName,
  fitTransform,
  gridLayout,
  headerCounts,
  pathFor,
  readLayout,
  resolveParents,
  type LayoutInput,
  type MapLayout,
  type PEdge,
  type PNode,
} from './layout';

const MIN_K = 0.03;
const MAX_K = 4;

interface Transform {
  x: number;
  y: number;
  k: number;
}

export function MapView({ active }: { active: boolean }) {
  const rev = useStore((s) => s.dataRev);
  const effRev = useActiveRev(rev, active);
  const expanded = useStore((s) => s.expanded);
  const kinds = useStore((s) => s.mapKinds);
  const externals = useStore((s) => s.externals);
  const hideTests = useStore((s) => s.hideTests);
  const mapLimit = useStore((s) => s.mapLimit);
  const diffOverlay = useStore((s) => s.diffOverlay);
  const issuesOnly = useStore((s) => s.mapIssuesOnly);
  const hasDiff = useStore((s) => !!s.meta?.hasDiff);
  const fitToken = useStore((s) => s.fitToken);
  const selection = useStore((s) => s.selection);
  const selAncestors = useStore((s) => s.selAncestors);
  const flash = useStore((s) => s.flash);

  const req: AggregateRequest = useMemo(
    () => ({ expanded, kinds, externals, hideTests, maxNodes: mapLimit }),
    [expanded, kinds, externals, hideTests, mapLimit],
  );
  const reqKey = JSON.stringify(req);
  const agg = useAsync(() => api.aggregate(req), reqKey, effRev);
  const showDiff = diffOverlay && hasDiff;
  const diffSt = useAsync<ModelDiff | null>(() => (showDiff ? api.diff() : null), `diff:${showDiff}`, effRev);

  const graph = agg.data;
  // Remember the frontier's root: Details sends it (with the expanded set) to /api/edge.
  useEffect(() => {
    if (graph && typeof graph.root === 'string' && graph.root && store.state.mapRoot !== graph.root) {
      store.set({ mapRoot: graph.root });
    }
  }, [graph]);
  const graphKey = useMemo(() => (graph ? JSON.stringify(graph) : ''), [graph]);
  const overlay: DiffOverlay = useMemo(
    () => (showDiff ? computeDiffOverlay(graph, diffSt.data) : EMPTY_OVERLAY),
    [graphKey, showDiff, diffSt.data],
  );
  const extraKey = JSON.stringify(overlay.extraEdges);

  // First load with nothing expanded and a single top-level box (e.g. one `src` chunk): open it
  // once, so the first view shows structure instead of one lonely node.
  const autoExpanded = useRef(false);
  useEffect(() => {
    if (autoExpanded.current || !graph) return;
    autoExpanded.current = true;
    if (store.state.expanded.length) return;
    const top = graph.nodes.filter((n) => !n.container);
    if (top.length === 1 && top[0].expandable && !isSyntheticNode(top[0])) setExpanded([top[0].id]);
  }, [graph]);

  // ---------------------------------------------------------------- layout
  const [layout, setLayout] = useState<MapLayout | null>(null);
  const [layoutGraph, setLayoutGraph] = useState<AggregateGraph | null>(null);
  const [busy, setBusy] = useState(false);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!graph) return;
    const input: LayoutInput = { graph, extraEdges: overlay.extraEdges };
    const my = ++seq.current;
    setBusy(true);
    let build;
    try {
      build = buildElkGraph(input);
    } catch (e) {
      setLayout(gridLayout(input));
      setLayoutGraph(graph);
      setLayoutError(`graph build failed: ${errorMessage(e)}`);
      setBusy(false);
      return;
    }
    const b = build;
    runElk(b.elk).then(
      (res) => {
        if (my !== seq.current) return;
        try {
          setLayout(readLayout(res, input, b));
          setLayoutError(null);
        } catch (e) {
          setLayout(gridLayout(input));
          setLayoutError(`layout read failed: ${errorMessage(e)}`);
        }
        setLayoutGraph(graph);
        setBusy(false);
      },
      (err: unknown) => {
        if (err instanceof LayoutSuperseded || my !== seq.current) return;
        setLayout(gridLayout(input));
        setLayoutGraph(graph);
        setLayoutError(`ELK layout failed (${errorMessage(err)}): showing grid fallback`);
        setBusy(false);
      },
    );
  }, [graphKey, extraKey]);

  // ---------------------------------------------------------------- viewport
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const vpRef = useRef<SVGGElement>(null);
  const tf = useRef<Transform>({ x: 0, y: 0, k: 1 });
  const size = useRef({ w: 0, h: 0 });
  const pendingFit = useRef(false);
  /** true until the user pans/zooms: container resizes then keep the graph fitted */
  const autoFit = useRef(true);
  const lastIdsKey = useRef('');
  const [zoomPct, setZoomPct] = useState(100);

  const applyTf = () => {
    const t = tf.current;
    vpRef.current?.setAttribute('transform', `translate(${t.x.toFixed(1)},${t.y.toFixed(1)}) scale(${t.k.toFixed(4)})`);
    setZoomPct(Math.round(t.k * 100));
  };
  const layoutRef = useRef<MapLayout | null>(null);
  layoutRef.current = layout;
  const hasSvg = !!(layout && layout.nodes.length);

  const fit = () => {
    const l = layoutRef.current;
    if (!l) return;
    const { w, h } = size.current;
    if (!w || !h) {
      pendingFit.current = true;
      return;
    }
    pendingFit.current = false;
    autoFit.current = true;
    tf.current = fitTransform(l.width, l.height, w, h);
    applyTf();
  };

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (!r) return;
      size.current = { w: r.width, h: r.height };
      if ((pendingFit.current || autoFit.current) && r.width > 0 && r.height > 0) fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!layout) return;
    const idsKey = layout.nodes.map((n) => n.id).sort().join('\n');
    if (idsKey !== lastIdsKey.current) {
      lastIdsKey.current = idsKey;
      fit();
    } else {
      applyTf();
    }
    hoverCache.current = null;
  }, [layout]);

  useEffect(() => {
    if (fitToken) fit();
  }, [fitToken]);

  // wheel zoom (non-passive so preventDefault works)
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const { x, y, k } = tf.current;
      const unit = e.deltaMode === 1 ? 0.05 : e.deltaMode === 2 ? 0.5 : 0.0015;
      const k2 = Math.min(MAX_K, Math.max(MIN_K, k * Math.exp(-e.deltaY * unit)));
      tf.current = { k: k2, x: cx - (cx - x) * (k2 / k), y: cy - (cy - y) * (k2 / k) };
      autoFit.current = false;
      applyTf();
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [hasSvg]);

  // drag-pan with a movement threshold; the click after a pan is swallowed
  const drag = useRef<{ id: number; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    suppressClick.current = false;
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: tf.current.x, oy: tf.current.y, moved: false };
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) > 4) {
      d.moved = true;
      try {
        svgRef.current?.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      svgRef.current?.classList.add('panning');
    }
    if (d.moved) {
      tf.current = { ...tf.current, x: d.ox + dx, y: d.oy + dy };
      autoFit.current = false;
      applyTf();
    }
  };
  const endDrag = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (d.moved) {
      suppressClick.current = true;
      try {
        svgRef.current?.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    svgRef.current?.classList.remove('panning');
    drag.current = null;
  };
  const onClickCapture = (e: MouseEvent) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      e.stopPropagation();
      e.preventDefault();
    }
  };

  // ---------------------------------------------------------------- hover (direct DOM)
  const hoverCache = useRef<{ nodes: Map<string, Element>; edges: Map<string, Element> } | null>(null);
  const hovered = useRef<Element[]>([]);
  const adjacency = useMemo(() => {
    const m = new Map<string, { nodes: Set<string>; edges: Set<string> }>();
    if (!layout) return m;
    const get = (id: string) => {
      let v = m.get(id);
      if (!v) {
        v = { nodes: new Set([id]), edges: new Set() };
        m.set(id, v);
      }
      return v;
    };
    for (const e of layout.edges) {
      const a = get(e.from);
      const b = get(e.to);
      a.nodes.add(e.to);
      a.edges.add(e.key);
      b.nodes.add(e.from);
      b.edges.add(e.key);
    }
    return m;
  }, [layout]);

  const elements = () => {
    if (hoverCache.current) return hoverCache.current;
    const nodes = new Map<string, Element>();
    const edges = new Map<string, Element>();
    const svg = svgRef.current;
    if (svg) {
      svg.querySelectorAll('[data-nid]').forEach((el) => nodes.set(el.getAttribute('data-nid') ?? '', el));
      svg.querySelectorAll('[data-ekey]').forEach((el) => edges.set(el.getAttribute('data-ekey') ?? '', el));
    }
    hoverCache.current = { nodes, edges };
    return hoverCache.current;
  };
  const clearHover = () => {
    for (const el of hovered.current) el.classList.remove('hl');
    hovered.current = [];
    svgRef.current?.classList.remove('hovering');
  };
  const hoverIds = (nodeIds: Iterable<string>, edgeKeys: Iterable<string>) => {
    clearHover();
    const els = elements();
    const list: Element[] = [];
    for (const id of nodeIds) {
      const el = els.nodes.get(id);
      if (el) list.push(el);
    }
    for (const k of edgeKeys) {
      const el = els.edges.get(k);
      if (el) list.push(el);
    }
    for (const el of list) el.classList.add('hl');
    hovered.current = list;
    svgRef.current?.classList.add('hovering');
  };
  const hoverNode = (id: string) => {
    if (drag.current?.moved) return;
    const adj = adjacency.get(id);
    hoverIds(adj ? adj.nodes : [id], adj ? adj.edges : []);
  };
  const hoverEdge = (e: PEdge) => {
    if (drag.current?.moved) return;
    hoverIds([e.from, e.to], [e.key]);
  };

  // ---------------------------------------------------------------- derived classes
  const visibleIds = useMemo(() => new Set(layout?.nodes.map((n) => n.id) ?? []), [layout]);
  const selNodeId = selection?.type === 'entity' && visibleIds.has(selection.id) ? selection.id : null;
  let selAncId: string | null = null;
  if (selection?.type === 'entity' && !selNodeId && selAncestors && selAncestors.id === selection.id) {
    selAncId = selAncestors.ancestors.find((a) => visibleIds.has(a)) ?? null;
  }
  const selEdge = selection?.type === 'edge' ? selection : null;

  const flashIds = useMemo(() => {
    const out = new Set<string>();
    if (!flash || !layoutGraph) return out;
    const touched = (layoutGraph.nodes ?? []).filter((n) => idTouchesFiles(n.id, flash.files)).map((n) => n.id);
    const parents = resolveParents(layoutGraph.nodes ?? []);
    const covered = new Set<string>();
    for (const id of touched) {
      let p = parents.get(id);
      let guard = 0;
      while (p && guard++ < 64) {
        covered.add(p);
        p = parents.get(p);
      }
    }
    for (const id of touched) if (!covered.has(id)) out.add(id);
    return out;
  }, [flash, layoutGraph]);

  // ---------------------------------------------------------------- actions
  /** Around the middle. */
  const zoom = (by: number) => {
    const [w, h] = [wrapRef.current?.clientWidth ?? 0, wrapRef.current?.clientHeight ?? 0];
    const { x, y, k } = tf.current;
    const k2 = Math.min(MAX_K, Math.max(MIN_K, k * by));
    tf.current = { k: k2, x: w / 2 - (w / 2 - x) * (k2 / k), y: h / 2 - (h / 2 - y) * (k2 / k) };
    autoFit.current = false;
    applyTf();
  };
  const expandLevel = () => {
    if (!graph) return;
    const more = (graph.nodes ?? []).filter((n) => n.expandable && !n.expanded && !isSyntheticNode(n)).map((n) => n.id);
    setExpanded([...store.state.expanded, ...more]);
  };
  useLayoutEffect(() => {
    codeMap.unfold = expandLevel;
    return () => {
      codeMap.unfold = undefined;
    };
  });
  const onNodeDbl = (n: PNode) => {
    if (!layoutGraph || isSyntheticNode(n.node)) return;
    if (n.node.expandable || n.node.expanded || store.state.expanded.includes(n.id)) {
      toggleExpanded(n.id, descendantsInGraph(layoutGraph, n.id));
    }
  };

  // ---------------------------------------------------------------- render
  let body;
  if (agg.error && !layout) {
    body = <ErrorBox error={agg.error} what="code map" />;
  } else if (!layout) {
    body = <Loading text={graph ? 'Drawing the map…' : 'Reading the code…'} />;
  } else if (layout.nodes.length === 0) {
    body = <p class="page-note">There is nothing to draw with what is chosen under "Shown on the Map".</p>;
  } else {
    body = null;
  }

  return (
    <div class="map">
      {graph?.hidden ? (
        <div class="map-limit" role="status">
          <span>
            {fmtNum(graph.hidden)} more {graph.hidden === 1 ? 'part is' : 'parts are'} not drawn, so a big project stays quick. Parts with broken links are drawn first.
          </span>
          {graph.hidden > MAP_LIMIT_STEP ? (
            <button class="btn" onClick={() => store.set({ mapLimit: mapLimit + MAP_LIMIT_STEP })}>
              show {fmtNum(MAP_LIMIT_STEP)} more
            </button>
          ) : null}
          <button class="btn" onClick={() => store.set({ mapLimit: 0 })} title="draw every part: a big project can take a while">
            show all
          </button>
        </div>
      ) : null}
      <div class="map-canvas" ref={wrapRef}>
        {body}
        {layout && layout.nodes.length ? (
          <svg
            ref={svgRef}
            class={`map-svg${issuesOnly ? ' issues-only' : ''}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onClickCapture={onClickCapture}
          >
            <g ref={vpRef}>
              {layout.nodes.filter((n) => n.container).map((n) => (
                <ContainerNode
                  key={n.id}
                  n={n}
                  sel={n.id === selNodeId}
                  selAnc={n.id === selAncId}
                  flash={flashIds.has(n.id)}
                  diff={overlay.nodeStatus.get(n.id)}
                  onHover={hoverNode}
                  onLeave={clearHover}
                  onDbl={onNodeDbl}
                />
              ))}
              <g class="edges">
                {layout.edges.map((e) => (
                  <EdgeView
                    key={e.key}
                    e={e}
                    status={e.extra ? e.extra.info : e.edge ? overlay.edgeStatus.get(e.edge.id) : undefined}
                    sel={!!selEdge && !!e.edge && selEdge.from === e.from && selEdge.to === e.to}
                    onHover={hoverEdge}
                    onLeave={clearHover}
                  />
                ))}
              </g>
              {layout.nodes.filter((n) => !n.container).map((n) => (
                <LeafNode
                  key={n.id}
                  n={n}
                  sel={n.id === selNodeId}
                  selAnc={n.id === selAncId}
                  flash={flashIds.has(n.id)}
                  diff={overlay.nodeStatus.get(n.id)}
                  onHover={hoverNode}
                  onLeave={clearHover}
                  onDbl={onNodeDbl}
                />
              ))}
            </g>
          </svg>
        ) : null}
        {layout && agg.error ? (
          <div class="map-overlay-msg">
            <ErrorBox error={agg.error} what="newest code" />
          </div>
        ) : null}
        {layoutError ? <div class="map-overlay-msg warn">{layoutError}</div> : null}
        {showDiff && diffSt.error ? (
          <div class="map-overlay-msg">
            <ErrorBox error={diffSt.error} what="changes" />
          </div>
        ) : null}
        {layout?.nodes.length ? (
          <div class="sv-zoom" role="group" aria-label="Zoom">
            <IconButton name="minus" label="Zoom Out" on={() => zoom(1 / 1.25)} />
            <span class="sv-zoom-n">{zoomPct}%</span>
            <IconButton name="plus" label="Zoom In" on={() => zoom(1.25)} />
            <IconButton name="fit" label="Fit to Window" hint="f" on={requestFit} />
          </div>
        ) : null}
        {busy || agg.loading ? <div class="sv-progress" role="progressbar" aria-label="Drawing the map" /> : null}
        {layout ? <Legend mutual={layout.edges.some((e) => e.edge?.mutual)} diff={showDiff} /> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- pieces

interface NodeProps {
  n: PNode;
  sel: boolean;
  selAnc: boolean;
  flash: boolean;
  diff?: 'added' | 'changed';
  onHover: (id: string) => void;
  onLeave: () => void;
  onDbl: (n: PNode) => void;
}

function nodeClass(base: string, p: NodeProps): string {
  const n = p.n.node;
  let c = `${base} nk-${n.kind}`;
  if (p.sel) c += ' sel';
  if (p.selAnc) c += ' sel-anc';
  if (p.flash) c += ' flash';
  if (p.diff) c += ` d-${p.diff}`;
  if (n.expandable && !isSyntheticNode(n)) c += ' expandable';
  if (isSyntheticNode(n)) c += ' synthetic';
  const b = isSyntheticNode(n) ? null : badgeFor(n.issues);
  if (b) c += ` has-iss iss-${b.level}`;
  return c;
}

function nodeTitle(p: PNode): string {
  const n = p.node;
  if (isSyntheticNode(n)) return `${n.name || n.id}\nexternal packages (not an entity)`;
  const iss = countsLabel(n.issues);
  return [
    n.id,
    `${n.kind}, ${n.files} files, ${n.symbols} symbols, ${n.loc} lines`,
    `used by ${n.degreeIn}, uses ${n.degreeOut}`,
    iss ? `problems: ${iss}` : '',
    n.expandable ? (n.expanded ? 'double-click to collapse' : 'double-click to expand') : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** How many problems are in it, as text at the end of the name. */
function Problems({ n, x }: { n: PNode; x: number }) {
  const b = isSyntheticNode(n.node) ? null : badgeFor(n.node.issues);
  if (!b) return null;
  const text = fmtCompact(b.count);
  const w = Math.max(16, Math.ceil(textWidth(text, 11)) + 8);
  return (
    <g
      class={`n-ib n-ib-${b.level}`}
      transform={`translate(${x},-8)`}
      onClick={(e) => {
        e.stopPropagation();
        select({ type: 'entity', id: n.id });
        openBroken({ scope: n.id });
      }}
      onDblClick={(e) => e.stopPropagation()}
    >
      <title>{`${countsLabel(n.node.issues)}\nclick: show the problems in it`}</title>
      <rect x={-w} width={w} height={16} rx={8} />
      <text x={-w / 2} y={12} text-anchor="middle">
        {text}
      </text>
    </g>
  );
}

function Sign({ n }: { n: PNode }) {
  const icon = isSyntheticNode(n.node) ? 'external' : codeIcon(n.node.kind);
  return <path class={`sn-icon ic-${icon}`} d={iconPath(icon)} transform="translate(8,6)" />;
}

function ContainerNode(p: NodeProps) {
  const { n } = p;
  return (
    <g
      class={nodeClass('n n-cont', p)}
      data-nid={n.id}
      transform={`translate(${n.x},${n.y})`}
      onClick={(e) => {
        e.stopPropagation();
        if (!isSyntheticNode(n.node)) select({ type: 'entity', id: n.id });
      }}
      onDblClick={(e) => {
        e.stopPropagation();
        p.onDbl(n);
      }}
    >
      <title>{nodeTitle(n)}</title>
      <rect class="n-box" width={n.w} height={n.h} rx={3} />
      <rect class="n-head" width={n.w} height={HEADER_H} rx={3} onMouseEnter={() => p.onHover(n.id)} onMouseLeave={p.onLeave} />
      <path class="n-rule" d={`M0 ${HEADER_H}h${n.w}`} />
      <Sign n={n} />
      <text class="n-title" x={NAME_X} y={18.5}>
        {displayName(n.node)}
      </text>
      <text class="n-counts" x={NAME_X + textWidth(displayName(n.node)) + 10} y={18.5}>
        {headerCounts(n.node)}
      </text>
      {isSyntheticNode(n.node) ? null : <path class="n-toggle" d={`M${n.w - 18} 12l4 4 4-4`} />}
      <Problems n={n} x={n.w - 8} />
    </g>
  );
}

function LeafNode(p: NodeProps) {
  const { n } = p;
  return (
    <g
      class={nodeClass('n n-leaf', p)}
      data-nid={n.id}
      transform={`translate(${n.x},${n.y})`}
      onClick={(e) => {
        e.stopPropagation();
        if (!isSyntheticNode(n.node)) select({ type: 'entity', id: n.id });
      }}
      onDblClick={(e) => {
        e.stopPropagation();
        p.onDbl(n);
      }}
      onMouseEnter={() => p.onHover(n.id)}
      onMouseLeave={p.onLeave}
    >
      <title>{nodeTitle(n)}</title>
      <rect class="n-box" width={n.w} height={n.h} rx={3} />
      <Sign n={n} />
      <text class="n-title" x={NAME_X} y={18.5}>
        {displayName(n.node)}
      </text>
      {n.node.expandable && !isSyntheticNode(n.node) ? <path class="n-toggle" d={`M${n.w - 16} 10l4 4-4 4`} /> : null}
      <Problems n={n} x={n.w - 6} />
    </g>
  );
}

function EdgeView({
  e,
  status,
  sel,
  onHover,
  onLeave,
}: {
  e: PEdge;
  status?: { status: string; before: number; after: number };
  sel: boolean;
  onHover: (e: PEdge) => void;
  onLeave: () => void;
}) {
  const full = pathFor(e.points);
  if (!full) return null;
  const agg = e.edge;
  const kind = agg ? dominantKind(agg.kinds ?? {}) ?? 'mixed' : 'mixed';
  const weight = agg ? agg.weight : status?.before ?? 1;
  const w = edgeStrokeWidth(weight);
  const st = status?.status;
  const marker = sel ? 'sel' : st === 'added' || st === 'removed' ? st : kind;
  const ah = arrowHead(e.points, w);
  const d = ah ? pathFor(ah.line) : full;
  let cls = `e e-${kind}`;
  if (agg?.mutual) cls += ' mutual';
  if (st) cls += ` d-${st}`;
  if (sel) cls += ' sel';
  const title = agg
    ? `${agg.from} → ${agg.to}\n${kindsSummary(agg.kinds ?? {})}\nweight ${agg.weight} · ${agg.evidenceCount} evidence sites${
        agg.mutual ? '\nmutual dependency' : ''
      }${status ? `\ndiff: ${status.status} (${status.before} → ${status.after})` : ''}\nclick: inspect evidence`
    : `${e.from} → ${e.to}\nremoved since baseline (${status?.before ?? 0} → 0)`;
  return (
    <g class={cls} data-ekey={e.key}>
      {agg?.mutual ? <path class="e-halo" d={full} style={{ strokeWidth: w + 4 }} /> : null}
      <path class="e-line" d={d} style={{ strokeWidth: w }} />
      {ah ? <path class={`e-head mk mk-${marker}`} d={ah.head} /> : null}
      <path
        class="e-hit"
        d={full}
        onMouseEnter={() => onHover(e)}
        onMouseLeave={onLeave}
        onClick={(ev) => {
          ev.stopPropagation();
          if (agg) select({ type: 'edge', from: agg.from, to: agg.to });
        }}
      >
        <title>{title}</title>
      </path>
    </g>
  );
}

/** Only the lines on the screen that need a word. */
function Legend({ mutual, diff }: { mutual: boolean; diff: boolean }) {
  if (!mutual && !diff) return null;
  return (
    <div class="map-legend">
      {mutual ? <span class="lg lg-mutual">Both ways</span> : null}
      {diff ? (
        <>
          <span class="lg lg-added">Added</span>
          <span class="lg lg-removed">Removed</span>
        </>
      ) : null}
    </div>
  );
}
