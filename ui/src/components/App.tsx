import { useEffect, useRef, useState } from 'preact/hooks';
import { TABS, TAB_LABEL, type Tab } from '../hash';
import { MapView } from '../map/MapView';
import {
  DEFAULT_LEFT,
  DEFAULT_RIGHT,
  back,
  clearSelection,
  closeSearch,
  forward,
  openBroken,
  openSearch,
  requestFit,
  selectEntity,
  setPaneWidths,
  setSystemSelection,
  setTab,
  setTheme,
  store,
  useStore,
} from '../state';
import { countsLabel, normCounts, typecheckOffNote } from '../issues';
import { SystemView } from '../system/SystemView';
import { countSymbols, fmtNum } from '../util';
import { BrokenView } from './BrokenView';
import { CyclesView } from './CyclesView';
import { DiffView } from './DiffView';
import { FlowView } from './FlowView';
import { Inspector } from './Inspector';
import { SearchPalette } from './SearchPalette';
import { SummaryView } from './SummaryView';
import { TableView } from './TableView';
import { Tree } from './Tree';
import { ErrorBox } from './common';

/** Pane width caps as a share of the window, shared by the grid template and the resizer. */
const LEFT_VW = 0.3;
const RIGHT_VW = 0.36;
const MIN_LEFT = 160;
const MIN_RIGHT = 220;

function isTypingTarget(t: EventTarget | null): boolean {
  if (!t || !(t instanceof HTMLElement)) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
}

function useGlobalKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = store.state;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (s.searchOpen) closeSearch();
        else openSearch();
        return;
      }
      if (e.key === 'Escape') {
        if (s.searchOpen) {
          closeSearch();
          return;
        }
        if (isTypingTarget(e.target)) {
          (e.target as HTMLElement).blur();
          return;
        }
        clearSelection();
        return;
      }
      if (s.searchOpen || isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        openSearch();
      } else if (e.key.length === 1 && e.key >= '1' && e.key <= String(TABS.length)) {
        setTab(TABS[Number(e.key) - 1]);
      } else if (e.key === '[') {
        back();
      } else if (e.key === ']') {
        forward();
      } else if ((e.key === 'f' || e.key === 'F') && s.tab === 'map') {
        requestFit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export function App() {
  useGlobalKeys();
  const tab = useStore((s) => s.tab);
  const left = useStore((s) => s.leftWidth);
  const right = useStore((s) => s.rightWidth);
  // The System view has its own filters and detail panel: the tree and inspector make way for it.
  const wide = tab === 'system';
  return (
    <div class="app">
      <Header />
      <div
        class={`panes${wide ? ' panes-wide' : ''}`}
        style={{
          gridTemplateColumns: wide
            ? 'minmax(0, 1fr)'
            : `min(${left}px, ${LEFT_VW * 100}vw) 5px minmax(180px, 1fr) 5px min(${right}px, ${RIGHT_VW * 100}vw)`,
        }}
      >
        <aside class="pane pane-tree">
          <div class="pane-h">
            <span class="pane-t">tree</span>
          </div>
          <Tree />
        </aside>
        <Resizer side="left" />
        <main class="pane pane-proj">
          <Tabs />
          <div class="proj-body">
            <div class={`proj-view${tab === 'map' ? '' : ' hidden'}`}>
              <MapView active={tab === 'map'} />
            </div>
            {tab === 'broken' ? (
              <div class="proj-view">
                <BrokenView />
              </div>
            ) : null}
            {tab === 'table' ? (
              <div class="proj-view">
                <TableView />
              </div>
            ) : null}
            {tab === 'flow' ? (
              <div class="proj-view">
                <FlowView />
              </div>
            ) : null}
            {tab === 'summary' ? (
              <div class="proj-view scroll">
                <SummaryView />
              </div>
            ) : null}
            {tab === 'diff' ? (
              <div class="proj-view scroll">
                <DiffView />
              </div>
            ) : null}
            {tab === 'cycles' ? (
              <div class="proj-view">
                <CyclesView />
              </div>
            ) : null}
            <SystemPane active={tab === 'system'} />
          </div>
        </main>
        <Resizer side="right" />
        <aside class="pane pane-ins">
          <div class="pane-h">
            <span class="pane-t">inspector</span>
            <HistoryNav />
          </div>
          <Inspector />
        </aside>
      </div>
      <SearchPalette />
    </div>
  );
}

/** Mounted on first visit and then kept, so filters, collapsed groups and zoom survive tab switches. */
function SystemPane({ active }: { active: boolean }) {
  const revision = useStore((s) => s.dataRev);
  const selection = useStore((s) => s.systemSelection);
  const visited = useRef(false);
  const ref = useRef<HTMLDivElement>(null);
  if (active) visited.current = true;
  useEffect(() => {
    // its shortcuts ('/', 'f', Escape) work while the focus is inside the view
    if (active) ref.current?.querySelector<HTMLElement>('.system-view')?.focus({ preventScroll: true });
  }, [active]);
  if (!visited.current) return null;
  return (
    <div class={`proj-view${active ? '' : ' hidden'}`} ref={ref}>
      <SystemView
        revision={revision}
        initialSelection={selection ?? undefined}
        onSelectionChange={setSystemSelection}
        onOpenCodeEntity={openCodeEntity}
      />
    </div>
  );
}

function openCodeEntity(id: string): void {
  selectEntity(id);
  setTab('map');
}

function HistoryNav() {
  const idx = useStore((s) => s.historyIndex);
  const len = useStore((s) => s.history.length);
  return (
    <span class="hist">
      <button class="btn btn-xs" disabled={idx <= 0} onClick={back} title="back ([)">
        [
      </button>
      <button class="btn btn-xs" disabled={idx >= len - 1} onClick={forward} title="forward (])">
        ]
      </button>
    </span>
  );
}

function Tabs() {
  const tab = useStore((s) => s.tab);
  const hasDiff = useStore((s) => !!s.meta?.hasDiff);
  const errors = useStore((s) => normCounts(s.meta?.issueCounts).error);
  const warns = useStore((s) => normCounts(s.meta?.issueCounts).warn);
  return (
    <div class="tabs" role="tablist">
      {TABS.map((t: Tab, i) => (
        <button
          key={t}
          role="tab"
          aria-selected={tab === t}
          class={`tab${tab === t ? ' on' : ''}${t === 'diff' && !hasDiff ? ' muted' : ''}`}
          onClick={() => setTab(t)}
          title={`${TAB_LABEL[t]} (${i + 1})${t === 'broken' ? ': broken links (issues)' : ''}`}
        >
          <span class="tab-k">{i + 1}</span>
          {TAB_LABEL[t]}
          {t === 'broken' && (errors || warns) ? (
            <span class={`tab-n sev-${errors ? 'error' : 'warn'}`}>{fmtNum(errors || warns)}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/** Header: error (red) / warn (amber) counts, click opens Broken; typecheck / deps notes. */
function IssueSummary() {
  const meta = useStore((s) => s.meta);
  if (!meta) return null;
  const c = normCounts(meta.issueCounts);
  const tc = typecheckOffNote(meta.typecheck);
  const depsMissing = meta.dependenciesInstalled === false;
  const label = countsLabel(c, true);
  return (
    <>
      <button
        class={`hdr-iss${c.error ? ' has-err' : c.warn ? ' has-warn' : ''}`}
        onClick={() => openBroken()}
        title={`${label || 'no issues'}\nclick: open the Broken tab (2)`}
      >
        {c.error || c.warn ? (
          <>
            {c.error ? (
              <span class="sev-error">
                <span class="sev-g">●</span> {fmtNum(c.error)} error{c.error === 1 ? '' : 's'}
              </span>
            ) : null}
            {c.warn ? (
              <span class="sev-warn">
                <span class="sev-g">▲</span> {fmtNum(c.warn)} warn
              </span>
            ) : null}
          </>
        ) : (
          <span class="dim">no broken links</span>
        )}
      </button>
      {tc ? (
        <span class="hdr-note" title={`${tc}\nunresolved-name, missing-member and call-mismatch are not checked`}>
          {tc}
        </span>
      ) : null}
      {depsMissing ? (
        <span class="hdr-note" title="a package.json declares dependencies but node_modules is missing: external types are unknown">
          deps not installed
        </span>
      ) : null}
    </>
  );
}

function LiveBadge() {
  const live = useStore((s) => s.live);
  const hasMeta = useStore((s) => !!s.meta);
  const watching = useStore((s) => !!s.meta?.watching);
  const refreshing = useStore((s) => !!s.meta?.refreshing);
  const refreshFailed = useStore((s) => s.meta?.refreshFailed);
  const rev = useStore((s) => Math.max(s.serverRevision, s.meta?.revision ?? 0));
  if (!hasMeta) {
    return <span class="live live-static">◌ {live === 'offline' ? 'offline' : 'connecting'}</span>;
  }
  if (refreshing) {
    return (
      <span class="live live-off" title="This is the scan saved last time. The files are being read again, and this page updates when that is done.">
        ◌ updating
      </span>
    );
  }
  if (refreshFailed) {
    return (
      <span class="live live-off" title={`This is the scan saved last time: the files could not be read again. ${refreshFailed}`}>
        ◌ not updated
      </span>
    );
  }
  if (!watching) {
    return (
      <span class="live live-static" title={`static model (not watching) · revision ${rev}`}>
        ○ static
      </span>
    );
  }
  if (live === 'live') {
    return (
      <span class="live live-on" title="watching: model updates are pushed live">
        ● live r{rev}
      </span>
    );
  }
  return (
    <span class="live live-off" title={`watching, but the event stream is ${live}`}>
      ◌ {live} r{rev}
    </span>
  );
}

function Diagnostics() {
  const diags = useStore((s) => s.meta?.diagnostics);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);
  const list = Array.isArray(diags) ? diags : [];
  const warns = list.filter((d) => d.level !== 'info').length;
  if (!list.length) return null;
  return (
    <span class="diag" ref={ref}>
      <button class={`btn btn-xs${warns ? ' warn' : ''}`} onClick={() => setOpen(!open)} title="analyzer diagnostics">
        {warns ? `${warns} warn` : `${list.length} info`}
      </button>
      {open ? (
        <div class="diag-pop">
          {list.slice(0, 300).map((d, i) => (
            <div key={i} class={`diag-row lv-${d.level}`}>
              <span class="diag-lv">{d.level}</span>
              {d.file ? (
                <span class="diag-loc">
                  {d.file}
                  {d.line ? `:${d.line}` : ''}
                </span>
              ) : null}
              <span class="diag-msg">{d.message}</span>
            </div>
          ))}
          {list.length > 300 ? <div class="dim">… {list.length - 300} more</div> : null}
        </div>
      ) : null}
    </span>
  );
}

function Header() {
  const meta = useStore((s) => s.meta);
  const metaError = useStore((s) => s.metaError);
  const theme = useStore((s) => s.theme);
  const counts = meta?.counts;
  return (
    <header class="hdr">
      <span class="brand">lay</span>
      <span class="hdr-sep">·</span>
      <span class="root" title={meta?.root}>
        {meta?.rootName ?? '…'}
      </span>
      {meta?.source ? <span class="dim src-label">{meta.source}</span> : null}
      {counts ? (
        <span class="counts">
          <span>
            <b>{fmtNum(counts.file ?? 0)}</b> files
          </span>
          <span>
            <b>{fmtNum(countSymbols(counts))}</b> symbols
          </span>
          <span>
            <b>{fmtNum(counts.relations ?? 0)}</b> relations
          </span>
          {counts.external ? (
            <span>
              <b>{fmtNum(counts.external)}</b> ext
            </span>
          ) : null}
        </span>
      ) : null}
      <IssueSummary />
      <LiveBadge />
      <Diagnostics />
      {metaError ? (
        <span class="hdr-err">
          <ErrorBox error={metaError} what="meta" />
        </span>
      ) : null}
      <span class="grow" />
      <button class="search-trigger" onClick={openSearch} title="search (/ or Ctrl+K)">
        <span class="dim">search</span>
        <kbd>/</kbd>
      </button>
      <button
        class="btn btn-xs"
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        title="toggle light/dark theme"
      >
        {theme === 'dark' ? 'light' : 'dark'}
      </button>
      {meta ? <span class="dim ver">v{meta.toolVersion}</span> : null}
    </header>
  );
}

function Resizer({ side }: { side: 'left' | 'right' }) {
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const s0 = store.state;
    // Same caps as the grid template (min(Npx, 30vw) / min(Npx, 36vw)): one source of truth,
    // so a drag never grows a hidden excess that has to be dragged back first.
    const capL = () => Math.max(MIN_LEFT, window.innerWidth * LEFT_VW);
    const capR = () => Math.max(MIN_RIGHT, window.innerWidth * RIGHT_VW);
    const startL = Math.min(s0.leftWidth, capL());
    const startR = Math.min(s0.rightWidth, capR());
    document.body.classList.add('resizing');
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (side === 'left') setPaneWidths(Math.min(capL(), Math.max(MIN_LEFT, startL + dx)), startR, false);
      else setPaneWidths(startL, Math.min(capR(), Math.max(MIN_RIGHT, startR - dx)), false);
    };
    const up = (ev: PointerEvent) => {
      el.releasePointerCapture(ev.pointerId);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing');
      const s = store.state;
      setPaneWidths(s.leftWidth, s.rightWidth, true);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const reset = () => {
    const s = store.state;
    if (side === 'left') setPaneWidths(DEFAULT_LEFT, s.rightWidth, true);
    else setPaneWidths(s.leftWidth, DEFAULT_RIGHT, true);
  };
  return (
    <div
      class={`resizer resizer-${side}`}
      onPointerDown={onPointerDown}
      onDblClick={reset}
      title="drag to resize · double-click to reset"
      role="separator"
      aria-orientation="vertical"
    />
  );
}
