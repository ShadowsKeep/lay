/**
 * The topology map: ViewGraph -> ELK layered (hierarchical), or a column layout for the focus views,
 * -> SVG, with pan / zoom / fit.
 * Layout is keyed on its input only, so selection, hover and the text filter never relayout.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { iconPath } from '../frame/icons';
import { isStep, nextBox } from '../map/step';
import { useStore } from '../state';
import { IconButton } from '../frame/TitleRow';
import type { SystemModel } from '../../../src/system/types';
import { liveEdgeClass, liveNodeClass, liveStrokeWidth, type LinkDecoration, type LinkLiveState, type LiveDecorations } from '../live/decorate';
import { LiveNodeBadge } from '../live/LiveBadge';
import { cutTo, textWidth } from '../measure';
import { knownPart } from '../search';
import { tint } from './bits';
import { runSystemElk } from './elk';
import { linkStyleOf, nodeStyleOf, type Highlight, type Selection, type ViewEdge, type ViewGraph, type ViewNode } from './graph';
import {
  HEADER_H,
  NAME_X,
  SMALL,
  TALL_H,
  anchorTransform,
  arrowHead,
  boxEnd,
  buildSysElk,
  frameBoxes,
  fitTransform,
  headText,
  inSight,
  layoutSystem,
  midpoint,
  nodeLabel,
  pathFor,
  scrolledTo,
  wordsX,
  type SysLayout,
  type SysPEdge,
  type SysPNode,
} from './layout';
import { useGrab, type Transform } from '../map/grab';
import { edgeClass, edgeLabel, edgeStrokeWidth, edgeTooltip, nodeClass, nodeTooltip, type VisualState } from './present';

const MIN_K = 0.04;
const MAX_K = 3;

export interface CanvasProps {
  view: ViewGraph;
  styles: SystemModel['styles'];
  highlight?: Highlight;
  textActive: boolean;
  /** Live traffic on the drawn edges and boxes; absent while the overlay is off. */
  live?: LiveDecorations;
  /** Boxes to bring into view (one node, or a link's two ends); `n` changes on every request. */
  focus?: { ids: string[]; n: number };
  /** Bump to have the whole graph in the window. */
  fitToken: number;
  onSelect: (sel: Selection | undefined) => void;
  /** Opens or closes a box that holds others. */
  onToggle: (id: string) => void;
  /** A double click on a box. */
  onOpen?: (id: string) => void;
  /** A right click: on a box, a line, or neither. */
  onMenu?: (e: MouseEvent, on: { node?: string; edge?: ViewEdge }) => void;
  /** The explanation of the lines, bottom left. */
  showKey?: boolean;
  /** Focus views: lay the boxes out in columns (instant) instead of running ELK. */
  columns?: (view: ViewGraph) => SysLayout;
  /** Return true when a click on a line was handled. */
  onEdge?: (edge: ViewEdge) => boolean;
  onEdgeOpen?: (edge: ViewEdge) => void;
  /** Part of a page that scrolls: opened, all its words can be read, and where the wheel has nothing left to move here it moves the page. */
  page?: boolean;
  /** False while it is drawn but not shown: the commands to zoom are for another map then. */
  active?: boolean;
  /** Go from box to box with the arrow keys; Enter and Space open. */
  onStep?: (id: string) => void;
  /** What the picture shows, for screen readers. */
  label?: string;
}

/** The key and the zoom buttons stand below the whole map. */
const KEY_ROOM = 28;

/** Smallest scale a focus view opens at: below this the labels stop being readable. */
const READABLE_K = 0.85;
/** In a narrow window it gets smaller than that, so that nothing is missing at the side. */
const NARROW_K = 0.6;

interface Laid {
  layout: SysLayout;
  key: string;
}

export function Canvas({ view, styles, highlight, textActive, live, focus, fitToken, onSelect, onToggle, onOpen, onMenu, showKey = true, columns, onEdge, onEdgeOpen, page, active = true, onStep, label }: CanvasProps) {
  const key = useMemo(
    () =>
      columns
        ? JSON.stringify([view.nodes.map((n) => [n.id, n.title, n.sub]), view.edges.map((e) => [e.key, e.label])])
        : JSON.stringify(buildSysElk(view).elk),
    [view],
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
    layoutSystem(view, runSystemElk).then((layout) => {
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
  /** Fit to Window was asked for: all of it is shown, also where its words get small. */
  const asWhole = useRef(false);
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
    const l = laidRef.current?.layout;
    const { w, h } = viewport();
    if (!l || !w || !h) return;
    autoFit.current = true;
    if (columnsRef.current) {
      const wide = (w - 16) / l.width;
      const all = Math.min(1, wide, (h - 64) / l.height);
      // opened, it is never smaller than readable: a tall list starts at its top and is scrolled
      const k = Math.min(1, Math.max(READABLE_K, all));
      const scale = asWhole.current ? Math.max(MIN_K, all) : wide < k ? Math.max(page ? READABLE_K : NARROW_K, wide) : k;
      tf.current = { k: scale, x: Math.max(8, (w - l.width * scale) / 2), y: l.height * scale + 44 <= h ? Math.max(20, (h - l.height * scale) / 2) : 20 };
    } else tf.current = fitTransform(l.width, l.height, w, Math.max(h - KEY_ROOM, h / 2));
    applyTf();
  };
  const fitAll = () => {
    asWhole.current = true;
    fit();
  };
  /** Moved by hand: not fitted any more, and never quite out of the window. */
  const moveTo = (next: Transform) => {
    const l = laidRef.current?.layout;
    const { w, h } = viewport();
    tf.current = l && w && h ? { k: next.k, x: inSight(next.x, l.width * next.k, w), y: inSight(next.y, l.height * next.k, h) } : next;
    autoFit.current = false;
    asWhole.current = false;
    applyTf();
  };
  const center = (ids: string[]): boolean => {
    const nodes = laidRef.current?.layout.nodes ?? [];
    const boxes = ids.flatMap((id) => nodes.find((n) => n.id === id) ?? []);
    const { w, h } = viewport();
    const { x, y, k } = tf.current;
    const seen = (at: number, size: number, room: number) => at >= 0 && at + size <= room;
    // already in sight and large enough to read: the map stays where it is
    if (boxes.length && w && h && k >= 0.5 && boxes.every((b) => seen(b.x * k + x, b.w * k, w) && seen(b.y * k + y, b.h * k, h - KEY_ROOM))) return true;
    const next = frameBoxes(boxes, w, h - KEY_ROOM, Math.min(1.25, Math.max(0.8, tf.current.k)));
    if (!next) return false;
    tf.current = next;
    autoFit.current = false;
    applyTf();
    return true;
  };
  const pickedNow = useRef<string[]>([]);
  pickedNow.current = highlight ? [...highlight.selected, ...(highlight.edges.size ? highlight.neighbours : [])] : [];
  /** Moves the map no further than needed to have these boxes in sight. */
  const reveal = (ids: readonly string[]) => {
    const box = laidRef.current?.layout.nodes.find((n) => ids.includes(n.id));
    const { w, h } = viewport();
    if (!box || !w || !h) return;
    const t = tf.current;
    const into = (at: number, size: number, room: number) => (at < 16 ? 16 - at : at + size > room - 16 ? Math.max(16 - at, room - 16 - at - size) : 0);
    const dx = into(box.x * t.k + t.x, box.w * t.k, w);
    const dy = into(box.y * t.k + t.y, box.h * t.k, h - KEY_ROOM);
    if (!dx && !dy) return;
    tf.current = { ...t, x: t.x + dx, y: t.y + dy };
    applyTf();
  };
  /** Around the middle. */
  const zoom = (by: number) => {
    const { w, h } = viewport();
    const { x, y, k } = tf.current;
    const k2 = Math.min(MAX_K, Math.max(MIN_K, k * by));
    moveTo({ k: k2, x: w / 2 - (w / 2 - x) * (k2 / k), y: h / 2 - (h / 2 - y) * (k2 / k) });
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
    // the map as a whole, and only from there to what is asked for, when that cannot be read or seen in it
    if (first) fit();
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
      // a person who goes by keys opened a list at the end of a high drawing: they stay there
      if (page) reveal(pickedNow.current);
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
    if (fitToken) fitAll();
  }, [fitToken]);

  const zoomToken = useStore((s) => s.zoomToken);
  const zoomed = useRef(zoomToken.n);
  useEffect(() => {
    if (zoomToken.n === zoomed.current) return;
    zoomed.current = zoomToken.n;
    if (active) zoom(zoomToken.by);
  }, [zoomToken]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      // the whole map stays in sight, unless its words would get much smaller: then it is what is picked
      const before = tf.current;
      if (autoFit.current) fit();
      if (!pickedNow.current.length) return;
      if (autoFit.current && tf.current.k < before.k * 0.8) {
        tf.current = before;
        applyTf();
      }
      reveal(pickedNow.current);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!page) e.preventDefault();
      // the focus views read like a page: the wheel scrolls, ctrl + wheel (or pinch) zooms
      if (columnsRef.current && !e.ctrlKey && !e.metaKey) {
        const step = e.deltaMode === 1 ? 20 : 1;
        const l = laidRef.current?.layout;
        if (!l) return;
        const { x, y, k } = tf.current;
        const next = { k, x: scrolledTo(x, e.deltaX * step, l.width * k, el.clientWidth, 8, 8), y: scrolledTo(y, e.deltaY * step, l.height * k, el.clientHeight) };
        if (next.x === x && next.y === y) return;
        e.preventDefault();
        moveTo(next);
        return;
      }
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const { x, y, k } = tf.current;
      const unit = e.deltaMode === 1 ? 0.05 : e.deltaMode === 2 ? 0.5 : 0.0015;
      const k2 = Math.min(MAX_K, Math.max(MIN_K, k * Math.exp(-e.deltaY * unit)));
      moveTo({ k: k2, x: cx - (cx - x) * (k2 / k), y: cy - (cy - y) * (k2 / k) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const grab = useGrab({ svg: svgRef, tf, moveTo, min: MIN_K, max: MAX_K, moving: 'sv-panning' });

  // ---------------------------------------------------------------- hover label (screen space)
  function hideTip() {
    if (tipRef.current) tipRef.current.style.display = 'none';
  }
  const showTip = (e: SysPEdge, ve: ViewEdge) => {
    const el = tipRef.current;
    if (!el || grab.moved.current) return;
    const m = e.labelAt ?? midpoint(e.points);
    const t = tf.current;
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

  /**
   * A click that changes the whole picture ("+ 4 more") was the first of a double click: its second half would hit
   * whatever stands there now. It counts once.
   */
  const turned = useRef(false);
  const onceOnly = (e: MouseEvent) => {
    if (e.detail < 2) turned.current = false;
    else if (turned.current) e.stopPropagation();
  };

  const nodeEl = (p: SysPNode) => {
    const vn = vnOf(p);
    const badge = live?.nodes.get(p.id);
    return (
      <g key={p.id}>
        <Box
          p={p}
          vn={vn}
          styles={styles}
          cls={`${nodeClass(vn, nodeState(p.id))} ${liveNodeClass(badge)}${vn.tone ? ` sn-tone-${vn.tone}` : ''}${vn.action ? ' sn-go' : ''}`}
          onClick={() => {
            turned.current = vn.action === 'more' || vn.action === 'list';
            onSelect({ type: 'node', id: p.id });
          }}
          onOpen={() => (vn.expandable ? toggle(p, vn) : onOpen?.(p.id))}
          onToggle={() => toggle(p, vn)}
          onMenu={onMenu && ((e) => onMenu(e, { node: p.id }))}
        />
        {badge ? (
          <g transform={`translate(${p.x},${p.y})`}>
            <LiveNodeBadge badge={badge} w={p.w} h={p.h} />
          </g>
        ) : null}
      </g>
    );
  };

  const beside = (e: SysPEdge, text: string) => ({ x: wordsX(e.labelAt!.x, e.labelRoom, textWidth(text, SMALL) + 8), y: e.labelAt!.y });
  /** The words on a line. Without words of its own a line only says what it does while it is picked, or is one of what is picked. */
  const written: Array<{ x: number; y: number; w: number }> = [];
  const wordsOf = (e: SysPEdge, ve: ViewEdge): { text: string; at: { x: number; y: number } } | undefined => {
    if (ve.label && e.labelAt) return { text: ve.label, at: beside(e, ve.label) };
    if (ve.plain || !highlight || !(highlight.edges.has(e.key) || highlight.near.has(e.key)) || highlight.near.size > MOST_WORDS) return undefined;
    const n = ve.links.length;
    const text = `${linkStyleOf(styles, ve.kind).label}${n > 1 ? ` ×${n}` : ''}`;
    if (e.labelAt) return { text, at: beside(e, text) };
    // only where they do not cover a box or other words: the tip and the details say it as well
    const part = flatPart(e.points);
    const w = textWidth(text, SMALL) + 8;
    if (part.length < w + 8 || written.some((x) => Math.abs(x.x - part.x) < (x.w + w) / 2 && Math.abs(x.y - part.y) < 16)) return undefined;
    written.push({ ...part, w });
    return { text, at: part };
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!onStep || e.ctrlKey || e.altKey || e.metaKey) return;
    // a box that says there is nothing is no stop
    const boxes = layout?.nodes.filter((n) => vnOf(n).action) ?? [];
    const at = boxes.find((n) => highlight?.selected.has(n.id));
    if (isStep(e.key)) {
      const to = nextBox(boxes, at?.id, e.key);
      if (!to) return;
      onStep(to);
      reveal([to]);
    } else if ((e.key === 'Enter' || e.key === ' ') && at) onOpen?.(at.id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  /** Of what is drawn once for several lines: lit when one of them is. */
  const shared = (keys: readonly string[]): VisualState => {
    const lit = keys.some((k) => highlight?.near.has(k) || highlight?.edges.has(k));
    return { selected: false, neighbour: lit, dimmed: !!highlight && !lit, textActive: false };
  };
  const lookOf = (ve: ViewEdge) => `${ve.dashed ? ' se-dash' : ''}${ve.plain ? ' se-plain' : ''}${ve.weak ? ' se-weak' : ''}`;
  /** A piece of line that lines share: all of them look the same. */
  const pieceEl = (key: string, keys: readonly string[], draw: (ve: ViewEdge) => preact.ComponentChildren) => {
    const ve = edgesByKey.get(keys[0]);
    if (!ve) return null;
    return (
      <g key={key} class={`${edgeClass(ve, shared(keys))} se-piece${lookOf(ve)}`}>
        {draw(ve)}
      </g>
    );
  };
  const edgesByKey = new Map(layout?.wires ? layout.edges.map((e) => [e.key, veOf(e)]) : []);
  /** What is lit is drawn last: over what is not. */
  const litLast = <T extends { edges: string[] }>(all: readonly T[]): T[] => [...all].sort((a, b) => Number(shared(a.edges).neighbour) - Number(shared(b.edges).neighbour));

  return (
    <div class="sv-canvas" ref={wrapRef} onClickCapture={onceOnly} onDblClickCapture={onceOnly}>
      <svg
        ref={svgRef}
        class="sv-svg"
        // lower case: in an SVG the other way of writing it is no attribute at all
        {...(onStep ? { tabindex: 0, role: 'group' as const, onKeyDown } : { role: 'img' as const })}
        aria-label={`${label ?? 'How the parts connect'}${onStep ? ': go with the arrow keys, open with Enter' : ''}`}
        {...grab.on}
        onClick={() => onSelect(undefined)}
        onContextMenu={onMenu && ((e) => onMenu(e, {}))}
      >
        {layout && layout.nodes.length ? (
          <g ref={vpRef}>
            {layout.nodes.filter((n) => n.container).map(nodeEl)}
            {litLast(layout.wires ?? []).map((w) =>
              pieceEl(`${w.edges[0]} ${w.points[0].x} ${w.points[0].y}`, w.edges, (ve) => {
                const head = w.end ? arrowHead(w.points, edgeStrokeWidth(ve)) : null;
                return (
                  <>
                    <path class="se-line" d={pathFor(head?.line ?? w.points)} style={{ strokeWidth: edgeStrokeWidth(ve) }} />
                    {head ? <path class="se-head" d={head.head} /> : null}
                  </>
                );
              }),
            )}
            <g class={layout.wires ? 'se-ways' : undefined}>
              {layout.edges.map((e) => {
                const ve = veOf(e);
                return (
                  <EdgeShape
                    key={e.key}
                    e={e}
                    ve={ve}
                    cls={`${edgeClass(ve, edgeState(e.key))} ${liveEdgeClass(live?.edges.get(e.key))}${lookOf(ve)}`}
                    deco={live?.edges.get(e.key)}
                    title={[ve.plain ? '' : (ve.tip ?? (page ? edgeLabel(ve, styles) : edgeTooltip(ve, names, styles))), live?.edges.get(e.key)?.title].filter(Boolean).join('\n')}
                    onEnter={() => showTip(e, ve)}
                    onLeave={hideTip}
                    onMenu={onMenu && ((ev) => onMenu(ev, { edge: ve }))}
                    onClick={() => {
                      if (onEdge?.(ve) || !ve.links.length) return;
                      onSelect(ve.links.length === 1 ? { type: 'link', id: ve.links[0].id } : { type: 'edge', key: ve.key });
                    }}
                    onOpen={onEdgeOpen && (() => onEdgeOpen(ve))}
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
            {layout.labels?.map((l) => (
              <g key={`${l.x} ${l.y}`} class={`se-label${shared(l.edges).dimmed ? ' se-dim' : ''}${shared(l.edges).neighbour ? ' se-lit' : ''}`} transform={`translate(${l.x},${l.y})`}>
                <rect x={-l.w / 2} y={-8} width={l.w} height={16} rx={3} />
                <text y={4} text-anchor="middle">
                  {l.text}
                </text>
              </g>
            ))}
            {layout.edges.map((e) => {
              const words = layout.labels ? undefined : wordsOf(e, veOf(e));
              if (!words) return null;
              const w = textWidth(words.text, SMALL) + 8;
              return (
                <g key={e.key} class={`se-label${highlight && !highlight.near.has(e.key) && !highlight.edges.has(e.key) ? ' se-dim' : ''}`} transform={`translate(${words.at.x},${words.at.y})`}>
                  <rect x={-w / 2} y={-8} width={w} height={16} rx={3} />
                  <text y={4} text-anchor="middle">
                    {words.text}
                  </text>
                </g>
              );
            })}
          </g>
        ) : null}
      </svg>
      <div class="sv-tip" ref={tipRef} />
      <div class="sv-zoom" role="group" aria-label="Zoom">
        {layout?.fallback ? <span class="sv-warntext">drawn as a plain grid</span> : null}
        <IconButton name="minus" label="Zoom Out" hint="-" on={() => zoom(1 / 1.25)} />
        <span class="sv-zoom-n">{zoomPct}%</span>
        <IconButton name="plus" label="Zoom In" hint="=" on={() => zoom(1.25)} />
        <IconButton name="fit" label="Fit to Window" hint="f" on={fitAll} />
      </div>
      {busy ? <div class="sv-progress" role="progressbar" aria-label="Drawing the map" /> : null}
      {showKey && layout?.edges.length ? <MapKey edges={layout.edges.map(veOf)} live={layout.edges.some((e) => WITH_TRAFFIC.has(live?.edges.get(e.key)?.state))} /> : null}
    </div>
  );
}

/** Above this many lines around what is picked, their words would cover the map. */
const MOST_WORDS = 14;

/** The middle of the longest level part of a line: where words fit best. */
function flatPart(points: SysPEdge['points']): { x: number; y: number; length: number } {
  let best: { x: number; y: number } | undefined;
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const [p, q] = [points[i - 1], points[i]];
    const w = Math.abs(q.x - p.x);
    if (Math.abs(q.y - p.y) < 1 && w > length) {
      length = w;
      best = { x: (p.x + q.x) / 2, y: p.y };
    }
  }
  return { ...(best ?? midpoint(points)), length };
}

const WITH_TRAFFIC: ReadonlySet<LinkLiveState | undefined> = new Set<LinkLiveState | undefined>(['observed', 'error', 'live-only']);

/** Only the kinds of line that are on the screen now. */
function MapKey({ edges, live }: { edges: ViewEdge[]; live: boolean }) {
  const some = (is: (e: ViewEdge) => boolean) => edges.some((e) => !e.plain && is(e));
  const rows: Array<[shown: boolean, cls: string, text: string]> = [
    [some((e) => !e.inferred && !e.dashed && !e.weak && e.status !== 'missing'), 'sv-ls', 'Seen in the code'],
    [some((e) => e.inferred && !e.dashed), 'sv-ls sv-ls-inferred', 'Worked out'],
    [some((e) => !!e.dashed), 'sv-ls sv-ls-saving', 'Saving starts it'],
    [some((e) => !!e.weak), 'sv-ls sv-ls-weak', 'Same record'],
    [some((e) => e.status === 'confirmed'), 'sv-ls-tick', 'In your map, found'],
    [some((e) => e.status === 'missing'), 'sv-ls-cross', 'In your map, not found'],
    [live, 'sv-ls sv-ls-live', 'Live traffic'],
  ];
  return (
    <div class="sv-legend" aria-label="Kinds of line">
      {rows.map(([shown, cls, text]) =>
        shown ? (
          <span key={text}>
            <i class={cls}>{cls === 'sv-ls-tick' ? '✓' : cls === 'sv-ls-cross' ? '✗' : ''}</i>
            {text}
          </span>
        ) : null,
      )}
    </div>
  );
}

// ---------------------------------------------------------------- pieces

interface BoxProps {
  p: SysPNode;
  vn: ViewNode;
  cls: string;
  styles: SystemModel['styles'];
  onClick: () => void;
  onOpen: () => void;
  onToggle: () => void;
  onMenu?: (e: MouseEvent) => void;
}

/** lay's icon for a kind it knows. A kind that a pack made up has the pack's short text, in the pack's colour. */
function KindMark({ styles, kind, y }: { styles: SystemModel['styles']; kind: string; y: number }) {
  // a box that is no part: "3 more", or a note that there is nothing
  if (kind === 'more') return null;
  const icon = knownPart(kind);
  if (icon) return <path class={`sn-icon ic-${icon}`} d={iconPath(icon)} transform={`translate(8,${y})`} />;
  const s = nodeStyleOf(styles, kind);
  const c = tint(s.color);
  return (
    <>
      <rect class="sn-tag" x={8} y={y} width={16} height={16} rx={3} style={c ? { stroke: c } : undefined} />
      <text class="sn-glyph" x={16} y={y + 11.5} text-anchor="middle" style={c ? { fill: c } : undefined}>
        {s.glyph.slice(0, 2)}
      </text>
    </>
  );
}

function Box({ p, vn, cls, styles, onClick, onOpen, onToggle, onMenu }: BoxProps) {
  const end = boxEnd(vn);
  const tall = p.h > HEADER_H && !p.container;
  // a box can be higher than its two lines of text, for all that goes into it: they stay in its middle
  const down = tall ? (p.h - TALL_H) / 2 : 0;
  const icon = tall ? (p.h - 16) / 2 : (HEADER_H - 16) / 2;
  const room = p.w - NAME_X - end.w - 8;
  // the overview brings its own text and one width for a column: cut it to the box
  const name = vn.title === undefined ? nodeLabel(vn) : cutTo(vn.title, room);
  const more = p.container ? headText(vn) : '';
  let right = p.w - 8;
  const place = (w: number) => (right -= w) + w;
  const turn = vn.expandable || vn.collapsed ? place(16) - 13 : undefined;
  const count = end.more ? place(textWidth(end.more, SMALL) + 8) : 0;
  const mark = end.marker ? place(textWidth(end.marker.text, SMALL) + 8) : 0;
  const left = vn.node.kind === 'more' ? 10 : NAME_X;
  return (
    <g
      class={cls}
      data-nid={p.id}
      transform={`translate(${p.x},${p.y})`}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onDblClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      onContextMenu={onMenu}
    >
      <title>{vn.title === undefined ? nodeTooltip(vn, styles) : `${vn.node.pack === 'focus' ? vn.title : vn.node.name}\n${vn.sub}`}</title>
      <rect class="sn-box" width={p.w} height={p.h} rx={4} />
      {p.container ? <path class="sn-rule" d={`M0 ${HEADER_H}H${p.w}`} /> : null}
      <KindMark styles={styles} kind={vn.node.kind} y={icon} />
      <text class="sn-title" x={left} y={18.5 + down}>
        {name}
      </text>
      {tall ? (
        <text class="sn-sub" x={left} y={34.5 + down}>
          {cutTo(vn.sub ?? '', p.w - left - 8, SMALL)}
        </text>
      ) : more ? (
        <text class="sn-sub" x={left + textWidth(name) + 10} y={18.5}>
          {more}
        </text>
      ) : null}
      {end.marker ? (
        <text class={`sn-marker sn-marker-${end.marker.level}`} x={mark} y={18.5} text-anchor="end">
          <title>{end.marker.title}</title>
          {end.marker.text}
        </text>
      ) : null}
      {end.more ? (
        <text class="sn-more" x={count} y={18.5} text-anchor="end">
          {end.more}
        </text>
      ) : null}
      {turn === undefined ? null : (
        <g
          class="sn-toggle"
          transform={`translate(${turn},7)`}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
          onDblClick={(e) => e.stopPropagation()}
        >
          <rect width={16} height={16} />
          <path d={iconPath(p.container ? 'down' : 'right')} transform="translate(2,2) scale(0.75)" />
        </g>
      )}
    </g>
  );
}

interface EdgeProps {
  e: SysPEdge;
  ve: ViewEdge;
  cls: string;
  title: string;
  deco?: LinkDecoration;
  onEnter: () => void;
  onLeave: () => void;
  onClick: () => void;
  onOpen?: () => void;
  onMenu?: (e: MouseEvent) => void;
}

function EdgeShape({ e, ve, cls, title, deco, onEnter, onLeave, onClick, onOpen, onMenu }: EdgeProps) {
  const full = pathFor(e.points);
  if (!full) return null;
  const w = liveStrokeWidth(edgeStrokeWidth(ve), deco);
  const ah = ve.plain ? null : arrowHead(e.points, w);
  const mid = ve.status ? flatPart(e.points) : null;
  return (
    <g class={cls} data-ekey={e.key}>
      <path class="se-halo" d={full} />
      <path class="se-line" d={ah ? pathFor(ah.line) : full} style={{ strokeWidth: w }} />
      {ah ? <path class="se-head" d={ah.head} /> : null}
      {mid ? (
        <g class={`se-mark se-mark-${ve.status}`} transform={`translate(${mid.x},${mid.y})`}>
          <circle r={7} />
          <text y={4} text-anchor="middle">
            {ve.status === 'missing' ? '✗' : '✓'}
          </text>
        </g>
      ) : null}
      <path
        class="se-hit"
        d={full}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        onContextMenu={onMenu}
        onClick={(ev) => {
          ev.stopPropagation();
          if (ev.detail < 2) onClick();
        }}
        onDblClick={(ev) => {
          ev.stopPropagation();
          onOpen?.();
        }}
      >
        <title>{title}</title>
      </path>
    </g>
  );
}
