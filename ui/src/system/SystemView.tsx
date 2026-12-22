/**
 * The System view: how the codebase runs and connects (GET /api/system), with a detail panel with
 * evidence, issues, connection checks and packs, plus the live traffic overlay (ui/src/live) when the
 * server serves /api/live/*.
 * Two ways to draw it: focus views (focus.ts: overview -> app -> two apps side by side), which a large
 * model opens on, and the full topology map with filters.
 * Self-contained: no dependency on the workbench store, so the shell only has to mount it.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { SystemModel } from '../../../src/system/types';
import { liveGraphKey, mergeLiveGraph } from '../live/decorate';
import { LiveLinkDetail, LiveNodeDetail } from '../live/LiveLinkDetail';
import { LivePanel } from '../live/LivePanel';
import { LiveToolbar } from '../live/LiveToolbar';
import { useLive, useLiveDecorations } from '../live/useLive';
import { SystemApiError, systemApi } from './api';
import { Canvas } from './Canvas';
import { runChecks } from './checks';
import { EdgeDetailPanel, LinkDetailPanel, NodeDetailPanel, Overview, type DetailActions } from './Detail';
import {
  buildFacts,
  columnLayout,
  FOCUS_THRESHOLD,
  lineKey,
  OVERVIEW,
  parsePlace,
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
import { FocusBar } from './FocusBar';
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
  type ViewGraph,
} from './graph';
import { IssuesStrip } from './IssuesStrip';
import { ChecksPanel, EmptyState, PackList } from './Panels';
import { Toolbar } from './Toolbar';
import { CronPage } from './CronPage';
import { FunctionsPage } from './FunctionsPage';
import { ObjectTablePage } from './ObjectTablePage';
import { ViewSwitch, type PageView } from './ViewSwitch';
import './system.css';

export interface SystemViewProps {
  /** Jump to the code model entity a node is anchored to. */
  onOpenCodeEntity?: (entityId: string) => void;
  /** A node id or a link id (`kind|from|to`). Changing it later moves the selection (hash navigation). */
  initialSelection?: string;
  /** Called on user actions only, with a node id, a link id, or undefined. */
  onSelectionChange?: (id: string | undefined) => void;
  /** Optional: bump to refetch the model (e.g. after a watch rescan). */
  revision?: number;
}

interface Load {
  model?: SystemModel;
  loading: boolean;
  error?: { status: number; message: string };
}

type Tab = 'detail' | 'live' | 'checks' | 'packs';
type Mode = 'focus' | 'map';

/** Deeper trails drop their middle steps; the overview always stays first. */
const TRAIL_MAX = 5;

export function SystemView(props: SystemViewProps) {
  const [load, setLoad] = useState<Load>({ loading: true });
  const [reloads, setReloads] = useState(0);
  const [filters, setFilters] = useState<SysFilters>(emptyFilters);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [sel, setSel] = useState<Selection | undefined>(undefined);
  const [backTo, setBackTo] = useState<Selection | undefined>(undefined);
  const [tab, setTab] = useState<Tab>('detail');
  const [focus, setFocus] = useState<{ ids: string[]; n: number } | undefined>(undefined);
  const [fitToken, setFitToken] = useState(0);
  const focusSeq = useRef(0);
  const collapseInit = useRef(false);
  const matchAt = useRef(-1);
  const filterRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  const [pageView, setPageView] = useState<PageView>('system');
  /** The function whose ripple page is open, and the object whose field table is open. */
  const [fnId, setFnId] = useState<string | undefined>(undefined);
  const [tableId, setTableId] = useState<string | undefined>(undefined);
  /** The pages this one was reached from, for "back". */
  const [fnTrail, setFnTrail] = useState<string[]>([]);
  const selectFunction = (id: string | undefined) => {
    setFnTrail((t) => (id && fnId && id !== fnId ? [...t, fnId] : id ? t : []));
    setFnId(id);
  };
  const backFunction = () => {
    setFnId(fnTrail[fnTrail.length - 1]);
    setFnTrail(fnTrail.slice(0, -1));
  };
  const openFunction = (id: string) => {
    setFnTrail([]);
    setFnId(id);
    setTableId(undefined);
    setPageView('functions');
  };
  /** A field table opened from the map: there is no function page to come back to. */
  const openFields = (id: string) => {
    setFnTrail([]);
    setFnId(undefined);
    setTableId(id);
    setPageView('functions');
  };
  const [modeChoice, setModeChoice] = useState<Mode | undefined>(undefined);
  /** Focus views: the way here, last = shown. */
  const [trail, setTrail] = useState<Place[]>(() => [OVERVIEW]);
  /** Capped lists the user opened on this view. */
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [list, setList] = useState<{ title: string; ids: string[] } | undefined>(undefined);

  useEffect(() => {
    const ac = new AbortController();
    setLoad((s) => ({ model: s.model, loading: true }));
    systemApi.model(ac.signal).then(
      (model) => {
        if (ac.signal.aborted) return;
        const index = buildIndex(model);
        if (!collapseInit.current && model.nodes.length) {
          collapseInit.current = true;
          setCollapsed(defaultCollapsed(index));
        } else setCollapsed((c) => new Set([...c].filter((id) => index.byId.has(id))));
        setLoad({ model, loading: false });
      },
      (e: unknown) => {
        if (ac.signal.aborted) return;
        const error = { status: e instanceof SystemApiError ? e.status : 0, message: e instanceof Error ? e.message : String(e) };
        setLoad((s) => ({ model: s.model, loading: false, error }));
      },
    );
    return () => ac.abort();
  }, [reloads, props.revision]);

  // Live traffic is drawn over the static model: what only traffic knows joins the graph, checks ignore it.
  const [liveOn, setLiveOn] = useState(true);
  const live = useLive({ enabled: liveOn });
  const overlay = liveOn ? live.overlay : undefined;
  const staticModel = load.model;
  const model = useMemo(() => (staticModel ? mergeLiveGraph(staticModel, overlay) : undefined), [staticModel, liveGraphKey(overlay)]);
  const index = useMemo(() => (model ? buildIndex(model) : undefined), [model]);
  const report = useMemo(() => (staticModel ? runChecks(staticModel, buildIndex(staticModel)) : undefined), [staticModel]);
  // The static node count decides, so that live traffic never flips the way the model is drawn.
  const mode: Mode = modeChoice ?? (staticModel && staticModel.nodes.length > FOCUS_THRESHOLD ? 'focus' : 'map');
  const focusMode = mode === 'focus';
  const facts = useMemo(() => (focusMode && model && index ? buildFacts(model, index) : undefined), [focusMode, model, index]);
  const top = trail[trail.length - 1];
  const place = facts && placeExists(facts, top) ? top : OVERVIEW;
  const picked = sel?.type === 'link' ? index?.linkById.get(sel.id) : undefined;
  const scene = useMemo(() => (facts ? sceneFor(facts, place, pinned(facts, open, picked)) : undefined), [facts, trail, open, picked]);
  const sceneGraph = useMemo(() => (scene ? sceneView(scene, report?.nodeFlags) : undefined), [scene, report]);
  const columns = useMemo(() => (scene ? (v: ViewGraph) => columnLayout(scene, v, model?.styles) : undefined), [scene]);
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

  useEffect(() => {
    matchAt.current = -1;
  }, [filters.text]);

  // ---------------------------------------------------------------- selection
  const lastReported = useRef<string | undefined>(undefined);
  const lastProp = useRef<string | undefined>(undefined);

  const tell = (value: string | undefined) => {
    if (value !== lastReported.current) {
      lastReported.current = value;
      props.onSelectionChange?.(value);
    }
  };

  /** A user action: select and tell the host. In a focus view, selecting nothing is the place itself. */
  const choose = (next: Selection | undefined) => {
    setSel(next);
    if (next) {
      setTab('detail');
      setList(undefined);
    }
    tell(selectionString(next) ?? (focusMode ? placeString(place) : undefined));
  };

  // ---------------------------------------------------------------- focus views
  const land = (next: Place[], picked?: Selection) => {
    setTrail(next);
    setOpen(new Set());
    setList(undefined);
    setBackTo(undefined);
    setSel(picked);
    setTab('detail');
  };

  /** A click may remove the element that had keyboard focus: keep Esc and / working. */
  const keepKeys = () =>
    setTimeout(() => {
      const el = rootRef.current;
      if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
    }, 30);

  /** Open a place from where we are (back returns here). */
  const go = (p: Place, picked?: Selection) => {
    const at = trail.findIndex((x) => samePlace(x, p));
    let next = at >= 0 ? trail.slice(0, at + 1) : trail.length < 2 && facts ? trailFor(facts, p) : [...trail, p];
    if (next.length > TRAIL_MAX) next = [next[0], ...next.slice(next.length - TRAIL_MAX + 1)];
    land(next, picked);
    tell(selectionString(picked) ?? placeString(p));
    keepKeys();
  };

  const step = (i: number) => {
    const next = trail.slice(0, i + 1);
    land(next);
    tell(placeString(next[next.length - 1]));
    keepKeys();
  };

  /** Where a node is shown, and what stays selected when that place is about something bigger. */
  const nodePlace = (id: string): [Place, Selection | undefined] => {
    const p = placeFor(facts!, id);
    const own = (p.level === 'unit' || p.level === 'item') && p.id === id;
    return [p, own ? undefined : { type: 'node', id }];
  };

  const toFullMap = () => {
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
    setFocus({ ids, n: ++focusSeq.current });
  };

  const toOverview = () => {
    setModeChoice('focus');
    setFocus(undefined);
    land([OVERVIEW]);
    tell(undefined);
    keepKeys();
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

  const goNode = (id: string) => {
    if (!index?.byId.has(id)) return;
    setBackTo(undefined);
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
    if (facts) {
      const link = value ? index.linkById.get(value) : undefined;
      const p = (link ? placeForLink(facts, link) : parsePlace(facts, value)) ?? OVERVIEW;
      let picked: Selection | undefined;
      if (link) picked = { type: 'link', id: link.id };
      else if (value && index.byId.has(value)) picked = nodePlace(value)[1];
      land(trailFor(facts, p), picked);
      return;
    }
    const next = resolveSelection(index, value);
    setSel(next);
    if (!next) return;
    setTab('detail');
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
    openFunction,
    openFields,
  };

  const nextMatch = (step: 1 | -1) => {
    const m = view?.matches ?? [];
    if (!m.length) return;
    const at = matchAt.current < 0 ? (step > 0 ? 0 : m.length - 1) : (matchAt.current + step + m.length) % m.length;
    matchAt.current = at;
    goNode(m[at]);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    const typing = (t.tagName === 'INPUT' && (t as HTMLInputElement).type === 'text') || t.tagName === 'TEXTAREA' || t.isContentEditable;
    if (e.defaultPrevented || typing || e.ctrlKey || e.metaKey || e.altKey) return;
    // the other pages have their own keys; these act on the map's selection, which is not on screen
    if (pageView !== 'system') return;
    if (e.key === 'Escape' && sel) {
      e.stopPropagation();
      choose(undefined);
    } else if (e.key === 'Escape' && facts && list) {
      e.stopPropagation();
      setList(undefined);
    } else if (e.key === 'Escape' && facts && trail.length > 1) {
      e.stopPropagation();
      step(trail.length - 2);
    } else if (e.key === 'f' || e.key === 'F') {
      e.stopPropagation();
      setFitToken((n) => n + 1);
    } else if (e.key === '/') {
      e.preventDefault();
      e.stopPropagation();
      filterRef.current?.focus();
    }
  };

  /** Clicks in a focus view: a box opens what it stands for. */
  const onSceneSelect = (next: Selection | undefined) => {
    setBackTo(undefined);
    if (next?.type === 'node') {
      const box = scene?.boxes.find((b) => b.id === next.id);
      if (box?.more) {
        const key = box.more;
        setOpen((o) => toggled(o, key));
      } else if (box?.go) go(box.go);
      else if (box?.list) {
        choose(undefined);
        setList({ title: box.title, ids: box.list });
        setTab('detail');
      } else {
        choose(undefined);
        setList(undefined);
        setTab('detail');
      }
      return;
    }
    setList(undefined);
    choose(next);
  };

  // A new subject starts at the top of the side panel.
  const panelKey = [focusMode ? (placeString(place) ?? '') : '', sel ? (sel.type === 'edge' ? sel.key : sel.id) : '', list?.title ?? '', tab].join('\n');
  useLayoutEffect(() => {
    if (sideRef.current) sideRef.current.scrollTop = 0;
  }, [panelKey]);

  // ---------------------------------------------------------------- render
  const reload = () => setReloads((n) => n + 1);
  const drawable = !!model && model.nodes.length > 0;

  let center;
  if (!model) {
    center = load.error ? (
      <div class="sv-state sv-state-error">
        <b>could not load the system model</b>
        <div>{load.error.message}</div>
        {load.error.status === 404 ? <div class="sv-dim">GET /api/system answered 404: this server does not serve the System layer.</div> : null}
        <button class="btn" onClick={reload}>
          retry
        </button>
      </div>
    ) : (
      <div class="sv-state">loading system model…</div>
    );
  } else if (!drawable) {
    center = <EmptyState model={model} />;
  } else if (focusMode && view && columns && scene) {
    center = (
      <Canvas
        key={`focus ${placeString(place) ?? ''}`}
        view={view}
        columns={columns}
        styles={model.styles}
        highlight={highlight}
        textActive={false}
        live={decorations}
        fitToken={fitToken}
        onSelect={onSceneSelect}
        onToggle={() => {}}
        onEdge={(edge) => {
          const line = scene.lines.find((l) => lineKey(l) === edge.key);
          if (!line?.go || samePlace(line.go, place)) return false;
          go(line.go);
          return true;
        }}
      />
    );
  } else if (view) {
    center = (
      <Canvas
        key="map"
        view={view}
        styles={model.styles}
        highlight={highlight}
        textActive={!!filters.text.trim()}
        live={decorations}
        focus={focus}
        fitToken={fitToken}
        onSelect={(next) => {
          setBackTo(undefined);
          choose(next);
        }}
        onToggle={(id) =>
          setCollapsed((c) => {
            const next = new Set(c);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          })
        }
      />
    );
  }

  let detail = null;
  if (model && index) {
    const edge = sel?.type === 'edge' ? view?.edges.find((e) => e.key === sel.key) : undefined;
    const back = backTo ? () => choose(backTo) : focusMode ? () => choose(undefined) : undefined;
    if (sel?.type === 'node') detail = <NodeDetailPanel model={model} index={index} id={sel.id} actions={actions} />;
    else if (sel?.type === 'link') detail = <LinkDetailPanel model={model} index={index} id={sel.id} actions={actions} onBack={back} />;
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
  }

  const applied = model?.packs.filter((p) => p.applied).length ?? 0;
  const packErrors = model?.packs.filter((p) => p.error).length ?? 0;
  const tabButton = (id: Tab, label: string, badge?: ComponentChildren) => (
    <button class={`sv-tab${tab === id ? ' sv-on' : ''}`} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
      {label}
      {badge}
    </button>
  );

  return (
    <div class="system-view" tabIndex={-1} ref={rootRef} onKeyDown={onKeyDown}>
      <LiveToolbar live={live} overlayOn={liveOn} onOverlayOn={setLiveOn} />
      {model ? (
        <ViewSwitch
          view={pageView}
          onChange={(next) => {
            if (next === 'functions') setTableId(undefined);
            setPageView(next);
          }}
        />
      ) : null}
      {model && pageView === 'crons' ? (
        <CronPage model={model} onOpenFunction={openFunction} />
      ) : model && pageView === 'functions' ? (
        tableId ? (
          <ObjectTablePage model={model} objectId={tableId} onBack={() => setTableId(undefined)}
            onOpenFunction={(id) => {
              // keep the way back to the page the table was opened from
              selectFunction(id);
              setTableId(undefined);
            }}
          />
        ) : (
          <FunctionsPage model={model} selected={fnId} onSelect={selectFunction} onBack={fnTrail.length ? backFunction : undefined} onOpenObject={setTableId} />
        )
      ) : (
        <>
          {model && drawable && facts ? (
            <FocusBar
              facts={facts}
              trail={trail}
              onStep={step}
              onOpen={(id) => {
                const [p, picked] = nodePlace(id);
                land(trailFor(facts, p), picked);
                tell(selectionString(picked) ?? placeString(p));
                keepKeys();
              }}
              onFit={() => setFitToken((n) => n + 1)}
              onFullMap={toFullMap}
              onReload={reload}
              loading={load.loading}
              findRef={filterRef}
            />
          ) : model && drawable ? (
            <Toolbar
              onOverview={staticModel && staticModel.nodes.length > 0 ? toOverview : undefined}
              model={model}
              filters={filters}
              setFilters={setFilters}
              matchCount={view?.matches.length ?? 0}
              onNextMatch={nextMatch}
              filterRef={filterRef}
              onCollapseAll={() => index && setCollapsed(new Set([...index.children.keys()]))}
              onExpandAll={() => setCollapsed(new Set())}
              onAutoCollapse={() => index && setCollapsed(defaultCollapsed(index))}
              onFit={() => setFitToken((n) => n + 1)}
              onReload={reload}
              onReset={() => setFilters(emptyFilters())}
              loading={load.loading}
            />
          ) : null}
          <div class="sv-main">
            <div class="sv-center">
              {model && load.error ? <div class="sv-banner">reload failed: {load.error.message} (showing the previous model)</div> : null}
              {center}
              {drawable && !focusMode && view && !view.nodes.length ? (
                <div class="sv-overlay">
                  <span>everything is filtered out</span>
                  <button class="btn" onClick={() => setFilters(emptyFilters())}>
                    reset filters
                  </button>
                </div>
              ) : null}
            </div>
            {model && drawable && index && report ? (
              <aside class="sv-side">
                <div class="sv-tabs" role="tablist">
                  {tabButton('detail', 'detail')}
                  {tabButton('live', 'live')}
                  {tabButton(
                    'checks',
                    'checks',
                    report.counts.fail ? <span class="sv-tab-n sv-sev-error">✗ {report.counts.fail}</span> : report.counts.warn ? <span class="sv-tab-n sv-sev-warn">! {report.counts.warn}</span> : null,
                  )}
                  {tabButton(
                    'packs',
                    'packs',
                    <span class={`sv-tab-n${packErrors ? ' sv-sev-error' : ''}`}>
                      {packErrors ? `✗ ${packErrors}` : `${applied}/${model.packs.length}`}
                    </span>,
                  )}
                </div>
                <div class="sv-side-body" role="tabpanel" ref={sideRef}>
                  {tab === 'detail' ? (
                    detail
                  ) : tab === 'live' ? (
                    <LivePanel
                      live={live}
                      onPickLink={(id) => {
                        setBackTo(undefined);
                        choose({ type: 'link', id });
                        showLink(index, id);
                      }}
                    />
                  ) : tab === 'checks' ? (
                    <ChecksPanel
                      model={model}
                      report={report}
                      onNode={goNode}
                      onLink={(id) => {
                        setBackTo(undefined);
                        choose({ type: 'link', id });
                        showLink(index, id);
                      }}
                    />
                  ) : (
                    <PackList packs={model.packs} root={model.root} />
                  )}
                </div>
              </aside>
            ) : null}
          </div>
          {model && index && (drawable || model.issues.length > 0) ? <IssuesStrip model={model} index={index} onNode={goNode} /> : null}
        </>
      )}
    </div>
  );
}
