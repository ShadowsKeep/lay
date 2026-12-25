/** A row of tabs: what opening, keeping and closing a page does to it. Pure (unit tested). */
import { PAGES, isHome, type PageRef, type PlaceId } from './pages';

export interface OpenTab {
  page: PageRef;
  /** The next page that is opened takes this tab over. At most one tab is like this. */
  preview: boolean;
}

export interface TabGroup {
  tabs: OpenTab[];
  /** -1 when none is shown: there are none, or a folder that opens is shown in place of them. */
  active: number;
  /** Keys of the open tabs, the one used last first. */
  recent: string[];
}

export const NO_TABS: TabGroup = { tabs: [], active: -1, recent: [] };

/** One tab for each: the kind, and the subject for a page about one thing. Never the line. */
export function pageKey(p: PageRef): string {
  return PAGES[p.kind].subject && p.id !== undefined ? `${p.kind} ${p.id}` : p.kind;
}

const indexOf = (g: TabGroup, key: string): number => g.tabs.findIndex((t) => pageKey(t.page) === key);

function show(tabs: OpenTab[], active: number, recent: string[]): TabGroup {
  const key = pageKey(tabs[active].page);
  const open = new Set(tabs.map((t) => pageKey(t.page)));
  return { tabs, active, recent: [key, ...recent.filter((k) => k !== key && open.has(k))] };
}

export function openIn(g: TabGroup, page: PageRef, keep: boolean): TabGroup {
  const at = indexOf(g, pageKey(page));
  const preview = !keep && !isHome(page);
  if (at >= 0) {
    const old = g.tabs[at];
    const line = page.line ?? old.page.line;
    const tab = { page: line === undefined ? page : { ...page, line }, preview: old.preview && preview };
    return show(g.tabs.map((t, i) => (i === at ? tab : t)), at, g.recent);
  }
  const reuse = preview ? g.tabs.findIndex((t) => t.preview) : -1;
  if (reuse >= 0) return show(g.tabs.map((t, i) => (i === reuse ? { page, preview } : t)), reuse, g.recent);
  const next = g.active + 1;
  return show([...g.tabs.slice(0, next), { page, preview }, ...g.tabs.slice(next)], next, g.recent);
}

export function keepIn(g: TabGroup, key: string): TabGroup {
  const at = indexOf(g, key);
  if (at < 0 || !g.tabs[at].preview) return g;
  return { ...g, tabs: g.tabs.map((t, i) => (i === at ? { ...t, preview: false } : t)) };
}

/** Puts a tab at another place in the row. The page that is shown stays the same. */
export function moveIn(g: TabGroup, key: string, to: number): TabGroup {
  const from = indexOf(g, key);
  const at = Math.max(0, Math.min(to, g.tabs.length - 1));
  if (from < 0 || at === from) return g;
  const tabs = g.tabs.filter((_, i) => i !== from);
  tabs.splice(at, 0, g.tabs[from]);
  return { ...g, tabs, active: tabs.indexOf(g.tabs[g.active]) };
}

export function closeIn(g: TabGroup, key: string): TabGroup {
  const at = indexOf(g, key);
  if (at < 0) return g;
  const tabs = g.tabs.filter((_, i) => i !== at);
  if (!tabs.length) return NO_TABS;
  const recent = g.recent.filter((k) => k !== key);
  if (g.active < 0) return { tabs, active: -1, recent };
  const active = at === g.active ? tabs.findIndex((t) => pageKey(t.page) === recent[0]) : g.active - (at < g.active ? 1 : 0);
  return show(tabs, Math.max(0, active), recent);
}

/** Closes the tabs that `stays` says no to. `key`: the tab that is shown when the active one goes. */
export function onlyIn(g: TabGroup, stays: (at: number) => boolean, key: string): TabGroup {
  const tabs = g.tabs.filter((_, i) => stays(i));
  const shown = tabs.findIndex((t) => pageKey(t.page) === (g.active >= 0 && stays(g.active) ? pageKey(g.tabs[g.active].page) : key));
  return show(tabs, Math.max(0, shown), g.recent);
}

const pagesByUse = (g: TabGroup): PageRef[] => g.recent.map((k) => g.tabs[indexOf(g, k)]?.page).filter((p): p is PageRef => !!p);

/** The tab of a place that was used last. */
export function lastIn(g: TabGroup, place: PlaceId): PageRef | undefined {
  return pagesByUse(g).find((p) => PAGES[p.kind].place === place);
}

/** The place of the active page. Settings and the like have none: then the place used before, or `otherwise`. */
export function placeOf(g: TabGroup, otherwise: PlaceId = 'system'): PlaceId {
  for (const p of pagesByUse(g)) {
    const place = PAGES[p.kind].place;
    if (place) return place;
  }
  return otherwise;
}
