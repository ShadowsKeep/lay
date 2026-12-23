/**
 * The topology map: ViewGraph -> ELK layered (hierarchical), or a column layout for the focus views,
 * -> SVG, with pan / zoom / fit.
 * Layout is keyed on its input only, so selection, hover and the text filter never relayout.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { SystemModel } from '../../../src/system/types';
import { liveEdgeClass, liveNodeClass, liveStrokeWidth, type LinkDecoration, type LiveDecorations } from '../live/decorate';
import { LiveNodeBadge } from '../live/LiveBadge';
import { tint } from './bits';
import { runSystemElk } from './elk';
import { attrLine, linkStyleOf, nodeStyleOf, truncateText, type Highlight, type Selection, type ViewEdge, type ViewGraph, type ViewNode } from './graph';
import {
  CHAR_W,
  HEADER_H,
  SMALL_CHAR_W,
  anchorTransform,
  arrowHead,
  buildSysElk,
  frameBoxes,
  fitTransform,
  layoutSystem,
  midpoint,
  nodeLabel,
  nodeSubLabel,
  pathFor,
  type SysLayout,
  type SysPEdge,
  type SysPNode,
} from './layout';
import { edgeClass, edgeLabel, edgeStrokeWidth, edgeTooltip, nodeClass, nodeMarker, nodeTooltip, type VisualState } from './present';

const MIN_K = 0.04;
const MAX_K = 3;

interface Transform {
  x: number;
  y: number;
  k: number;
}

export interface CanvasProps {
  view: ViewGraph;
  styles: SystemModel['styles'];
  highlight?: Highlight;
  textActive: boolean;
  /** Live traffic on the drawn edges and boxes; absent while the overlay is off. */
  live?: LiveDecorations;
  /** Centre on this node once it is laid out; bump `n` to repeat. */
  /** Boxes to bring into view (one node, or a link's two ends); `n` changes on every request. */
  focus?: { ids: string[]; n: number };
  /** Bump to fit the whole graph. */
  fitToken: number;
  onSelect: (sel: Selection | undefined) => void;
  onToggle: (id: string) => void;
  /** Focus views: lay the boxes out in columns (instant) instead of running ELK. */
  columns?: (view: ViewGraph) => SysLayout;
  /** Return true when a click on a line was handled (it opened something). */
  onEdge?: (edge: ViewEdge) => boolean;
  /**
   * Part of a scrolling page: the diagram scales with the page width (not below readable, then it scrolls
   * sideways), and the wheel and the page keep scrolling. No pan, zoom or fit.
   */
  page?: boolean;
  /** What the picture shows, for screen readers. */
  label?: string;
}

/** Smallest scale a focus view opens at: below this the labels stop being readable. */
const READABLE_K = 0.85;

interface Laid {
  layout: SysLayout;
  key: string;
}

export function Canvas({ view, styles, highlight, textActive, live, focus, fitToken, onSelect, onToggle, columns, onEdge, page, label }: CanvasProps) {
  const key = useMemo(
    () =>
      columns
        ? JSON.stringify([view.nodes.map((n) => [n.id, n.title, n.sub]), view.edges.map((e) => [e.key, e.label])])
        : JSON.stringify(buildSysElk(view, styles).elk),
    [view, styles],
  );
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const [laid, setLaid] = useState<Laid | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  useLayoutEffect(() => {
    if (columns) {
      seq.current++;
      setLaid({ layout: columns(view), key });
      setBusy(false);
    }
  }, [key]);

  useEffect(() => {
    if (columns) return;
    const my = ++seq.current;
    setBusy(true);
    layoutSystem(view, runSystemElk, styles).then((layout) => {
      if (my !== seq.current) return;
      setLaid({ layout, key });
      setBusy(false);
    });
  }, [key]);

  // While a relayout is pending the previous positions stay on screen with their own data.
  const fresh = laid?.key === key;
  const nodesNow = useMemo(() => new Map(view.nodes.map((n) => [n.id, n])), [view]);
  const edgesNow = useMemo(() => new Map(view.edges.map((e) => [e.key, e])), [view]);
  const laidNodes = useRef(new Map<string, ViewNode>());
  const laidEdges = useRef(new Map<string, ViewEdge>());
  if (fresh) {
    laidNodes.current = nodesNow;
    laidEdges.current = edgesNow;
  }
  const vnOf = (p: SysPNode): ViewNode => laidNodes.current.get(p.id) ?? p.vn;
  const veOf = (e: SysPEdge): ViewEdge => laidEdges.current.get(e.key) ?? e.ve;

  // ---------------------------------------------------------------- viewport
  const wrapRef = useRef<HTMLDivElement>(null);
  const vpRef = useRef<SVGGElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const tf = useRef<Transform>({ x: 0, y: 0, k: 1 });
  /** true until the user pans / zooms / jumps: resizes and relayouts then keep the graph fitted. */
  const autoFit = useRef(true);
  const pendingFocus = useRef<string[] | null>(null);
  const anchor = useRef<{ id: string; sx: number; sy: number } | null>(null);
  const laidRef = useRef<Laid | null>(null);
  laidRef.current = laid;
  const hadLayout = useRef(false);
  const [zoomPct, setZoomPct] = useState(100);

  const viewport = () => ({ w: wrapRef.current?.clientWidth ?? 0, h: wrapRef.current?.clientHeight ?? 0 });
  const applyTf = () => {
    const t = tf.current;
    vpRef.current?.setAttribute('transform', `translate(${t.x.toFixed(1)},${t.y.toFixed(1)}) scale(${t.k.toFixed(4)})`);
    setZoomPct(Math.round(t.k * 100));
    hideTip();
  };
  const fit = () => {
    if (page) return;
    const l = laidRef.current?.layout;
    const { w, h } = viewport();
    if (!l || !w || !h) return;
    autoFit.current = true;
    if (columnsRef.current) {
      // never smaller than readable: a tall list starts at its top and is scrolled
      const wide = (w - 16) / l.width;
      const k = Math.min(1, Math.max(READABLE_K, Math.min(wide, (h - 44) / l.height)));
      const scale = wide < k ? Math.max(0.6, wide) : k;
      tf.current = { k: scale, x: Math.max(8, (w - l.width * scale) / 2), y: l.height * scale + 44 <= h ? Math.max(20, (h - l.height * scale) / 2) : 20 };
    } else tf.current = fitTransform(l.width, l.height, w, h);
    applyTf();
  };
  const center = (ids: string[]): boolean => {
    const nodes = laidRef.current?.layout.nodes ?? [];
    const boxes = ids.flatMap((id) => nodes.find((n) => n.id === id) ?? []);
    const { w, h } = viewport();
    const next = frameBoxes(boxes, w, h, Math.min(1.25, Math.max(0.8, tf.current.k)));
    if (!next) return false;
    tf.current = next;
    autoFit.current = false;
    applyTf();
    return true;
  };
  const anyVisible = () => {
    const l = laidRef.current?.layout;
    const { w, h } = viewport();
    const t = tf.current;
    return !!l?.nodes.some((n) => !n.container && (n.x + n.w) * t.k + t.x > 0 && n.x * t.k + t.x < w && (n.y + n.h) * t.k + t.y > 0 && n.y * t.k + t.y < h);
  };

  useLayoutEffect(() => {
    if (!laid || !laid.layout.nodes.length) return;
    const first = !hadLayout.current;
    hadLayout.current = true;
    if (pendingFocus.current && center(pendingFocus.current)) {
      pendingFocus.current = null;
      anchor.current = null;
      return;
    }
    const a = anchor.current;
    anchor.current = null;
    if (a) {
      const p = laid.layout.nodes.find((n) => n.id === a.id);
      const { w, h } = viewport();
      if (p && w && h) {
        // The user opened or closed this box: stay with it at the same zoom instead of refitting.
        tf.current = anchorTransform(p, a.sx, a.sy, w, h, tf.current.k);
        autoFit.current = false;
        applyTf();
        return;
      }
    }
    if (first || autoFit.current) {
      fit();
      return;
    }
    applyTf();
    if (!anyVisible()) fit();
  }, [laid]);

  useEffect(() => {
    if (!focus) return;
    pendingFocus.current = focus.ids;
    if (fresh && center(focus.ids)) pendingFocus.current = null;
  }, [focus?.n]);

  useEffect(() => {
    if (fitToken) fit();
  }, [fitToken]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (autoFit.current) fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || page) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // the focus views read like a page: the wheel scrolls, ctrl + wheel (or pinch) zooms
      if (columnsRef.current && !e.ctrlKey && !e.metaKey) {
        const step = e.deltaMode === 1 ? 20 : 1;
        tf.current = { ...tf.current, x: tf.current.x - e.deltaX * step, y: tf.current.y - e.deltaY * step };
        autoFit.current = false;
        applyTf();
        return;
      }
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const { x, y, k } = tf.current;
      const unit = e.deltaMode === 1 ? 0.05 : e.deltaMode === 2 ? 0.5 : 0.0015;
      const k2 = Math.min(MAX_K, Math.max(MIN_K, k * Math.exp(-e.deltaY * unit)));
      tf.current = { k: k2, x: cx - (cx - x) * (k2 / k), y: cy - (cy - y) * (k2 / k) };
      autoFit.current = false;
      applyTf();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // drag-pan with a movement threshold; the click that ends a pan is swallowed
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
      svgRef.current?.classList.add('sv-panning');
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
    svgRef.current?.classList.remove('sv-panning');
    drag.current = null;
  };
  const onClickCapture = (e: MouseEvent) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      e.stopPropagation();
      e.preventDefault();
    }
  };

  // ---------------------------------------------------------------- hover label (screen space)
  function hideTip() {
    if (tipRef.current) tipRef.current.style.display = 'none';
  }
  const showTip = (e: SysPEdge, ve: ViewEdge) => {
    const el = tipRef.current;
    if (!el || drag.current?.moved) return;
    const m = e.labelAt ?? midpoint(e.points);
    let t = tf.current;
    if (page && svgRef.current && wrapRef.current && laidRef.current) {
      // the browser scales the picture: read the scale and offset off the drawn element
      const svg = svgRef.current.getBoundingClientRect();
      const wrap = wrapRef.current.getBoundingClientRect();
      t = { k: svg.width / laidRef.current.layout.width, x: svg.left - wrap.left + wrapRef.current.scrollLeft, y: svg.top - wrap.top };
    }
    const deco = live?.edges.get(e.key);
    const words = ve.tip ?? (ve.dashed ? 'saving a record starts it' : ve.plain ? '' : edgeLabel(ve, styles));
    el.textContent = [words, deco?.label].filter(Boolean).join(' · ');
    if (!el.textContent) return;
    el.style.left = `${m.x * t.k + t.x}px`;
    el.style.top = `${m.y * t.k + t.y}px`;
    el.style.display = 'block';
  };

  // ---------------------------------------------------------------- actions
  const toggle = (p: SysPNode, vn: ViewNode) => {
    if (!vn.expandable) return;
    anchor.current = { id: p.id, sx: p.x * tf.current.k + tf.current.x, sy: p.y * tf.current.k + tf.current.y };
    onToggle(p.id);
  };

  const nodeState = (id: string): VisualState => {
    const selected = !!highlight?.selected.has(id);
    const neighbour = !!highlight?.neighbours.has(id);
    return { selected, neighbour, dimmed: !!highlight && !selected && !neighbour, textActive };
  };
  const edgeState = (k: string): VisualState => {
    const selected = !!highlight?.edges.has(k);
    const neighbour = !!highlight?.near.has(k);
    return { selected, neighbour, dimmed: !!highlight && !selected && !neighbour, textActive: false };
  };

  const layout = laid?.layout;
  const names = (id: string) => laidNodes.current.get(id)?.node.name ?? nodesNow.get(id)?.node.name ?? id;

  const nodeEl = (p: SysPNode) => {
    const vn = vnOf(p);
    const Component = p.container ? ContainerNode : LeafNode;
    const badge = live?.nodes.get(p.id);
    return (
      <g key={p.id}>
        <Component
          p={p}
          vn={vn}
          styles={styles}
          cls={`${nodeClass(vn, nodeState(p.id))} ${liveNodeClass(badge)}${vn.tone ? ` sn-tone-${vn.tone}` : ''}${vn.action ? ' sn-go' : ''}`}
          once={!!columns}
          onClick={() => onSelect({ type: 'node', id: p.id })}
          onToggle={() => toggle(p, vn)}
        />
        {badge ? (
          <g transform={`translate(${p.x},${p.y})`}>
            <LiveNodeBadge badge={badge} w={p.w} h={p.h} />
          </g>
        ) : null}
      </g>
    );
  };

  return (
    <div class={`sv-canvas${page ? ' sv-canvas-page' : ''}`} ref={wrapRef}>
      <svg
        ref={svgRef}
        class="sv-svg"
        role="img"
        aria-label={label ?? 'system topology'}
        viewBox={page && layout ? `0 0 ${layout.width} ${layout.height}` : undefined}
        style={page && layout ? { maxWidth: `${layout.width}px`, minWidth: `${Math.round(layout.width * READABLE_K)}px` } : undefined}
        onPointerDown={page ? undefined : onPointerDown}
        onPointerMove={page ? undefined : onPointerMove}
        onPointerUp={page ? undefined : endDrag}
        onPointerCancel={page ? undefined : endDrag}
        onClickCapture={onClickCapture}
        onClick={() => onSelect(undefined)}
      >
        {layout && layout.nodes.length ? (
          <g ref={vpRef}>
            {layout.nodes.filter((n) => n.container).map(nodeEl)}
            <g>
              {layout.edges.map((e) => {
                const ve = veOf(e);
                return (
                  <EdgeShape
                    key={e.key}
                    e={e}
                    ve={ve}
                    styles={styles}
                    cls={`${edgeClass(ve, edgeState(e.key))} ${liveEdgeClass(live?.edges.get(e.key))}${ve.dashed ? ' se-dash' : ''}${ve.plain ? ' se-plain' : ''}${ve.weak ? ' se-weak' : ''}`}
                    deco={live?.edges.get(e.key)}
                    title={[ve.plain ? '' : (ve.tip ?? (page ? edgeLabel(ve, styles) : edgeTooltip(ve, names, styles))), live?.edges.get(e.key)?.title].filter(Boolean).join('\n')}
                    onEnter={() => showTip(e, ve)}
                    onLeave={hideTip}
                    onClick={() => {
                      if (onEdge?.(ve) || !ve.links.length) return;
                      onSelect(ve.links.length === 1 ? { type: 'link', id: ve.links[0].id } : { type: 'edge', key: ve.key });
                    }}
                  />
                );
              })}
            </g>
            {layout.nodes.filter((n) => !n.container).map(nodeEl)}
            {layout.captions?.map((c) => (
              <text key={`${c.x}:${c.y}`} class="sv-cap" x={c.x} y={c.y}>
                {c.text}
              </text>
            ))}
            {layout.edges.map((e) => {
              const text = veOf(e).label;
              if (!text || !e.labelAt) return null;
              const w = text.length * SMALL_CHAR_W + 8;
              return (
                <g key={e.key} class={`se-label${highlight && !highlight.near.has(e.key) && !highlight.edges.has(e.key) ? ' se-dim' : ''}`} transform={`translate(${e.labelAt.x},${e.labelAt.y})`}>
                  <rect x={-w / 2} y={-7.5} width={w} height={15} />
                  <text y={3.5} text-anchor="middle">
                    {text}
                  </text>
                </g>
              );
            })}
          </g>
        ) : null}
      </svg>
      <div class="sv-tip" ref={tipRef} />
      {page ? null : (
        <div class="sv-status">
          {busy ? <span class="sv-busy">laying out…</span> : null}
          {layout?.fallback ? <span class="sv-warntext">ELK failed: grid layout</span> : null}
          <span>
            {view.nodes.length} {columns ? 'boxes' : 'nodes'} · {view.edges.length} {columns ? 'lines' : 'edges'} · {zoomPct}%
          </span>
        </div>
      )}
      <div class="sv-legend" aria-label="line styles">
        {columns ? (
          <>
            {(
              [
                ['writes', 'writes', ''],
                ['reads', 'reads', ''],
                ['http', 'calls', ''],
                ['triggers', 'saving starts', ' sv-ls-inferred'],
              ] as const
            ).map(([kind, label, dash]) => (
              <span key={kind}>
                <i class={`sv-ls${dash}`} style={{ borderTopColor: tint(linkStyleOf(styles, kind).color) }} />
                {label}
              </span>
            ))}
            {view.edges.some((e) => e.weak) ? (
              <span>
                <i class="sv-ls sv-ls-weak" />
                same record
              </span>
            ) : null}
            {view.edges.some((e) => e.intended) ? (
              <span>
                <i class="sv-ls sv-ls-map" />
                your map
              </span>
            ) : null}
          </>
        ) : (
          <>
            <span>
              <i class="sv-ls" />
              declared
            </span>
            <span>
              <i class="sv-ls sv-ls-inferred" />
              inferred
            </span>
            <span>
              <i class="sv-ls sv-ls-map" />
              user map
            </span>
            <span class="sv-legend-missing">✗ missing</span>
            <span class="sv-legend-ok">✓ confirmed</span>
          </>
        )}
      </div>
      {page ? null : <div class="sv-help">{columns ? 'click a box to open it · scroll · ctrl+wheel zoom · esc back' : 'click select · dbl-click expand/collapse · drag pan · wheel zoom · f fit'}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- pieces

interface NodeProps {
  p: SysPNode;
  vn: ViewNode;
  cls: string;
  styles: SystemModel['styles'];
  /** A double click counts once: the first click may have changed the whole picture. */
  once?: boolean;
  onClick: () => void;
  onToggle: () => void;
}

const GLYPH_X = 7;
const glyphBox = (glyph: string) => glyph.length * 6.2 + 8;

function nodeHandlers(p: NodeProps) {
  return {
    onClick: (e: MouseEvent) => {
      e.stopPropagation();
      if (p.once && e.detail > 1) return;
      p.onClick();
    },
    onDblClick: (e: MouseEvent) => {
      e.stopPropagation();
      p.onToggle();
    },
  };
}

function Glyph({ styles, kind, y }: { styles: SystemModel['styles']; kind: string; y: number }) {
  const s = nodeStyleOf(styles, kind);
  const w = glyphBox(s.glyph);
  const c = tint(s.color);
  return (
    <>
      <rect class="sn-tag" x={GLYPH_X} y={y} width={w} height={14} style={c ? { stroke: c } : undefined} />
      <text class="sn-glyph" x={GLYPH_X + w / 2} y={y + 10.5} text-anchor="middle" style={c ? { fill: c } : undefined}>
        {s.glyph}
      </text>
    </>
  );
}

function Marker({ p, vn, onClick }: { p: SysPNode; vn: ViewNode; onClick: () => void }) {
  const m = nodeMarker(vn);
  if (!m) return null;
  const w = Math.max(14, m.text.length * SMALL_CHAR_W + 8);
  return (
    <g
      class={`sn-marker sn-marker-${m.level}`}
      transform={`translate(${p.w - w + 5},-6)`}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <title>{m.title}</title>
      <rect width={w} height={13} rx={2} />
      <text x={w / 2} y={10} text-anchor="middle">
        {m.text}
      </text>
    </g>
  );
}

function LeafNode(props: NodeProps) {
  const { p, vn, cls, styles } = props;
  const titleX = GLYPH_X + glyphBox(nodeStyleOf(styles, vn.node.kind).glyph) + 6;
  // focus views bring their own text and a fixed width: cut it to the box
  const title = vn.title === undefined ? nodeLabel(vn) : truncateText(vn.title, Math.floor((p.w - titleX - 6) / CHAR_W));
  const line = vn.sub === undefined ? nodeSubLabel(vn, styles) : truncateText(vn.sub, Math.floor((p.w - 14) / SMALL_CHAR_W));
  return (
    <g class={cls} data-nid={p.id} transform={`translate(${p.x},${p.y})`} {...nodeHandlers(props)}>
      <title>{vn.title === undefined ? nodeTooltip(vn, styles) : `${vn.node.kind === 'more' ? vn.title : vn.node.name}\n${vn.sub}`}</title>
      {vn.collapsed ? <rect class="sn-stack" x={3} y={3} width={p.w} height={p.h} /> : null}
      <rect class="sn-box" width={p.w} height={p.h} />
      <Glyph styles={styles} kind={vn.node.kind} y={5} />
      <text class="sn-title" x={titleX} y={16}>
        {title}
      </text>
      <text class="sn-sub" x={8} y={31}>
        {line}
      </text>
      {vn.collapsed ? (
        <text class="sn-more" x={p.w - 6} y={16} text-anchor="end">
          +{vn.hiddenCount}
        </text>
      ) : null}
      <Marker p={p} vn={vn} onClick={props.onClick} />
    </g>
  );
}

function ContainerNode(props: NodeProps) {
  const { p, vn, cls, styles } = props;
  const titleX = GLYPH_X + glyphBox(nodeStyleOf(styles, vn.node.kind).glyph) + 6;
  const label = nodeLabel(vn);
  const attr = attrLine(vn.node);
  return (
    <g class={cls} data-nid={p.id} transform={`translate(${p.x},${p.y})`} {...nodeHandlers(props)}>
      <title>{nodeTooltip(vn, styles)}</title>
      <rect class="sn-box" width={p.w} height={p.h} />
      <rect class="sn-head" width={p.w} height={HEADER_H} />
      <Glyph styles={styles} kind={vn.node.kind} y={5} />
      <text class="sn-title" x={titleX} y={16}>
        {label}
      </text>
      {attr ? (
        <text class="sn-sub" x={titleX + label.length * CHAR_W + 10} y={16}>
          {truncateText(attr, 28)}
        </text>
      ) : null}
      <text class="sn-toggle" x={p.w - 9} y={16} text-anchor="end">
        −
      </text>
      <Marker p={p} vn={vn} onClick={props.onClick} />
    </g>
  );
}

interface EdgeProps {
  e: SysPEdge;
  ve: ViewEdge;
  styles: SystemModel['styles'];
  cls: string;
  title: string;
  deco?: LinkDecoration;
  onEnter: () => void;
  onLeave: () => void;
  onClick: () => void;
}

function EdgeShape({ e, ve, styles, cls, title, deco, onEnter, onLeave, onClick }: EdgeProps) {
  const full = pathFor(e.points);
  if (!full) return null;
  const missing = ve.status === 'missing';
  const color = missing ? 'var(--sev-error, #dc6f6f)' : tint(linkStyleOf(styles, ve.kind).color);
  const w = liveStrokeWidth(edgeStrokeWidth(ve), deco);
  // User-map links are drawn as two parallel rails: a wide stroke with a background-coloured core.
  const outer = ve.intended ? w + 3 : w;
  const ah = ve.plain ? null : arrowHead(e.points, ve.intended ? w + 1.4 : w);
  const line = ah ? pathFor(ah.line) : full;
  const mid = ve.status ? midpoint(e.points) : null;
  return (
    <g class={cls} data-ekey={e.key}>
      <path class="se-halo" d={full} />
      <path class="se-line" d={line} style={{ stroke: color, strokeWidth: outer }} />
      {ve.intended ? <path class="se-core" d={line} style={{ strokeWidth: Math.max(1, outer - 2.4) }} /> : null}
      {ah ? <path class="se-head" d={ah.head} style={ve.intended ? { stroke: color } : { fill: color }} /> : null}
      {mid ? (
        <g class={`se-mark se-mark-${ve.status}`} transform={`translate(${mid.x},${mid.y})`}>
          <circle r={missing ? 7.5 : 6} />
          <text y={missing ? 3.8 : 3.2} text-anchor="middle">
            {missing ? '✗' : '✓'}
          </text>
        </g>
      ) : null}
      <path
        class="se-hit"
        d={full}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        onClick={(ev) => {
          ev.stopPropagation();
          onClick();
        }}
      >
        <title>{title}</title>
      </path>
    </g>
  );
}
