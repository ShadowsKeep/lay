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
import { codeMenu } from '../code/code-menu';
import { kindWord, linksText } from '../code/rows';
import { item } from '../frame/menus';
import { codeIcon } from '../search';
import { anchorTransform, inSight } from '../system/layout';
import { useGrab, type Transform } from './grab';
import { codeMap } from './handle';
import { isStep, nextBox } from './step';
import { ErrorBox, Loading } from '../components/common';
import { useActiveRev, useAsync } from '../hooks';
import { badgeFor, countsLabel } from '../issues';
import {
  openBroken,
  openMenu,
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
  isStructureKind,
  isSyntheticNode,
  many,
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
  touchedBy,
  type LayoutInput,
  type MapLayout,
  type PEdge,
  type PNode,
} from './layout';

const MIN_K = 0.03;
const MAX_K = 4;
/** The zoom buttons and the words of the lines stand below the whole map. */
const KEY_ROOM = 44;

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
  const showToken = useStore((s) => s.showToken);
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
  const [attempt, setTry] = useState(0);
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
      setLayoutError(errorMessage(e));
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
          setLayoutError(errorMessage(e));
        }
        setLayoutGraph(graph);
        setBusy(false);
      },
      (err: unknown) => {
        if (err instanceof LayoutSuperseded || my !== seq.current) return;
        setLayout(gridLayout(input));
        setLayoutGraph(graph);
        setLayoutError(errorMessage(err));
        setBusy(false);
      },
    );
  }, [graphKey, extraKey, attempt]);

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
  /** The box of what is picked, or the closed one that it is in. */
  const shownId = useRef<string | null>(null);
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
    tf.current = fitTransform(l.width, l.height, w, Math.max(h - KEY_ROOM, h / 2));
    applyTf();
  };
  /** Moved by hand: not fitted any more, and never quite out of the window. */
  const moveTo = (next: Transform) => {
    const l = layoutRef.current;
    const { w, h } = size.current;
    tf.current = l && w && h ? { k: next.k, x: inSight(next.x, l.width * next.k, w), y: inSight(next.y, l.height * next.k, h) } : next;
    autoFit.current = false;
    applyTf();
  };
  /** The box that was opened or closed, and where it stood. */
  const turned = useRef<{ id: string; sx: number; sy: number } | null>(null);
  /** What the map was asked to show, until it has a box. */
  const wanted = useRef(false);
  const reveal = (id: string | null): boolean => {
    const b = layoutRef.current?.nodes.find((n) => n.id === id);
    const { w, h } = size.current;
    if (!b || !w || !h) return false;
    const { x, y, k } = tf.current;
    const [left, top] = [b.x * k + x, b.y * k + y];
    // of an open box its name is enough
    const tall = b.container ? HEADER_H : b.h;
    if (left >= 0 && left + Math.min(b.w * k, 80) <= w && top >= 0 && top + tall * k <= h - KEY_ROOM) return true;
    tf.current = anchorTransform({ ...b, h: tall }, left, top, w, h - KEY_ROOM, k);
    autoFit.current = false;
    applyTf();
    return true;
  };

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    size.current = { w: el.clientWidth, h: el.clientHeight };
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (!r) return;
      size.current = { w: r.width, h: r.height };
      if ((pendingFit.current || autoFit.current) && r.width > 0 && r.height > 0) fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // before it is shown: it would be seen at another size and place first
  useLayoutEffect(() => {
    if (!layout) return;
    const idsKey = layout.nodes.map((n) => n.id).sort().join('\n');
    if (idsKey !== lastIdsKey.current) {
      lastIdsKey.current = idsKey;
      const box = turned.current && layout.nodes.find((n) => n.id === turned.current!.id);
      const { w, h } = size.current;
      // the map was moved by hand: it stays, with the box that was opened or closed where it was
      if (!autoFit.current && box && w && h) {
        tf.current = anchorTransform(box, turned.current!.sx, turned.current!.sy, w, h, tf.current.k);
        applyTf();
      } else fit();
    } else {
      applyTf();
    }
    turned.current = null;
    hoverCache.current = null;
    if (wanted.current && reveal(shownId.current)) wanted.current = !selNodeId;
  }, [layout]);

  useEffect(() => {
    if (!showToken) return;
    wanted.current = true;
    if (reveal(shownId.current)) wanted.current = !selNodeId;
  }, [showToken]);

  useEffect(() => {
    if (fitToken) fit();
  }, [fitToken]);

  const zoomToken = useStore((s) => s.zoomToken);
  const zoomed = useRef(zoomToken.n);
  useEffect(() => {
    if (zoomToken.n === zoomed.current) return;
    zoomed.current = zoomToken.n;
    // the commands are for the map that is shown
    if (active) zoom(zoomToken.by);
  }, [zoomToken]);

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
      moveTo({ k: k2, x: cx - (cx - x) * (k2 / k), y: cy - (cy - y) * (k2 / k) });
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [hasSvg]);

  const grab = useGrab({ svg: svgRef, tf, moveTo, min: MIN_K, max: MAX_K, moving: 'panning' });

  /** On a box, what can be done with it. Beside the boxes, what can be done with the map. */
  const onContextMenu = (e: MouseEvent) => {
    const id = (e.target as Element).closest('.n')?.getAttribute('data-nid');
    const node = id ? layout?.nodes.find((n) => n.id === id)?.node : undefined;
    if (!node) return openMenu(e, [item('lay.map.fit'), '-', item('lay.codeMap.unfold'), item('lay.map.foldAll'), '-', item('lay.reload')]);
    if (isSyntheticNode(node)) return openMenu(e, []);
    select({ type: 'entity', id: node.id });
    openMenu(e, [...(node.expandable ? [{ text: node.expanded ? 'Collapse' : 'Expand', on: () => turn(layout!.nodes.find((n) => n.id === node.id)!) }, '-' as const] : []), ...codeMenu(node)]);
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
    if (grab.moved.current) return;
    const adj = adjacency.get(id);
    hoverIds(adj ? adj.nodes : [id], adj ? adj.edges : []);
  };
  const hoverEdge = (e: PEdge) => {
    if (grab.moved.current) return;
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
  shownId.current = selNodeId ?? selAncId;

  const flashIds = useMemo(() => {
    return flash && layoutGraph ? touchedBy(layoutGraph.nodes ?? [], flash.files) : new Set<string>();
  }, [flash, layoutGraph]);

  // ---------------------------------------------------------------- actions
  /** Around the middle. */
  const zoom = (by: number) => {
    const [w, h] = [wrapRef.current?.clientWidth ?? 0, wrapRef.current?.clientHeight ?? 0];
    const { x, y, k } = tf.current;
    const k2 = Math.min(MAX_K, Math.max(MIN_K, k * by));
    moveTo({ k: k2, x: w / 2 - (w / 2 - x) * (k2 / k), y: h / 2 - (h / 2 - y) * (k2 / k) });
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
  /** Opens or closes a box. */
  const turn = (n: PNode) => {
    if (!layoutGraph || isSyntheticNode(n.node)) return;
    if (n.node.expandable || n.node.expanded || store.state.expanded.includes(n.id)) {
      turned.current = { id: n.id, sx: n.x * tf.current.k + tf.current.x, sy: n.y * tf.current.k + tf.current.y };
      toggleExpanded(n.id, descendantsInGraph(layoutGraph, n.id));
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const boxes = layout?.nodes.filter((n) => !isSyntheticNode(n.node)) ?? [];
    const at = boxes.find((n) => n.id === shownId.current);
    if (isStep(e.key)) {
      const to = nextBox(boxes, at?.id, e.key);
      if (!to) return;
      select({ type: 'entity', id: to });
      reveal(to);
    } else if (e.key === 'Enter' && at) turn(at);
    else return;
    e.preventDefault();
    e.stopPropagation();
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
              Show {fmtNum(MAP_LIMIT_STEP)} More
            </button>
          ) : null}
          <button class="btn" onClick={() => store.set({ mapLimit: 0 })} title="Draw every part: a big project can take a while">
            Show All
          </button>
        </div>
      ) : null}
      <div class="map-canvas" ref={wrapRef}>
        {body}
        {layout && layout.nodes.length ? (
          <svg
            ref={svgRef}
            class={`map-svg${issuesOnly ? ' issues-only' : ''}`}
            {...grab.on}
            onClick={() => select(null)}
            // lower case: in an SVG the other way of writing it is no attribute at all
            tabindex={0}
            role="group"
            aria-label="The code as boxes: go with the arrow keys, open with Enter"
            onKeyDown={onKeyDown}
            onContextMenu={onContextMenu}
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
                  onTurn={turn}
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
                  onTurn={turn}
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
        {layoutError ? (
          <div class="map-overlay-msg warn" title={layoutError}>
            The boxes stand in rows: placing them by their links did not work.{' '}
            <button class="text-link" onClick={() => setTry((n) => n + 1)}>
              Try Again
            </button>
          </div>
        ) : null}
        {showDiff && diffSt.error ? (
          <div class="map-overlay-msg">
            <ErrorBox error={diffSt.error} what="changes" />
          </div>
        ) : null}
        {layout?.nodes.length ? (
          <div class="sv-zoom" role="group" aria-label="Zoom">
            <IconButton name="minus" label="Zoom Out" hint="-" on={() => zoom(1 / 1.25)} />
            <span class="sv-zoom-n">{zoomPct}%</span>
            <IconButton name="plus" label="Zoom In" hint="=" on={() => zoom(1.25)} />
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
  onTurn: (n: PNode) => void;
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
  if (isSyntheticNode(n)) return 'The packages from outside that this code uses';
  const iss = countsLabel(n.issues);
  const structure = isStructureKind(n.kind);
  return [
    `${pathOf(n.id) || displayName(n)} (${kindWord(n.kind)})`,
    n.kind === 'external' ? '' : [structure ? many(n.files, 'file') : '', n.symbols ? (structure ? many(n.symbols, 'thing', 'things') + ' in the code' : `${many(n.symbols, 'thing')} inside`) : '', many(n.loc, 'line')].filter(Boolean).join(', '),
    `Used by ${n.degreeIn}, uses ${n.degreeOut}`,
    iss ? `Problems: ${iss}` : '',
    n.expandable ? (n.expanded ? 'Double-click to close it' : 'Double-click to open it') : '',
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
      <title>{`${countsLabel(n.node.issues)}\nClick to see them`}</title>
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

/** The arrow that opens and closes a box. */
function Turn({ p, at }: { p: NodeProps; at: number }) {
  return (
    <g
      class="n-toggle"
      transform={`translate(${at},4)`}
      onClick={(e) => {
        e.stopPropagation();
        p.onTurn(p.n);
      }}
      onDblClick={(e) => e.stopPropagation()}
    >
      <rect width={20} height={20} />
      <path d={p.n.container ? 'M6 8l4 4 4-4' : 'M8 6l4 4-4 4'} />
    </g>
  );
}

/** What the id of something says about where it is. */
const pathOf = (id: string): string => /^(?:file|chunk|package|sym):(.*)$/.exec(id)?.[1].replace('#', ' > ') ?? '';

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
        p.onTurn(n);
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
      {isSyntheticNode(n.node) ? null : <Turn p={p} at={n.w - 24} />}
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
        p.onTurn(n);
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
      {n.node.expandable && !isSyntheticNode(n.node) ? <Turn p={p} at={n.w - 22} /> : null}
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
  const ends = `${pathOf(e.from) || 'The project'} → ${pathOf(e.to) || 'outside'}`;
  const title = agg
    ? [
        ends,
        `${linksText(agg.kinds ?? {})}, in ${many(agg.evidenceCount, 'place')} of the code`,
        agg.mutual ? 'Each of the two uses the other' : '',
        status ? (status.status === 'added' ? 'New: there was no link before' : `Changed: ${many(status.before, 'link')} before, ${status.after} now`) : '',
        'Click to see where',
      ]
        .filter(Boolean)
        .join('\n')
    : `${ends}\nGone: ${many(status?.before ?? 0, 'link')} before, none now`;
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
          <span class="lg lg-changed">Changed</span>
          <span class="lg lg-removed">Removed</span>
        </>
      ) : null}
    </div>
  );
}
