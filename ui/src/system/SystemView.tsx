/**
 * The System map: how the codebase runs and connects (the model of data.ts), with live traffic drawn over it when the
 * server serves /api/live/*.
 * Two ways to draw it: the overview (focus.ts: apps, then one app, then two apps side by side), which a large model
 * opens on, and every part at once, with filters.
 * This page is the drawing only. What stands around it (tree, icons, path, panel, commands) reads what is shown here,
 * and asks for a change, through screen.ts. What is picked comes and goes through its props.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { item } from '../frame/menus';
import type { PageRef } from '../pages';
import { valueOf } from '../settings';
import { openMenu, pickedOnMap, showPanel, useStore } from '../state';
import { sentence } from '../util';
import { liveGraphKey, mergeLiveGraph } from '../live/decorate';
import { LiveLinkDetail, LiveNodeDetail } from '../live/LiveLinkDetail';
import { useLive, useLiveDecorations } from '../live/useLive';
import { Canvas } from './Canvas';
import { opens } from './clicks';
import { useSystem } from './data';
import { EdgeDetailPanel, LinkDetailPanel, NodeDetailPanel, Overview, type DetailActions } from './Detail';
import {
  columnLayout,
  factsOf,
  findIn,
  FOCUS_THRESHOLD,
  lineKey,
  OVERVIEW,
  parsePlace,
  pickString,
  pickedAt,
  pickedIn,
  pinned,
  placeExists,
  placeFor,
  placeForLink,
  placeString,
  samePlace,
  sceneFor,
  sceneView,
  trailFor,
  type Place,
} from './focus';
import { FindBox } from './FindBox';
import { ListPanel, OverviewPanel, PairPanel, UnitPanel } from './FocusPanels';
import {
  buildIndex,
  buildViewGraph,
  defaultCollapsed,
  emptyFilters,
  highlightFor,
  resolveSelection,
  revealIn,
  selectionString,
  toggled,
  unhide,
  without,
  type Selection,
  type SysFilters,
  type SysIndex,
  type ViewEdge,
  type ViewGraph,
} from './graph';
import { EmptyState } from './Panels';
import { partMenu } from './part-menu';
import { PartsState } from './PartsState';
import { screen, type SystemScreen } from './screen';
import './system.css';

export interface SystemViewProps {
  /** Is it the page that is shown? Only then it answers keys. */
  active: boolean;
  /** Jump to the code model entity a node is anchored to. */
  onOpenCodeEntity?: (entityId: string) => void;
  /** A node id or a link id (`kind|from|to`). Changing it later moves the selection (hash navigation). */
  initialSelection?: string;
  /** Called on user actions only, with a node id, a link id, or undefined. `instead`: of the pick just before it. */
  onSelectionChange?: (id: string | undefined, instead?: boolean) => void;
  /** Open the page of a function, or of an object's fields. */
  onOpenPage: (page: PageRef) => void;
}

type Mode = 'focus' | 'map';

/** Deeper trails drop their middle steps; the overview always stays first. */
const TRAIL_MAX = 5;
const NONE: ReadonlySet<string> = new Set<string>();
/** So long a second click may take to come: the panel must not move the box away from under it. */
const SECOND_CLICK_MS = 280;
/** So long after its first click a double click can still come, on a slow setting of the system. */
const DOUBLE_CLICK_MS = 900;

export function SystemView(props: SystemViewProps) {
  const load = useSystem();
  const hideWorkedOut = useStore((s) => valueOf(s.settings, 'systemMap.hideWorkedOutLinks'));
  const startView = useStore((s) => valueOf(s.settings, 'systemMap.startView'));
  const showKey = useStore((s) => valueOf(s.settings, 'systemMap.showKey'));
  const noFilters = (): SysFilters => ({ ...emptyFilters(), hideInferred: hideWorkedOut });
  const [filters, setFilters] = useState<SysFilters>(noFilters);
  /** Undefined until the user folds or unfolds something: then the boxes of the first model that has any. */
  const [folded, setFolded] = useState<ReadonlySet<string> | undefined>(undefined);
  const firstFold = useRef<ReadonlySet<string> | undefined>(undefined);
  if (!firstFold.current && load.index?.byId.size) firstFold.current = defaultCollapsed(load.index);
  const collapsed = folded ?? firstFold.current ?? NONE;
  const setCollapsed = (next: ReadonlySet<string> | ((c: ReadonlySet<string>) => ReadonlySet<string>)) =>
    setFolded((c) => (typeof next === 'function' ? next(c ?? firstFold.current ?? NONE) : next));
  const [sel, setSel] = useState<Selection | undefined>(undefined);
  const [backTo, setBackTo] = useState<Selection | undefined>(undefined);
  const [focus, setFocus] = useState<{ ids: string[]; n: number } | undefined>(undefined);
  const [fitToken, setFitToken] = useState(0);
  const focusSeq = useRef(0);
  const [finding, setFinding] = useState(0);
  /** What was searched for last: Find opens with it again. */
  const searched = useRef('');
  /** The match that is shown. */
  const [match, setMatch] = useState<string | undefined>(undefined);
  const [modeChoice, setModeChoice] = useState<Mode | undefined>(undefined);
  /** Focus views: the way here, last = shown. */
  const [trail, setTrail] = useState<Place[]>(() => [OVERVIEW]);
  /** Capped lists the user opened on this view. */
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [list, setList] = useState<{ title: string; ids: string[] } | undefined>(undefined);

  // Live traffic is drawn over the static model: what only traffic knows joins the graph, checks ignore it.
  const liveOn = useStore((s) => s.liveOn);
  const live = useLive(liveOn && props.active);
  const overlay = liveOn ? live.overlay : undefined;
  const staticModel = load.model;
  const model = useMemo(() => (staticModel ? mergeLiveGraph(staticModel, overlay) : undefined), [staticModel, liveGraphKey(overlay)]);
  const index = useMemo(() => (model === staticModel ? load.index : model && buildIndex(model)), [model]);
  const report = load.report;
  // The static node count decides, so that live traffic never flips the way the model is drawn.
  const mode: Mode = modeChoice ?? (staticModel?.nodes.length && (startView === 'auto' ? staticModel.nodes.length > FOCUS_THRESHOLD : startView === 'overview') ? 'focus' : 'map');
  const focusMode = mode === 'focus';
  const facts = useMemo(() => (focusMode && model && index ? factsOf(model, index) : undefined), [focusMode, model, index]);
  const top = trail[trail.length - 1];
  const place = facts && placeExists(facts, top) ? top : OVERVIEW;
  const picked = sel?.type === 'link' ? index?.linkById.get(sel.id) : undefined;
  const scene = useMemo(() => (facts ? sceneFor(facts, place, pinned(facts, open, picked)) : undefined), [facts, trail, open, picked]);
  const drawn = useMemo(() => (scene ? sceneView(scene, report?.nodeFlags) : undefined), [scene, report]);
  const sceneGraph = useMemo(() => (drawn && scene && facts ? findIn(facts, drawn, scene, filters.text) : undefined), [drawn, filters.text]);
  const columns = useMemo(() => (scene ? (v: ViewGraph) => columnLayout(scene, v) : undefined), [scene]);
  const mapGraph = useMemo(
    () => (!focusMode && model && index ? buildViewGraph(model, index, { filters, collapsed, flags: report?.nodeFlags }) : undefined),
    [focusMode, model, index, report, filters, collapsed],
  );
  const view = focusMode ? sceneGraph : mapGraph;
  const highlight = useMemo(() => {
    const h = view && index ? highlightFor(view, index, sel) : undefined;
    // a focus view that has no line for the selected link stays lit rather than all dimmed
    return focusMode && sel?.type === 'link' && !h?.edges.size ? undefined : h;
  }, [view, index, sel]);
  const decorations = useLiveDecorations(view, liveOn ? live : undefined);

  const firstHide = useRef(true);
  useEffect(() => {
    if (!firstHide.current) setFilters((f) => ({ ...f, hideInferred: hideWorkedOut }));
    firstHide.current = false;
  }, [hideWorkedOut]);

  // ---------------------------------------------------------------- selection
  const lastReported = useRef<string | undefined>(undefined);
  const lastProp = useRef<string | undefined>(undefined);

  const tell = (value: string | undefined, instead = false) => {
    if (value !== lastReported.current) {
      lastReported.current = value;
      props.onSelectionChange?.(value, instead);
    }
  };

  /** What the host remembers for a pick at a place. */
  const said = (next: Selection | undefined, at: Place): string | undefined => {
    if (!focusMode) return selectionString(next);
    return next?.type === 'node' ? pickString(next.id, at) : (selectionString(next) ?? placeString(at));
  };

  /** A user action: select and tell the host. In the overview, selecting nothing is the place itself. */
  const choose = (next: Selection | undefined) => {
    setSel(next);
    if (next) setList(undefined);
    tell(said(next, place));
  };

  const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** When a click on the map last picked something new: a second click on it then goes on from there, as one step. */
  const pickedNow = useRef(-Infinity);
  useEffect(() => () => clearTimeout(soon.current), []);
  /** A click on the map: picks, and shows the details once it is clear that no second click comes. */
  const pick = (next: Selection | undefined) => {
    clearTimeout(soon.current);
    setBackTo(undefined);
    setList(undefined);
    const before = lastReported.current;
    choose(next);
    if (lastReported.current !== before) pickedNow.current = performance.now();
    if (next) soon.current = setTimeout(pickedOnMap, SECOND_CLICK_MS);
  };

  // ---------------------------------------------------------------- focus views
  const land = (next: Place[], picked?: Selection) => {
    setTrail(next);
    setOpen(new Set());
    setList(undefined);
    setBackTo(undefined);
    setSel(picked);
  };

  /** Open a place from where we are (back returns here). `byDouble`: with a double click, whose first click picked it. */
  const go = (p: Place, picked?: Selection, byDouble = false) => {
    const at = trail.findIndex((x) => samePlace(x, p));
    let next = at >= 0 ? trail.slice(0, at + 1) : trail.length < 2 && facts ? trailFor(facts, p) : [...trail, p];
    if (next.length > TRAIL_MAX) next = [next[0], ...next.slice(next.length - TRAIL_MAX + 1)];
    land(next, picked);
    tell(said(picked, p), byDouble && performance.now() - pickedNow.current < DOUBLE_CLICK_MS);
  };

  const step = (i: number) => {
    const next = trail.slice(0, i + 1);
    land(next);
    tell(placeString(next[next.length - 1]));
  };

  /** Where a node is shown, and what stays selected when that place is about something bigger. */
  const nodePlace = (id: string): [Place, Selection | undefined] => {
    const p = placeFor(facts!, id);
    const own = (p.level === 'unit' || p.level === 'item') && p.id === id;
    return [p, own ? undefined : { type: 'node', id }];
  };

  const toWhole = () => {
    setModeChoice('map');
    setList(undefined);
    setSel(undefined);
    if (!index || place.level === 'overview') return;
    const ids = place.level === 'pair' ? [place.a, place.b] : [place.id];
    for (const id of ids) {
      setFilters((f) => unhide(index, f, id, report?.nodeFlags));
      setCollapsed((c) => revealIn(index, c, id));
    }
    if (ids.length === 1) setSel({ type: 'node', id: ids[0] });
    lookAt(ids);
  };

  const toOverview = () => {
    setModeChoice('focus');
    setFocus(undefined);
    land([OVERVIEW]);
    tell(undefined);
  };

  /** Make a node visible (filters, collapsed ancestors) and centre it. */
  const show = (idx: SysIndex, id: string) => {
    setFilters((f) => unhide(idx, f, id, report?.nodeFlags));
    setCollapsed((c) => revealIn(idx, c, id));
    setFocus({ ids: [id], n: ++focusSeq.current });
  };

  const showLink = (idx: SysIndex, linkId: string) => {
    const l = idx.linkById.get(linkId);
    if (!l) return;
    if (facts) {
      go(placeForLink(facts, l), { type: 'link', id: linkId });
      return;
    }
    setFilters((f) => {
      let next = unhide(idx, unhide(idx, f, l.to, report?.nodeFlags), l.from, report?.nodeFlags);
      if (next.linkKindsOff.has(l.kind)) next = { ...next, linkKindsOff: without(next.linkKindsOff, l.kind) };
      if (next.packsOff.has(l.pack)) next = { ...next, packsOff: without(next.packsOff, l.pack) };
      if (next.hideInferred && l.confidence === 'inferred') next = { ...next, hideInferred: false };
      return next;
    });
    setCollapsed((c) => revealIn(idx, revealIn(idx, c, l.to), l.from));
    setFocus({ ids: [l.from, l.to].filter((x) => idx.byId.has(x)), n: ++focusSeq.current });
  };

  const isDrawn = (id: string) => !!scene?.boxes.some((b) => b.id === id);
  const lookAt = (ids: string[]) => setFocus({ ids, n: ++focusSeq.current });

  const goNode = (id: string) => {
    if (!index?.byId.has(id)) return;
    setBackTo(undefined);
    if (facts && isDrawn(id)) {
      choose({ type: 'node', id });
      lookAt([id]);
      return;
    }
    if (facts) {
      go(...nodePlace(id));
      return;
    }
    choose({ type: 'node', id });
    show(index, id);
  };

  // Selection handed in by the host (on load, and again when it changes). Echoes of our own reports
  // are ignored, so a host that mirrors the selection into its URL does not loop.
  useEffect(() => {
    if (!index) return;
    const value = props.initialSelection;
    if (value === lastProp.current) return;
    lastProp.current = value;
    if (value === lastReported.current) return;
    lastReported.current = value;
    const id = pickedIn(value);
    if (facts) {
      const at = pickedAt(facts, value);
      if (id && (at ? samePlace(at, place) : isDrawn(id))) {
        setList(undefined);
        setSel({ type: 'node', id });
        return;
      }
      const link = value ? index.linkById.get(value) : undefined;
      const p = at ?? (link ? placeForLink(facts, link) : id ? placeFor(facts, id) : parsePlace(facts, value)) ?? OVERVIEW;
      let picked: Selection | undefined;
      if (link) picked = { type: 'link', id: link.id };
      else if (id && index.byId.has(id)) picked = { type: 'node', id };
      else if (value && index.byId.has(value)) picked = nodePlace(value)[1];
      land(trailFor(facts, p), picked);
      return;
    }
    const next = resolveSelection(index, id ?? value);
    setSel(next);
    if (!next) return;
    if (next.type === 'node') show(index, next.id);
    else if (next.type === 'link') showLink(index, next.id);
  }, [props.initialSelection, index]);

  // A reload may have removed what was selected.
  useEffect(() => {
    if (index && sel && sel.type !== 'edge' && !resolveSelection(index, sel.id)) setSel(undefined);
  }, [index]);

  const actions: DetailActions = {
    goNode,
    pickLink: (id) => {
      if (sel && sel.type !== 'link') setBackTo(sel);
      choose({ type: 'link', id });
    },
    openCode: props.onOpenCodeEntity,
    openFunction: (id) => props.onOpenPage({ kind: 'function', id }),
    openFields: (id) => props.onOpenPage({ kind: 'fields', id }),
  };

  // ---------------------------------------------------------------- find
  const matches = view?.matches ?? [];
  const matchAt = match === undefined ? -1 : matches.indexOf(match);
  const find = (text: string) => {
    setFilters({ ...filters, text });
    setMatch(undefined);
  };
  const startFind = () => {
    if (!finding && searched.current) find(searched.current);
    setFinding((n) => n + 1);
  };
  const nextMatch = (by: 1 | -1) => {
    if (!finding) return startFind();
    if (!matches.length) return;
    const id = matches[matchAt < 0 ? (by > 0 ? 0 : matches.length - 1) : (matchAt + by + matches.length) % matches.length];
    setMatch(id);
    // one that stands behind "+ 4 more": the rest of that list is shown first
    const more = scene?.boxes.find((b) => b.rest?.includes(id))?.more;
    if (!more) return goNode(id);
    setOpen((o) => new Set([...o, more]));
    choose({ type: 'node', id });
    lookAt([id]);
  };
  const endFind = () => {
    searched.current = filters.text;
    setFinding(0);
    find('');
  };

  // ---------------------------------------------------------------- clicks
  /** The second click on a box: what the box stands for, or else what is known about it. */
  const open2 = (id: string) => {
    clearTimeout(soon.current);
    const node = index?.byId.get(id);
    const does = node && opens(node, scene?.boxes.find((b) => b.id === id), !focusMode && !!index?.children.get(id)?.length);
    if (!does) pickedOnMap();
    else if ('page' in does) props.onOpenPage(does.page);
    else if ('place' in does) go(does.place, undefined, true);
    else if ('fold' in does) setCollapsed((c) => toggled(c, does.fold));
  };

  /** A click in the overview. A box that stands for the rest of a list acts at once: there is nothing to pick. */
  const onSceneSelect = (next: Selection | undefined) => {
    const box = next?.type === 'node' ? scene?.boxes.find((b) => b.id === next.id) : undefined;
    if (box?.more) {
      const key = box.more;
      setOpen((o) => toggled(o, key));
    } else if (box?.list) {
      choose(undefined);
      setList({ title: box.title, ids: box.list });
      pickedOnMap();
    } else pick(next && box && !index?.byId.has(box.id) ? undefined : next);
  };

  const lineOf = (edge: ViewEdge) => scene?.lines.find((l) => lineKey(l) === edge.key);

  const mapMenu = (e: MouseEvent, on: { node?: string; edge?: ViewEdge }) => {
    const node = on.node ? index?.byId.get(on.node) : undefined;
    const box = scene?.boxes.find((b) => b.id === on.node);
    if (on.node && !node) return e.preventDefault();
    if (node && model) {
      pick({ type: 'node', id: node.id });
      clearTimeout(soon.current);
      const does = opens(node, box, !focusMode && !!index?.children.get(node.id)?.length);
      const text = !does || 'list' in does || 'unfold' in does ? undefined : 'fold' in does ? (collapsed.has(node.id) ? 'Expand' : 'Collapse') : 'Open';
      return openMenu(e, partMenu(model.root, node, { open: text && { text, on: () => open2(node.id) }, openCode: props.onOpenCodeEntity }));
    }
    if (on.edge) {
      const edge = on.edge;
      const to = lineOf(edge)?.go;
      pickEdge(edge);
      clearTimeout(soon.current);
      return openMenu(e, [...(to && !samePlace(to, place) ? [{ text: 'Open Both Side by Side', on: () => go(to) }] : []), { text: 'Show Details', on: () => showPanel('details') }]);
    }
    openMenu(e, [item('lay.map.fit'), item('actions.find'), '-', focusMode ? item('lay.map.whole') : item('lay.map.overview'), item('lay.map.unfoldAll'), item('lay.map.foldAll'), '-', item('lay.reload')]);
  };

  const pickEdge = (edge: ViewEdge) => pick(edge.links.length === 1 && !lineOf(edge)?.go ? { type: 'link', id: edge.links[0].id } : { type: 'edge', key: edge.key });

  // ---------------------------------------------------------------- render
  const drawable = !!model && model.nodes.length > 0;

  let center;
  if (!model) center = <PartsState error={load.error} />;
  else if (!drawable) center = <EmptyState model={model} />;
  else if (view)
    center = (
      <Canvas
        key={focusMode ? `focus ${placeString(place) ?? ''}` : 'map'}
        active={props.active}
        view={view}
        columns={focusMode ? columns : undefined}
        styles={model.styles}
        highlight={highlight}
        textActive={!!filters.text.trim()}
        live={decorations}
        focus={focus}
        fitToken={fitToken}
        showKey={showKey}
        onSelect={focusMode ? onSceneSelect : pick}
        onToggle={(id) => setCollapsed((c) => toggled(c, id))}
        onOpen={open2}
        onMenu={mapMenu}
        onEdge={(edge) => {
          if (edge.links.length || lineOf(edge)?.go) pickEdge(edge);
          return true;
        }}
        onEdgeOpen={(edge) => {
          const to = lineOf(edge)?.go;
          clearTimeout(soon.current);
          if (to && !samePlace(to, place)) go(to, undefined, true);
          else pickedOnMap();
        }}
      />
    );

  /** What the panel shows about what is picked, or about the place. */
  const details = () => {
    if (!model || !index) return null;
    let detail;
    const edge = sel?.type === 'edge' ? view?.edges.find((e) => e.key === sel.key) : undefined;
    const back = backTo ? () => choose(backTo) : focusMode ? () => choose(undefined) : undefined;
    const both = edge && lineOf(edge)?.go;
    if (sel?.type === 'node' && facts?.type.has(sel.id)) detail = <UnitPanel key={sel.id} facts={facts} go={go} actions={actions} id={sel.id} />;
    else if (sel?.type === 'node') detail = <NodeDetailPanel model={model} index={index} id={sel.id} actions={actions} />;
    else if (sel?.type === 'link') detail = <LinkDetailPanel model={model} index={index} id={sel.id} actions={actions} onBack={back} />;
    else if (facts && both?.level === 'pair') detail = <PairPanel key={`${both.a} ${both.b}`} facts={facts} go={go} actions={actions} a={both.a} b={both.b} />;
    else if (edge) detail = <EdgeDetailPanel model={model} index={index} edge={edge} actions={actions} />;
    else if (!facts) detail = <Overview model={model} />;
    else if (list) detail = <ListPanel facts={facts} go={go} actions={actions} title={list.title} ids={list.ids} />;
    else if (place.level === 'unit') detail = <UnitPanel key={place.id} facts={facts} go={go} actions={actions} id={place.id} />;
    else if (place.level === 'pair') detail = <PairPanel key={`${place.a} ${place.b}`} facts={facts} go={go} actions={actions} a={place.a} b={place.b} />;
    else if (place.level === 'item') detail = <NodeDetailPanel key={place.id} model={model} index={index} id={place.id} actions={actions} />;
    else detail = <OverviewPanel facts={facts} go={go} actions={actions} />;
    if (liveOn && live.overlay && !sel && facts && !list && (place.level === 'unit' || place.level === 'item')) {
      detail = (
        <>
          {detail}
          <LiveNodeDetail nodeId={place.id} live={live} />
        </>
      );
    }
    if (liveOn && live.overlay && sel) {
      detail = (
        <>
          {detail}
          {sel.type === 'node' ? (
            <LiveNodeDetail nodeId={sel.id} live={live} />
          ) : (
            <LiveLinkDetail linkIds={sel.type === 'link' ? [sel.id] : (edge?.links.map((l) => l.id) ?? [])} live={live} model={model} onPickNode={goNode} />
          )}
        </>
      );
    }
    return detail;
  };

  // ---------------------------------------------------------------- for everything around the map
  const subject = [focusMode ? (placeString(place) ?? '') : '', sel ? (sel.type === 'edge' ? sel.key : sel.id) : '', list?.title ?? ''].join('\n');
  const latest = useRef<SystemScreen['act']>(undefined!);
  latest.current = {
    fit: () => setFitToken((n) => n + 1),
    escape: () => {
      if (finding) endFind();
      else if (sel) choose(undefined);
      else if (facts && list) setList(undefined);
      else if (facts && trail.length > 1) step(trail.length - 2);
    },
    step,
    goNode,
    goLink: (id) => {
      setBackTo(undefined);
      choose({ type: 'link', id });
      if (index) showLink(index, id);
    },
    setFilters,
    resetFilters: () => setFilters({ ...noFilters(), text: filters.text }),
    toWhole,
    toOverview,
    expandAll: () => setCollapsed(new Set()),
    collapseAll: () => index && setCollapsed(new Set(index.children.keys())),
    foldAgain: () => index && setCollapsed(defaultCollapsed(index)),
    find: (on) => (on ? startFind() : endFind()),
    nextMatch,
  };
  const act = useMemo(() => Object.fromEntries(Object.keys(latest.current).map((k) => [k, (...a: unknown[]) => (latest.current[k as keyof SystemScreen['act']] as (...a: unknown[]) => void)(...a)])) as unknown as SystemScreen['act'], []);
  const filtered = filters.packsOff.size + filters.nodeKindsOff.size + filters.linkKindsOff.size > 0 || filters.onlyIssues || filters.hideInferred !== hideWorkedOut;
  useLayoutEffect(() => {
    screen.set({ active: props.active, whole: !focusMode, view: drawable ? view : undefined, facts, trail, picked: sel, filters, filtered, finding: finding > 0, live, subject, details, act });
  });
  useEffect(() => () => screen.set(undefined), []);

  return (
    <div class="system-view" tabIndex={-1}>
      <div class="sv-center">
        {model && load.error ? <div class="sv-banner">Reading your parts again failed: {sentence(load.error.message)} This is what was read before.</div> : null}
        {center}
        {finding && drawable ? <FindBox key="find" asked={finding} text={filters.text} at={matchAt} count={matches.length} onText={find} onNext={nextMatch} onClose={endFind} /> : null}
        {drawable && !focusMode && view && !view.nodes.length ? (
          <div class="sv-overlay">
            <span>Everything is filtered out.</span>
            <button class="btn" onClick={() => act.resetFilters()}>
              Clear All Filters
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
