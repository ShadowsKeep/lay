/**
 * Global workbench state: one tiny observable store shared by every pane.
 * Selection, tab, Map expansion and Map filters are mirrored into location.hash.
 */
import { useEffect, useReducer, useRef } from 'preact/hooks';
import type { MetaResponse, TableSortKey } from '../../src/model/api';
import type { EntityId, IssueKind, IssueSeverity, RelationKind } from '../../src/model/types';
import { decodeHash, encodeHash, normalizeKinds, selectionEquals, type Selection, type Tab } from './hash';
import { DEFAULT_SEVERITIES, SEVERITIES } from './issues';
import { DEFAULT_FLOW_KINDS, DEFAULT_MAP_KINDS, DEFAULT_MAP_LIMIT } from './util';

export type { Selection, Tab } from './hash';

export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';
export type Theme = 'dark' | 'light';

export interface TableState {
  kind: string; // 'all' | 'symbol' | 'structure' | EntityKind
  sort: TableSortKey;
  dir: 'asc' | 'desc';
  q: string;
  offset: number;
  scoped: boolean;
}

/** Broken tab filters (kept in the store so they survive tab switches). */
export interface BrokenState {
  /** Never empty (an empty server filter would mean "all"). */
  severities: IssueSeverity[];
  /** Empty = every kind. */
  kinds: IssueKind[];
  groupBy: 'kind' | 'file';
  q: string;
  /**
   * "only inside selection": the scope is pinned when switched on (or set explicitly), so
   * clicking a row (which selects that issue's scope entity) does not re-scope the list.
   */
  scopeId: EntityId | null;
  offset: number;
}

export interface AppState {
  meta: MetaResponse | null;
  metaError: string | null;
  /** Bumped on every model update (SSE) or reconnect: every fetch hook depends on it. */
  dataRev: number;
  /** Latest server revision seen (meta.revision or SSE event). */
  serverRevision: number;
  live: LiveStatus;
  flash: { files: string[]; at: number } | null;

  tab: Tab;
  selection: Selection;
  history: Selection[];
  historyIndex: number;
  /** Ancestor ids (nearest first) of the selected entity, once the Inspector has loaded it. */
  selAncestors: { id: EntityId; ancestors: EntityId[] } | null;

  expanded: EntityId[];
  mapKinds: RelationKind[];
  externals: boolean;
  hideTests: boolean;
  /** Map: the most parts drawn at once, to keep a big project quick (0 = all; the Map offers "show more"). */
  mapLimit: number;
  /** Map: dim nodes without error/warn issues. */
  mapIssuesOnly: boolean;
  /** Root of the last aggregate graph the Map drew (sent to /api/edge with the expanded set). */
  mapRoot: EntityId | null;
  diffOverlay: boolean;
  /** Bump to ask the Map to fit-to-view. */
  fitToken: number;

  flowRoot: EntityId | null;
  flowDirection: 'out' | 'in';
  flowKinds: RelationKind[];
  flowDepth: number;

  table: TableState;
  broken: BrokenState;

  /** System tab selection (a System node or link id). */
  systemSelection: string | null;

  searchOpen: boolean;
  theme: Theme;
  leftWidth: number;
  rightWidth: number;
}

type Listener = () => void;

const LS_THEME = 'lay.theme';
const LS_PANES = 'lay.panes';

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: ignore */
  }
}

export const DEFAULT_LEFT = 280;
export const DEFAULT_RIGHT = 400;

function initialState(): AppState {
  const fromHash = typeof location !== 'undefined' ? decodeHash(location.hash) : {};
  const savedTheme = typeof window !== 'undefined' ? readLocal(LS_THEME) : null;
  let leftWidth = DEFAULT_LEFT;
  let rightWidth = DEFAULT_RIGHT;
  const panes = typeof window !== 'undefined' ? readLocal(LS_PANES) : null;
  if (panes) {
    try {
      const p = JSON.parse(panes) as { left?: unknown; right?: unknown };
      if (typeof p.left === 'number' && p.left >= 120) leftWidth = p.left;
      if (typeof p.right === 'number' && p.right >= 160) rightWidth = p.right;
    } catch {
      /* ignore */
    }
  }
  const selection = fromHash.selection ?? null;
  return {
    meta: null,
    metaError: null,
    dataRev: 0,
    serverRevision: 0,
    live: 'connecting',
    flash: null,
    tab: fromHash.tab ?? 'map',
    selection,
    history: selection ? [selection] : [],
    historyIndex: selection ? 0 : -1,
    selAncestors: null,
    expanded: fromHash.expanded ?? [],
    mapKinds: fromHash.kinds ?? [...DEFAULT_MAP_KINDS],
    externals: fromHash.externals ?? false,
    hideTests: fromHash.hideTests ?? false,
    mapLimit: DEFAULT_MAP_LIMIT,
    mapIssuesOnly: fromHash.issuesOnly ?? false,
    mapRoot: null,
    diffOverlay: false,
    fitToken: 0,
    flowRoot: selection?.type === 'entity' ? selection.id : null,
    flowDirection: 'out',
    flowKinds: [...DEFAULT_FLOW_KINDS],
    flowDepth: 3,
    table: { kind: 'symbol', sort: 'fanIn', dir: 'desc', q: '', offset: 0, scoped: false },
    broken: { severities: [...DEFAULT_SEVERITIES], kinds: [], groupBy: 'kind', q: '', scopeId: null, offset: 0 },
    systemSelection: fromHash.system ?? null,
    searchOpen: false,
    theme: savedTheme === 'light' ? 'light' : 'dark',
    leftWidth,
    rightWidth,
  };
}

class Store {
  state: AppState;
  private listeners = new Set<Listener>();
  constructor(s: AppState) {
    this.state = s;
  }
  get(): AppState {
    return this.state;
  }
  set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
    const p = typeof patch === 'function' ? patch(this.state) : patch;
    let changed = false;
    for (const k of Object.keys(p) as Array<keyof AppState>) {
      if (!Object.is(this.state[k], p[k])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.state = { ...this.state, ...p };
    for (const l of [...this.listeners]) l();
  }
  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

export const store = new Store(initialState());

/** Subscribe a component to a slice of the store. Selectors must return stable references. */
export function useStore<T>(selector: (s: AppState) => T): T {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const selRef = useRef(selector);
  selRef.current = selector;
  const value = selector(store.state);
  const valRef = useRef(value);
  valRef.current = value;
  useEffect(() => {
    const check = () => {
      const v = selRef.current(store.state);
      if (!Object.is(v, valRef.current)) {
        valRef.current = v;
        force(0);
      }
    };
    const unsub = store.subscribe(check);
    check();
    return unsub;
  }, []);
  return value;
}

// ---------------------------------------------------------------- actions

const HISTORY_MAX = 200;

export function select(sel: Selection, opts?: { keepFlowRoot?: boolean }): void {
  const s = store.state;
  if (selectionEquals(s.selection, sel)) return;
  let history = s.history;
  let historyIndex = s.historyIndex;
  if (sel) {
    history = history.slice(0, historyIndex + 1);
    history.push(sel);
    if (history.length > HISTORY_MAX) history = history.slice(history.length - HISTORY_MAX);
    historyIndex = history.length - 1;
  }
  const patch: Partial<AppState> = { selection: sel, history, historyIndex };
  if (!opts?.keepFlowRoot && sel?.type === 'entity') patch.flowRoot = sel.id;
  store.set(patch);
}

export function selectEntity(id: EntityId, opts?: { keepFlowRoot?: boolean }): void {
  select({ type: 'entity', id }, opts);
}

export function clearSelection(): void {
  select(null);
}

function goHistory(delta: number): void {
  const s = store.state;
  const i = s.historyIndex + delta;
  if (i < 0 || i >= s.history.length) return;
  const sel = s.history[i];
  const patch: Partial<AppState> = { historyIndex: i, selection: sel };
  if (sel?.type === 'entity') patch.flowRoot = sel.id;
  store.set(patch);
}

export function back(): void {
  goHistory(-1);
}

export function forward(): void {
  goHistory(1);
}

export function setTab(tab: Tab): void {
  store.set({ tab });
}

export function setSystemSelection(id: string | undefined): void {
  store.set({ systemSelection: id ?? null });
}

export function setSelAncestors(id: EntityId, ancestors: EntityId[]): void {
  const cur = store.state.selAncestors;
  if (cur && cur.id === id && cur.ancestors.length === ancestors.length && cur.ancestors.every((a, i) => a === ancestors[i]))
    return;
  store.set({ selAncestors: { id, ancestors } });
}

export function setExpanded(expanded: EntityId[]): void {
  store.set({ expanded: [...new Set(expanded)].sort() });
}

/**
 * Expand or collapse one Map node. Collapsing also drops expanded descendants
 * (`descendants`: ids known to live under it), so hidden expansions never linger.
 */
export function toggleExpanded(id: EntityId, descendants: readonly EntityId[] = []): void {
  const cur = store.state.expanded;
  if (cur.includes(id)) {
    const drop = new Set([id, ...descendants]);
    setExpanded(cur.filter((x) => !drop.has(x)));
  } else {
    setExpanded([...cur, id]);
  }
}

export function setMapKinds(kinds: RelationKind[]): void {
  store.set({ mapKinds: normalizeKinds(kinds) });
}

export function requestFit(): void {
  store.set((s) => ({ fitToken: s.fitToken + 1 }));
}

export function openSearch(): void {
  store.set({ searchOpen: true });
}

export function closeSearch(): void {
  store.set({ searchOpen: false });
}

export function setTheme(theme: Theme): void {
  store.set({ theme });
  writeLocal(LS_THEME, theme);
  applyTheme(theme);
}

export function applyTheme(theme: Theme): void {
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = theme;
}

export function setPaneWidths(left: number, right: number, persist: boolean): void {
  store.set({ leftWidth: Math.round(left), rightWidth: Math.round(right) });
  if (persist) writeLocal(LS_PANES, JSON.stringify({ left: Math.round(left), right: Math.round(right) }));
}

export function setTable(patch: Partial<TableState>): void {
  store.set((s) => ({ table: { ...s.table, ...patch } }));
}

export function setBroken(patch: Partial<BrokenState>): void {
  store.set((s) => {
    const next = { ...s.broken, ...patch };
    if (!next.severities.length) next.severities = [...DEFAULT_SEVERITIES];
    return { broken: next };
  });
}

/**
 * Open the Broken tab. `scope`: pin the list to that subtree (null clears it, undefined keeps it).
 * Makes sure errors and warnings are visible, since this is reached from error / warn badges.
 */
export function openBroken(opts?: { scope?: EntityId | null }): void {
  const cur = store.state.broken;
  const sev = new Set<IssueSeverity>([...cur.severities, 'error', 'warn']);
  const patch: Partial<BrokenState> = { severities: SEVERITIES.filter((x) => sev.has(x)), offset: 0 };
  if (opts && opts.scope !== undefined) patch.scopeId = opts.scope;
  setBroken(patch);
  setTab('broken');
}

export function bumpData(): void {
  store.set((s) => ({ dataRev: s.dataRev + 1 }));
}

let flashTimer: ReturnType<typeof setTimeout> | undefined;
export const FLASH_MS = 2600;

export function flashFiles(files: string[]): void {
  if (!files.length) return;
  store.set({ flash: { files: [...files], at: Date.now() } });
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => store.set({ flash: null }), FLASH_MS);
}

// ---------------------------------------------------------------- hash sync

function sameArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function currentHash(s: AppState): string {
  return encodeHash({
    tab: s.tab,
    selection: s.selection,
    expanded: s.expanded,
    kinds: s.mapKinds,
    externals: s.externals,
    hideTests: s.hideTests,
    issuesOnly: s.mapIssuesOnly,
    system: s.systemSelection ?? undefined,
  });
}

/** Mirror state into location.hash (replaceState: no history spam, no hashchange loop). */
export function startHashSync(): () => void {
  let last = '';
  const write = () => {
    const h = currentHash(store.state);
    if (h === last) return;
    last = h;
    const want = `#${h}`;
    if (location.hash !== want) {
      try {
        history.replaceState(history.state, '', want);
      } catch {
        location.hash = h;
      }
    }
  };
  const onHashChange = () => {
    const d = decodeHash(location.hash);
    const s = store.state;
    const patch: Partial<AppState> = {};
    if (d.tab && d.tab !== s.tab) patch.tab = d.tab;
    const expanded = [...new Set(d.expanded ?? [])].sort();
    if (!sameArray(expanded, s.expanded)) patch.expanded = expanded;
    const kinds = d.kinds ?? [...DEFAULT_MAP_KINDS];
    if (!sameArray(kinds, s.mapKinds)) patch.mapKinds = kinds;
    patch.externals = d.externals ?? false;
    patch.hideTests = d.hideTests ?? false;
    patch.mapIssuesOnly = d.issuesOnly ?? false;
    patch.systemSelection = d.system ?? null;
    last = location.hash.replace(/^#/, '');
    store.set(patch);
    const sel = d.selection ?? null;
    if (!selectionEquals(sel, store.state.selection)) select(sel);
  };
  const unsub = store.subscribe(write);
  window.addEventListener('hashchange', onHashChange);
  write();
  return () => {
    unsub();
    window.removeEventListener('hashchange', onHashChange);
  };
}
