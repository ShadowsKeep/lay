/** The places of the icon bar and the pages that open in tabs. Pure (unit tested in tabs.test.ts). */
import type { MetaResponse } from '../../src/model/api';

export type PlaceId = 'system' | 'code' | 'problems' | 'security' | 'changes' | 'packs';

/** The first line holds the names of 0.5.1's tabs: addresses are made of them. */
export type PageKind =
  | 'system' | 'map' | 'broken' | 'table' | 'flow' | 'summary' | 'diff' | 'cycles'
  | 'function' | 'fields' | 'timers' | 'checks' | 'source' | 'security' | 'packs' | 'ai' | 'settings'
  | 'welcome' | 'kitImport' | 'kitExport';

export interface PageInfo {
  /** None: Connect AI, Settings. */
  place?: PlaceId;
  title: string;
  /** The page is about one thing: one tab for each. */
  subject?: 'part' | 'code' | 'pack' | 'package';
  /** Kept mounted, so that zoom and scrolling survive. */
  stays?: true;
}

export const PAGES: Record<PageKind, PageInfo> = {
  system: { place: 'system', title: 'System map', stays: true },
  function: { place: 'system', title: 'Functions and routes', subject: 'part' },
  fields: { place: 'system', title: 'Fields', subject: 'part' },
  timers: { place: 'system', title: 'Timers' },
  checks: { place: 'system', title: 'Your map' },
  map: { place: 'code', title: 'Code map', stays: true },
  table: { place: 'code', title: 'All code' },
  flow: { place: 'code', title: 'Calls' },
  summary: { place: 'code', title: 'About this project' },
  cycles: { place: 'code', title: 'Import cycles' },
  source: { place: 'code', title: 'Code', subject: 'code' },
  broken: { place: 'problems', title: 'Problems' },
  security: { place: 'security', title: 'Security', subject: 'package' },
  diff: { place: 'changes', title: 'Changes' },
  packs: { place: 'packs', title: 'Packs', subject: 'pack' },
  ai: { title: 'Connect AI' },
  settings: { title: 'Settings' },
  welcome: { title: 'Welcome' },
  // only in lay's own window, without a folder: src/start/
  kitImport: { place: 'packs', title: 'Import a Kit' },
  kitExport: { place: 'packs', title: 'Save a Kit' },
};

export interface Place {
  id: PlaceId;
  label: string;
  /** Without Ctrl, for a page inside VS Code. */
  key?: '1' | '2' | '3' | '4' | '5';
  home: PageKind;
}

/** What is here is in the icon bar, the menus and the keys. */
export const PLACES: readonly Place[] = [
  { id: 'system', label: 'System', key: '1', home: 'system' },
  { id: 'code', label: 'Code', key: '2', home: 'map' },
  { id: 'problems', label: 'Problems', key: '3', home: 'broken' },
  { id: 'security', label: 'Security', key: '4', home: 'security' },
  { id: 'changes', label: 'Changes', key: '5', home: 'diff' },
  { id: 'packs', label: 'Packs', home: 'packs' },
];

/** Pages that are not built yet, or not there with a project: an address that names one opens this instead. */
export const LATER: Partial<Record<PageKind, PageKind>> = { source: 'map', kitImport: 'packs', kitExport: 'packs' };

export interface PageRef {
  kind: PageKind;
  /** The part, the code, the pack or the installed package ("npm/axios@1.13.0") the page is about. `function`, `packs` and `security` without one are the list. */
  id?: string;
  line?: number;
}

export function isPageKind(s: string): s is PageKind {
  return Object.hasOwn(PAGES, s);
}

export function homeOf(place: PlaceId): PageKind {
  return PLACES.find((p) => p.id === place)?.home ?? 'system';
}

/** The home page of a place is always the same tab, and stays open. */
export function isHome(p: PageRef): boolean {
  return p.id === undefined && PLACES.some((place) => place.home === p.kind);
}

/** "npm/@acme/x@1.0.0", the key of a row in the security report: "@acme/x 1.0.0". */
export function packageTitle(key: string): string {
  const name = key.slice(key.indexOf('/') + 1);
  // a name may begin with "@", and a version may hold one
  const at = name.indexOf('@', 1);
  return at < 0 ? name : `${name.slice(0, at)} ${name.slice(at + 1)}`;
}

/** The name a tab shows. `nameOf` knows the names of parts and code; without one the end of the id will do. */
export function titleOf(p: PageRef, nameOf?: (id: string) => string | undefined): string {
  const info = PAGES[p.kind];
  if (!info.subject || !p.id) return info.title;
  if (info.subject === 'package') return packageTitle(p.id);
  return nameOf?.(p.id) || p.id.split(/[/:|]/).filter(Boolean).pop() || p.id;
}

/** The page an address without one opens on. Undefined: it is not known yet whether there are parts. */
export function homeFor(meta: MetaResponse | null, start: 'auto' | 'system' | 'code' = 'auto'): PageKind | undefined {
  if (!meta) return undefined;
  if (start !== 'auto') return homeOf(start);
  const parts = meta.parts;
  if (parts?.parts) return 'system';
  return parts?.state === 'pending' && parts.parts === undefined ? undefined : 'map';
}
