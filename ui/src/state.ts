/**
 * Global workbench state: one tiny observable store shared by every pane.
 * The open page, what is picked, Map expansion and Map filters are mirrored into location.hash; the open tabs
 * are kept for this browser window only.
 */
import { useEffect, useReducer, useRef } from 'preact/hooks';
import type { MetaResponse, TableSortKey } from '../../src/model/api';
import type { EntityId, IssueSeverity, RelationKind } from '../../src/model/types';
import { decodeHash, encodeHash, normalizeKinds, pageIn, selectionEquals, type Selection } from './hash';
import { keepInApp } from './desktop';
import { DEFAULT_SIZES, readSizes, widthOf, type Sizes } from './frame/sizes';
import type { MenuItem } from './frame/Menu';
import { pickTheme, readHost, type Theme } from './host';
import { readSettings, valueOf, withSetting, type Saved, type SettingId, type Values } from './settings';
import { DEFAULT_SEVERITIES, SEVERITIES } from './issues';
import { LATER, PAGES, homeFor, homeOf, isPageKind, type PageKind, type PageRef, type PlaceId } from './pages';
import { NO_TABS, closeIn, keepIn, lastIn, moveIn, onlyIn, openIn, pageKey, placeOf, type OpenTab, type TabGroup } from './tabs';
import { DEFAULT_FLOW_KINDS, DEFAULT_MAP_KINDS } from './util';

export type { Selection } from './hash';
export type { Theme } from './host';

export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';
export type ThemeChoice = Theme | 'system';
export type PanelTab = 'details' | 'problems' | 'live' | 'output';
const PANEL_TABS: readonly PanelTab[] = ['details', 'problems', 'live'];

/** A short list in the search box: themes, folders. */
export interface QuickPick {
  /** In the empty field. */
  hint: string;
  items: ReadonlyArray<{ text: string; about?: string; now?: boolean; on: () => void; /** While it is the one that Enter would take. */ look?: () => void }>;
  /** It was closed without a choice. */
  left?: () => void;
}

/** The folder that lay's own window is opening, or could not open. */
export interface Opening {
  /** Empty when it failed before it was known which. */
  folder: string;
  /** `opening`: lay is ready, and its page is waited for. */
  phase: 'scanning' | 'opening' | 'failed';
  seconds: number;
  log: readonly string[];
  error?: string;
}

/** One step of back and forward: a page, and what was picked on it. */
export interface Step {
  page: PageRef;
  selection: Selection;
  system: string | null;
  /** Where the calls started: another one may be picked than that. */
  flow?: string | null;
}

export interface TableState {
  kind: string; // 'all' | 'symbol' | 'structure' | EntityKind
  sort: TableSortKey;
  dir: 'asc' | 'desc';
  q: string;
  /** Only what is inside this. */
  scopeId: EntityId | null;
}

/** What the Problems page shows (kept in the store so that it survives a change of page). */
export interface BrokenState {
  severities: IssueSeverity[];
  /** The kinds that are not shown. */
  kindsOff: string[];
  groupBy: 'kind' | 'file';
  q: string;
  /**
   * "only inside selection": the scope is pinned when switched on (or set explicitly), so
   * clicking a row (which selects that issue's scope entity) does not re-scope the list.
   */
  scopeId: EntityId | null;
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

  /** The open pages. Empty until it is known what to open first. */
  main: TabGroup;
  selection: Selection;
  history: Step[];
  historyIndex: number;
  /** Ancestor ids (nearest first) of the selected entity, once Details has read it. */
  selAncestors: { id: EntityId; ancestors: EntityId[]; /** It is not in the scan now. */ gone?: true } | null;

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
  zoomToken: { n: number; by: number };
  /** Counts up when the Code map is asked to bring what is picked into sight. */
  showToken: number;

  flowRoot: EntityId | null;
  flowDirection: 'out' | 'in';
  flowKinds: RelationKind[];
  flowDepth: number;

  table: TableState;
  broken: BrokenState;

  /** What is picked on the System map (a System node or link id). */
  systemSelection: string | null;

  /** What the search starts with, while it is open: ">" for the commands. */
  search: string | null;
  pick: QuickPick | null;
  /** How often the file of a kit was asked for. */
  kitAsked: number;
  /** The menu of a right click, and where. */
  menuAt: { x: number; y: number; items: readonly MenuItem[] } | null;
  /** The box over the page. */
  box: 'settings' | 'keys' | null;
  /** The settings that differ from the default. */
  settings: Saved;
  themeChoice: ThemeChoice;
  theme: Theme;
  sizes: Sizes;
  panelTab: PanelTab;
  /** The panel has the whole height. Never saved. */
  panelFull: boolean;
  /** Said in the status bar about a key: the second one is waited for, or the two are no command. */
  keyNote: string | null;
  /** In a narrow window: the side bar lies over the page. Never saved. */
  sideOver: boolean;
  /** Without room for a second column: the details are under the page. Never saved. */
  detailsOpen: boolean;
  /** The scan's own messages are shown. */
  messagesOpen: boolean;
  /** Live traffic is shown on the pages about the parts. */
  liveOn: boolean;

  /** lay's own window without a folder: src/start/. Nothing can be asked of a server then. */
  noFolder: boolean;
  /** The place of the side bar when no open page has one: without a folder, or when every tab was closed. */
  sidePlace: PlaceId;
  opening: Opening | null;
}

type Listener = () => void;

const LS_SETTINGS = 'lay.settings';
/** Also read by public/theme.js, before the first paint. */
const LS_THEME = 'lay.theme';
const LS_LIVE_WINDOW = 'lay.live.window';
const LS_SIZES = 'lay.sizes';
const LS_PANEL = 'lay.panel';
/** What 0.5.1 saved. */
const LS_PANES = 'lay.panes';
const SS_TABS = 'lay.tabs';

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: ignore */
  }
  keepInApp();
}

export const host = readHost(typeof location !== 'undefined' ? (location.search ?? '') : '');

const computer = (): MediaQueryList | undefined =>
  typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : undefined;

const themeOf = (choice: ThemeChoice): Theme => pickTheme(choice, host, computer()?.matches ?? true);

function initialState(): AppState {
  const fromHash = typeof location !== 'undefined' ? decodeHash(location.hash) : {};
  const page = pageIn(fromHash);
  const system = fromHash.system ?? null;
  const saved = (key: string) => (typeof window !== 'undefined' ? readLocal(key) : null);
  const settings = readSettings(saved(LS_SETTINGS), { theme: saved(LS_THEME), liveWindow: saved(LS_LIVE_WINDOW) });
  const themeChoice = valueOf(settings, 'workbench.colorTheme');
  const selection = fromHash.selection ?? null;
  return {
    meta: null,
    metaError: null,
    dataRev: 0,
    serverRevision: 0,
    live: 'connecting',
    flash: null,
    main: page ? openIn(NO_TABS, page, true) : NO_TABS,
    selection,
    history: page ? [{ page, selection, system, flow: selection?.type === 'entity' ? selection.id : null }] : [],
    historyIndex: page ? 0 : -1,
    selAncestors: null,
    expanded: fromHash.expanded ?? [],
    mapKinds: fromHash.kinds ?? [...DEFAULT_MAP_KINDS],
    externals: fromHash.externals ?? valueOf(settings, 'codeMap.showOutsidePackages'),
    hideTests: fromHash.hideTests ?? valueOf(settings, 'codeMap.hideTests'),
    mapLimit: valueOf(settings, 'codeMap.mostParts'),
    mapIssuesOnly: fromHash.issuesOnly ?? false,
    mapRoot: null,
    diffOverlay: false,
    fitToken: 0,
    zoomToken: { n: 0, by: 1 },
    showToken: 0,
    flowRoot: selection?.type === 'entity' ? selection.id : null,
    flowDirection: 'out',
    flowKinds: [...DEFAULT_FLOW_KINDS],
    flowDepth: 3,
    table: { kind: 'symbol', sort: 'fanIn', dir: 'desc', q: '', scopeId: null },
    broken: { severities: [...DEFAULT_SEVERITIES], kindsOff: [], groupBy: 'file', q: '', scopeId: null },
    systemSelection: system,
    search: null,
    pick: null,
    kitAsked: 0,
    menuAt: null,
    box: null,
    settings,
    themeChoice,
    theme: themeOf(themeChoice),
    sizes: readSizes(saved(LS_SIZES), saved(LS_PANES)),
    panelTab: PANEL_TABS.find((tab) => tab === readLocal(LS_PANEL)) ?? 'details',
    panelFull: false,
    keyNote: null,
    sideOver: false,
    detailsOpen: false,
    messagesOpen: false,
    liveOn: valueOf(settings, 'live.enabled'),
    noFolder: false,
    sidePlace: 'system',
    opening: null,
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

/** Whether the panel was open with a project: what is done to it without one is not saved. */
let panelWithFolder = false;

/** The page of lay's own window without a folder. Before anything is drawn. */
export function withoutFolder(): void {
  const { sizes } = store.state;
  panelWithFolder = sizes.panelOpen;
  store.set({ noFolder: true, sizes: { ...sizes, panelOpen: false }, panelTab: 'problems' });
}

/** The place whose side bar is shown. */
export function placeShown(s: AppState): PlaceId {
  return s.noFolder ? s.sidePlace : placeOf(s.main, s.sidePlace);
}

/** Nothing is open, and not because the first page is not known yet: see metaArrived. */
export function everyTabClosed(s: AppState): boolean {
  return !s.main.tabs.length && s.history.length > 0;
}

/** The page that is shown. Undefined until the first one is known: see metaArrived. */
export function activePage(s: AppState): PageRef | undefined {
  return s.main.tabs[s.main.active]?.page;
}

/** The pages about code have the details of what is picked in a column of their own. */
export function hasDetailsColumn(s: AppState): boolean {
  const kind = activePage(s)?.kind;
  const place = kind && PAGES[kind].place;
  return !!place && place !== 'system' && place !== 'packs' && place !== 'security';
}

const sameStep = (a: Step | undefined, b: Step): boolean =>
  !!a && pageKey(a.page) === pageKey(b.page) && a.system === b.system && (a.flow ?? null) === (b.flow ?? null) && selectionEquals(a.selection, b.selection);

/** What the store holds after `where`, with it as the newest step of the history (`instead` of the one before it). Calls start at what is picked, unless it says where. */
function stepTo(s: AppState, where: Step, instead = false): Partial<AppState> {
  const picked = where.selection?.type === 'entity' && !selectionEquals(where.selection, s.selection) ? where.selection.id : s.flowRoot;
  const to: Step = { ...where, flow: where.flow === undefined ? picked : where.flow };
  const patch: Partial<AppState> = { selection: to.selection, systemSelection: to.system, flowRoot: to.flow };
  if (sameStep(s.history[s.historyIndex], to)) return patch;
  const history = [...s.history.slice(0, s.historyIndex + (instead ? 0 : 1)), to].slice(-HISTORY_MAX);
  return { ...patch, history, historyIndex: history.length - 1 };
}

/** The last tab was closed: back to the Welcome page, with the project still open. When that was the last one, the window is empty. */
function closedAll(): void {
  const s = store.state;
  const onlyWelcome = s.main.tabs.every((t) => t.page.kind === 'welcome');
  store.set({ main: NO_TABS, sidePlace: placeShown(s) });
  if (!onlyWelcome) show(openIn(NO_TABS, { kind: 'welcome' }, false));
}

/** Shows the active page of `main`; a page about a part picks that part. */
function show(main: TabGroup, pick: { selection?: Selection; system?: string | null; flow?: string } = {}): void {
  const s = store.state;
  const page = main.tabs[main.active].page;
  const system = (PAGES[page.kind].subject === 'part' && page.id) || (pick.system === undefined ? s.systemSelection : pick.system);
  const selection = pick.selection === undefined ? s.selection : pick.selection;
  store.set({ main, sideOver: false, panelFull: false, ...stepTo(s, { page, selection, system, flow: pick.flow }) });
}

interface Pick {
  selection?: Selection;
  system?: string;
  /** Where the calls start. */
  flow?: string;
}

/** Opens a page, or shows its tab when it is open. Without `keep` it goes into the preview tab. `pick`: what to pick on it. */
export function openPage(page: PageRef, keep = false, pick?: Pick): void {
  const s = store.state;
  const main = openIn(s.main, page, keep || !valueOf(s.settings, 'workbench.editor.enablePreview'));
  const active = activePage(s);
  // the page that is shown already: only its tab or line changes, and nothing is picked again
  if (!pick && active && pageKey(active) === pageKey(page)) store.set({ main, panelFull: false });
  else show(main, pick);
}

/** The page of the calls, from here. */
export function startCalls(id: EntityId): void {
  openPage({ kind: 'flow' }, false, { selection: { type: 'entity', id }, flow: id });
}

export function keepPage(key: string): void {
  store.set((s) => ({ main: keepIn(s.main, key) }));
}

export function movePage(key: string, to: number): void {
  store.set((s) => ({ main: moveIn(s.main, key, to) }));
}

export function closePage(key: string): void {
  const s = store.state;
  const main = closeIn(s.main, key);
  if (main === s.main) return;
  if (!main.tabs.length) closedAll();
  else if (main.active < 0 || pageKey(main.tabs[main.active].page) === pageKey(activePage(s)!)) store.set({ main });
  else show(main);
}

/** Back to the folder that is on its way, or to why it did not open. The tabs stay. */
export function showOpening(): void {
  store.set((s) => ({ main: { ...s.main, active: -1 }, sideOver: false, panelFull: false }));
}

/** Closes all tabs but the one, all to the right of it, or all of them. */
export function closePages(which: 'all' | 'others' | 'right', key?: string): void {
  const s = store.state;
  const at = s.main.tabs.findIndex((t) => pageKey(t.page) === key);
  if (which === 'all') {
    if (s.main.tabs.length) closedAll();
  } else if (at >= 0) show(onlyIn(s.main, (i) => (which === 'others' ? i === at : i <= at), key!));
}

/** To the next tab, or the one before. */
export function stepTab(by: 1 | -1): void {
  const { tabs, active } = store.state.main;
  if (tabs.length > 1) openPage(tabs[(active + by + tabs.length) % tabs.length].page);
}

/** The tab of a place that was used last, else its home page; its home page too when the place is shown already. */
export function goPlace(place: PlaceId): void {
  const s = store.state;
  if (s.noFolder) {
    store.set({ sidePlace: place, sideOver: widthOf(window.innerWidth) === 'narrow' });
    if (!s.sizes.sideOpen) setSizes({ sideOpen: true });
    return;
  }
  const active = activePage(s);
  const here = !!active && PAGES[active.kind].place === place;
  openPage((!here && lastIn(s.main, place)) || { kind: homeOf(place) });
}

/** The icon bar: a place with its side bar, and a second click hides the side bar. */
export function clickPlace(place: PlaceId): void {
  const s = store.state;
  // with no page of the place open, a click opens it: hiding the side bar is not what is looked for then
  if (placeShown(s) === place && (s.noFolder || lastIn(s.main, place))) return toggleSide();
  goPlace(place);
  if (!s.sizes.sideOpen) setSizes({ sideOpen: true });
}

export function setTab(kind: PageKind): void {
  openPage({ kind }, true);
}

export function select(selection: Selection, opts?: { keepFlowRoot?: boolean }): void {
  const s = store.state;
  if (selectionEquals(s.selection, selection)) return;
  const page = activePage(s);
  store.set(selection && page ? stepTo(s, { page, selection, system: s.systemSelection, flow: opts?.keepFlowRoot ? s.flowRoot : undefined }) : { selection });
}

export function selectEntity(id: EntityId, opts?: { keepFlowRoot?: boolean }): void {
  select({ type: 'entity', id }, opts);
}

export function clearSelection(): void {
  select(null);
}

/** `instead`: the step before it was only the first click of a double click. */
export function setSystemSelection(id: string | undefined, instead = false): void {
  const s = store.state;
  const page = activePage(s);
  if ((id ?? null) === s.systemSelection) return;
  store.set(id && page ? stepTo(s, { page, selection: s.selection, system: id }, instead) : { systemSelection: id ?? null });
}

/** What was picked has been cleared since the newest step, or its page was closed as the last one: going back brings it back first. */
function cleared(s: AppState): boolean {
  const page = activePage(s);
  if (!page) return everyTabClosed(s);
  return !sameStep(s.history[s.historyIndex], { page, selection: s.selection, system: s.systemSelection, flow: s.flowRoot });
}

export function canGoBack(s: AppState): boolean {
  return s.historyIndex > 0 || cleared(s);
}

export function canGoForward(s: AppState): boolean {
  return s.historyIndex < s.history.length - 1;
}

function goHistory(delta: number): void {
  const s = store.state;
  const i = s.historyIndex + (delta < 0 && cleared(s) ? 0 : delta);
  const step = s.history[i];
  if (!step) return;
  const patch: Partial<AppState> = { historyIndex: i, panelFull: false, main: openIn(s.main, step.page, false), selection: step.selection, systemSelection: step.system };
  if (step.flow !== undefined) patch.flowRoot = step.flow;
  store.set(patch);
}

export function back(): void {
  goHistory(-1);
}

export function forward(): void {
  goHistory(1);
}

// ---------------------------------------------------------------- the first page and the saved tabs

export function writeTabs(main: TabGroup, root: string): string {
  return JSON.stringify({ root, main });
}

/** The tabs of this window, unless they are of another project or make no sense. */
export function readTabs(text: string | null, root: string): TabGroup | undefined {
  let saved: { root?: unknown; main?: { tabs?: unknown; active?: unknown; recent?: unknown } | null } | null;
  try {
    saved = JSON.parse(text ?? 'null') as typeof saved;
  } catch {
    return undefined;
  }
  const main = saved?.main;
  if (saved?.root !== root || !main || !Array.isArray(main.tabs)) return undefined;
  const pageOf = (tab: unknown): PageRef | undefined => {
    const page = (tab as { page?: { kind?: unknown; id?: unknown; line?: unknown } } | null)?.page;
    if (typeof page?.kind !== 'string' || !isPageKind(page.kind) || page.kind in LATER) return undefined;
    return { kind: page.kind, ...(typeof page.id === 'string' ? { id: page.id } : {}), ...(typeof page.line === 'number' ? { line: page.line } : {}) };
  };
  const tabs: OpenTab[] = [];
  const open = new Set<string>();
  for (const tab of main.tabs as unknown[]) {
    const page = pageOf(tab);
    if (!page || open.has(pageKey(page))) continue;
    open.add(pageKey(page));
    tabs.push({ page, preview: (tab as { preview?: unknown }).preview === true && !tabs.some((t) => t.preview) });
  }
  if (!tabs.length) return undefined;
  const last = pageOf((main.tabs as unknown[])[main.active as number]);
  const wanted = [last && pageKey(last), ...(Array.isArray(main.recent) ? (main.recent as unknown[]) : [])];
  const recent = [...new Set(wanted.filter((k): k is string => typeof k === 'string' && open.has(k)))];
  if (!recent.length) recent.push(pageKey(tabs[0].page));
  return { tabs, active: tabs.findIndex((t) => pageKey(t.page) === recent[0]), recent };
}

function sessionTabs(root: string): TabGroup | undefined {
  try {
    return readTabs(window.sessionStorage.getItem(SS_TABS), root);
  } catch {
    return undefined;
  }
}

function saveTabs(): void {
  const { main, meta } = store.state;
  if (!meta) return;
  try {
    if (main.tabs.length) window.sessionStorage.setItem(SS_TABS, writeTabs(main, meta.root));
    else window.sessionStorage.removeItem(SS_TABS);
  } catch {
    /* storage unavailable: the tabs are gone after a reload */
  }
}

/** The answer of /api/meta. The first one brings back the tabs and, without an address, says what to open. */
export function metaArrived(meta: MetaResponse): void {
  const known = store.state.meta;
  if (known && known.root !== meta.root) {
    // another project is served on this address now: nothing on this page is about it, so the page starts again
    location.replace(location.pathname + location.search);
    return;
  }
  const first = !known;
  store.set({ meta, metaError: null });
  if (meta.rootName && typeof document !== 'undefined') document.title = `${meta.rootName} - lay`;
  if (first) {
    const shown = store.state.main;
    const saved = sessionTabs(meta.root);
    if (saved) {
      let main = saved;
      const isOpen = (page: PageRef) => saved.tabs.some((t) => pageKey(t.page) === pageKey(page));
      for (const { page, preview } of shown.tabs) main = openIn(main, page, !preview && !isOpen(page));
      if (shown.tabs.length) store.set({ main: openIn(main, shown.tabs[shown.active].page, false) });
      else show(main);
    }
    let last = store.state.main;
    saveTabs();
    store.subscribe(() => {
      if (store.state.main === last) return;
      last = store.state.main;
      saveTabs();
    });
  }
  const home = store.state.main.tabs.length || everyTabClosed(store.state) ? undefined : homeFor(meta, valueOf(store.state.settings, 'workbench.startPage'));
  if (home) openPage({ kind: home }, true);
}

export function setSelAncestors(id: EntityId, ancestors: EntityId[], gone = false): void {
  const cur = store.state.selAncestors;
  if (cur && cur.id === id && !!cur.gone === gone && cur.ancestors.length === ancestors.length && cur.ancestors.every((a, i) => a === ancestors[i]))
    return;
  store.set({ selAncestors: { id, ancestors, ...(gone ? { gone } : {}) } });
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

export function requestShow(): void {
  store.set((s) => ({ showToken: s.showToken + 1 }));
}

export function requestFit(): void {
  store.set((s) => ({ fitToken: s.fitToken + 1 }));
}

/** Makes the map that is open larger (more than 1) or smaller. */
export function requestZoom(by: number): void {
  store.set((s) => ({ zoomToken: { n: s.zoomToken.n + 1, by } }));
}

/** `text`: what is in it already. ">" lists the commands. */
export function openSearch(text = ''): void {
  const { search, pick } = store.state;
  // its own key again: what was typed stays
  if (search !== null && !pick && search.startsWith('>') === text.startsWith('>')) return;
  pick?.left?.();
  store.set({ search: text, pick: null, box: null, menuAt: null });
}

export const typeSearch = (search: string): void => store.set({ search });

export function openPick(pick: QuickPick): void {
  // its own key again: the list goes on
  if (store.state.pick?.hint === pick.hint) return;
  store.set({ search: '', pick, box: null, menuAt: null });
}

export function closeSearch(): void {
  const { pick } = store.state;
  store.set({ search: null, pick: null });
  pick?.left?.();
}

/** The settings or the keys, over the page; null closes them. */
export function openBox(box: AppState['box']): void {
  closeSearch();
  store.set({ box, menuAt: null });
}

export function openMenu(e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, items: readonly MenuItem[]): void {
  e.preventDefault();
  e.stopPropagation();
  store.set({ menuAt: items.length ? { x: e.clientX, y: e.clientY, items } : null });
}

/** `value` undefined: back to the default. It counts at once and is saved at once. */
export function setSetting<K extends SettingId>(id: K, value: Values[K] | undefined): void {
  const settings = withSetting(store.state.settings, id, value);
  writeLocal(LS_SETTINGS, JSON.stringify(settings));
  store.set({ settings });
  const now = valueOf(settings, id);
  if (id === 'workbench.colorTheme') {
    const themeChoice = now as ThemeChoice;
    writeLocal(LS_THEME, themeChoice === 'system' ? null : themeChoice);
    const theme = themeOf(themeChoice);
    store.set({ themeChoice, theme });
    applyTheme(theme);
  } else if (id === 'live.enabled') store.set({ liveOn: now as boolean });
  else if (id === 'codeMap.showOutsidePackages') store.set({ externals: now as boolean });
  else if (id === 'codeMap.hideTests') store.set({ hideTests: now as boolean });
  else if (id === 'codeMap.mostParts') store.set({ mapLimit: now as number });
}

export const setThemeChoice = (choice: ThemeChoice): void => setSetting('workbench.colorTheme', choice);

export function applyTheme(theme: Theme): void {
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = theme;
}

/** Changes with the computer's own setting, while no other choice was made. */
export function followComputer(): void {
  computer()?.addEventListener('change', () => {
    const theme = themeOf(store.state.themeChoice);
    store.set({ theme });
    applyTheme(theme);
  });
}

/** `save` is false while an edge is being dragged. */
export function setSizes(patch: Partial<Sizes>, save = true): void {
  const sizes = { ...store.state.sizes, ...patch };
  store.set({ sizes });
  if (save) writeLocal(LS_SIZES, JSON.stringify(store.state.noFolder ? { ...sizes, panelOpen: panelWithFolder } : sizes));
}

/** The side bar is shown again, for who lost it. The panel stays open or closed. */
export function resetSizes(): void {
  store.set({ panelFull: false });
  setSizes({ ...DEFAULT_SIZES, panelOpen: store.state.sizes.panelOpen });
}

/** The panel was closed by hand: it does not open by itself again. */
let panelShut = false;

export function togglePanel(): void {
  const open = !store.state.sizes.panelOpen;
  panelShut = !open;
  store.set({ panelFull: false });
  setSizes({ panelOpen: open });
}

/** The list that the panel shows, also after a reload. */
export function setPanelTab(panelTab: PanelTab): void {
  store.set({ panelTab });
  if (!store.state.noFolder) writeLocal(LS_PANEL, panelTab);
}

/** The list that is seen: the details of code have a column of their own, and are never in the panel. */
export const panelShown = (s: AppState): PanelTab => (s.panelTab === 'details' && hasDetailsColumn(s) ? 'problems' : s.panelTab);

/** Opens the panel with a list. `again`: closes it when that list is what it shows, as the list's key does in VS Code. */
export function showPanel(panelTab: PanelTab, again = false): void {
  const s = store.state;
  if (again && s.sizes.panelOpen && panelShown(s) === panelTab) return togglePanel();
  panelShut = false;
  setPanelTab(panelTab);
  if (!s.sizes.panelOpen) setSizes({ panelOpen: true });
}

/** Something was picked on the System map: its details are in the panel. */
export function pickedOnMap(): void {
  const s = store.state;
  if (s.sizes.panelOpen) setPanelTab('details');
  else if (!panelShut && valueOf(s.settings, 'workbench.panel.openOnPick')) showPanel('details');
}

/** Whether the side bar is there: beside the page, or over it in a narrow window. */
export function sideShown(s: AppState): boolean {
  return widthOf(window.innerWidth) === 'narrow' ? s.sideOver : s.sizes.sideOpen;
}

export function toggleSide(): void {
  const s = store.state;
  if (widthOf(window.innerWidth) === 'narrow') store.set({ sideOver: !s.sideOver });
  else setSizes({ sideOpen: !s.sizes.sideOpen });
}

export function setTable(patch: Partial<TableState>): void {
  store.set((s) => ({ table: { ...s.table, ...patch } }));
}

export function setBroken(patch: Partial<BrokenState>): void {
  store.set((s) => ({ broken: { ...s.broken, ...patch } }));
}

/**
 * Opens Problems. `scope`: only those inside it (null: all, undefined: as it was). It is reached from a count of
 * errors and warnings, so no other filter may hide one of those.
 */
export function openBroken(opts?: { scope?: EntityId | null }): void {
  const cur = store.state.broken;
  const sev = new Set<IssueSeverity>([...cur.severities, 'error', 'warn']);
  const patch: Partial<BrokenState> = { severities: SEVERITIES.filter((x) => sev.has(x)), kindsOff: [], q: '' };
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

/** Undefined while there is no page yet: the address then stays empty. */
function currentHash(s: AppState): string | undefined {
  const page = activePage(s);
  return page && encodeHash({
    page,
    selection: s.selection,
    expanded: s.expanded,
    kinds: s.mapKinds,
    externals: s.externals,
    hideTests: s.hideTests,
    issuesOnly: s.mapIssuesOnly,
    system: s.systemSelection ?? undefined,
  }, atStart(s));
}

/** What the settings say the Code map starts with. */
const atStart = ({ settings }: AppState) => ({ externals: valueOf(settings, 'codeMap.showOutsidePackages'), hideTests: valueOf(settings, 'codeMap.hideTests') });

/** Mirror state into location.hash (replaceState: no history spam, no hashchange loop). */
export function startHashSync(): () => void {
  let last = '';
  const write = () => {
    const h = currentHash(store.state);
    if (h === undefined || h === last) return;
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
    const expanded = [...new Set(d.expanded ?? [])].sort();
    if (!sameArray(expanded, s.expanded)) patch.expanded = expanded;
    const kinds = d.kinds ?? [...DEFAULT_MAP_KINDS];
    if (!sameArray(kinds, s.mapKinds)) patch.mapKinds = kinds;
    patch.externals = d.externals ?? atStart(s).externals;
    patch.hideTests = d.hideTests ?? atStart(s).hideTests;
    patch.mapIssuesOnly = d.issuesOnly ?? false;
    last = location.hash.replace(/^#/, '');
    store.set(patch);
    const page = pageIn(d) ?? activePage(s);
    if (page) show(openIn(s.main, page, true), { selection: d.selection ?? null, system: d.system ?? null });
  };
  const unsub = store.subscribe(write);
  window.addEventListener('hashchange', onHashChange);
  write();
  return () => {
    unsub();
    window.removeEventListener('hashchange', onHashChange);
  };
}
