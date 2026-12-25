/**
 * location.hash <-> view state. Pure functions (unit tested).
 *
 * Format: #tab=map&sel=<id>&x=<id>,<id>&k=imports,calls&ext=1&nt=1&iss=1
 *         #tab=map&edge=<from>,<to>
 *         #tab=system&sys=<system node or link id>&near=2
 *         #tab=function&sys=<system node id>          a page about one part
 *         #tab=security&row=<key of a package>
 * The names of the pages are in pages.ts. Those of 0.5.1's tabs, and all its other keys, still work.
 * Every id is encodeURIComponent'd individually (so ',' '&' '=' '#' inside ids are escaped),
 * then ':' '/' '@' are restored for readability (they are legal in a fragment and are not
 * delimiters here).
 */
import type { EntityId, RelationKind } from '../../src/model/types';
import { LATER, PAGES, isPageKind, type PageRef } from './pages';
import { DEFAULT_MAP_KINDS, RELATION_KINDS, isRelationKind } from './util';

export type Selection =
  | { type: 'entity'; id: EntityId }
  | { type: 'edge'; from: EntityId; to: EntityId }
  | null;

export interface HashState {
  page: PageRef;
  selection: Selection;
  expanded: EntityId[];
  kinds: RelationKind[];
  externals: boolean;
  hideTests: boolean;
  /** Map: dim nodes without error/warn issues. */
  issuesOnly?: boolean;
  /** What is picked on the System map: a System node id or link id (not a code entity id). */
  system?: string;
  /** How many steps away from the picked part the System map shows; 1 is not written. */
  near?: 2 | 3;
}

export function encodePart(s: string): string {
  return encodeURIComponent(s).replace(/%3A/gi, ':').replace(/%2F/gi, '/').replace(/%40/gi, '@');
}

export function decodePart(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

function sameKinds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((x, i) => x === sb[i]);
}

/** Canonical order for kinds (RELATION_KINDS order). */
export function normalizeKinds(kinds: readonly string[]): RelationKind[] {
  const set = new Set(kinds);
  return RELATION_KINDS.filter((k) => set.has(k));
}

/** `start`: what the settings start the Code map with. Something that is off then is written too. */
export function encodeHash(s: HashState, start: Partial<Pick<HashState, 'externals' | 'hideTests'>> = {}): string {
  const parts: string[] = [`tab=${s.page.kind}`];
  const about = PAGES[s.page.kind].subject;
  if (s.selection?.type === 'entity') parts.push(`sel=${encodePart(s.selection.id)}`);
  else if (s.selection?.type === 'edge')
    parts.push(`edge=${encodePart(s.selection.from)},${encodePart(s.selection.to)}`);
  if (s.expanded.length) {
    const sorted = [...new Set(s.expanded)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    parts.push(`x=${sorted.map(encodePart).join(',')}`);
  }
  if (!sameKinds(s.kinds, DEFAULT_MAP_KINDS)) parts.push(`k=${normalizeKinds(s.kinds).join(',') || '-'}`);
  if (s.externals || start.externals) parts.push(`ext=${s.externals ? 1 : 0}`);
  if (s.hideTests || start.hideTests) parts.push(`nt=${s.hideTests ? 1 : 0}`);
  if (s.issuesOnly) parts.push('iss=1');
  // a page about a part is that part, and its list is about none
  const system = about === 'part' ? s.page.id : s.system;
  if (system) parts.push(`sys=${encodePart(system)}`);
  if (about === 'pack' && s.page.id) parts.push(`pack=${encodePart(s.page.id)}`);
  if (about === 'package' && s.page.id) parts.push(`row=${encodePart(s.page.id)}`);
  if (s.near && s.page.kind === 'system') parts.push(`near=${s.near}`);
  return parts.join('&');
}

/** Parse a hash (with or without leading '#'). Only keys present (and valid) are returned. */
export function decodeHash(hash: string): Partial<HashState> {
  const out: Partial<HashState> = {};
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!h) return out;
  let kind: PageRef['kind'] | undefined;
  let pack: string | undefined;
  let row: string | undefined;
  for (const pair of h.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = eq >= 0 ? pair.slice(0, eq) : pair;
    const raw = eq >= 0 ? pair.slice(eq + 1) : '';
    switch (key) {
      case 'tab':
        if (isPageKind(raw)) kind = LATER[raw] ?? raw;
        break;
      case 'sel': {
        const id = decodePart(raw);
        if (id) out.selection = { type: 'entity', id };
        break;
      }
      case 'edge': {
        const bits = raw.split(',');
        if (bits.length === 2) {
          const from = decodePart(bits[0]);
          const to = decodePart(bits[1]);
          if (from && to) out.selection = { type: 'edge', from, to };
        }
        break;
      }
      case 'x': {
        const ids: string[] = [];
        for (const b of raw.split(',')) {
          if (!b) continue;
          const id = decodePart(b);
          if (id) ids.push(id);
        }
        out.expanded = ids;
        break;
      }
      case 'k':
        out.kinds = raw === '-' ? [] : normalizeKinds(raw.split(',').filter(isRelationKind));
        break;
      case 'ext':
        out.externals = raw === '1';
        break;
      case 'nt':
        out.hideTests = raw === '1';
        break;
      case 'iss':
        out.issuesOnly = raw === '1';
        break;
      case 'sys': {
        const id = decodePart(raw);
        if (id) out.system = id;
        break;
      }
      case 'pack':
        pack = decodePart(raw) || undefined;
        break;
      case 'row':
        row = decodePart(raw) || undefined;
        break;
      case 'near':
        if (raw === '2' || raw === '3') out.near = Number(raw) as 2 | 3;
        break;
      default:
        break;
    }
  }
  if (kind) {
    out.page = { kind };
    if (PAGES[kind].subject === 'part') {
      if (out.system) out.page.id = out.system;
      else if (kind === 'fields') out.page.kind = 'function'; // which record is not said: the list
    }
    if (kind === 'packs' && pack) out.page.id = pack;
    if (kind === 'security' && row) out.page.id = row;
  }
  return out;
}

/** The page an address opens. 0.5.1 opened one that names no tab on the map. */
export function pageIn(d: Partial<HashState>): PageRef | undefined {
  if (d.page) return d.page;
  if (d.system || d.near) return { kind: 'system' };
  return Object.keys(d).length ? { kind: 'map' } : undefined;
}

export function selectionEquals(a: Selection, b: Selection): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.type === 'entity' && b.type === 'entity') return a.id === b.id;
  if (a.type === 'edge' && b.type === 'edge') return a.from === b.from && a.to === b.to;
  return false;
}
