/**
 * location.hash <-> view state. Pure functions (unit tested).
 *
 * Format: #tab=map&sel=<id>&x=<id>,<id>&k=imports,calls&ext=1&nt=1&iss=1
 *         #tab=map&edge=<from>,<to>
 *         #tab=system&sys=<system node or link id>
 * Every id is encodeURIComponent'd individually (so ',' '&' '=' '#' inside ids are escaped),
 * then ':' '/' '@' are restored for readability (they are legal in a fragment and are not
 * delimiters here).
 */
import type { EntityId, RelationKind } from '../../src/model/types';
import { DEFAULT_MAP_KINDS, RELATION_KINDS, isRelationKind } from './util';

export type Tab = 'map' | 'broken' | 'table' | 'flow' | 'summary' | 'diff' | 'cycles' | 'system';
/** Tab order = keyboard shortcut order (1–8). */
export const TABS: readonly Tab[] = ['map', 'broken', 'table', 'flow', 'summary', 'diff', 'cycles', 'system'];
export const TAB_LABEL: Record<Tab, string> = {
  map: 'Map',
  broken: 'Broken',
  table: 'Table',
  flow: 'Flow',
  summary: 'Summary',
  diff: 'Diff',
  cycles: 'Cycles',
  system: 'System',
};

export type Selection =
  | { type: 'entity'; id: EntityId }
  | { type: 'edge'; from: EntityId; to: EntityId }
  | null;

export interface HashState {
  tab: Tab;
  selection: Selection;
  expanded: EntityId[];
  kinds: RelationKind[];
  externals: boolean;
  hideTests: boolean;
  /** Map: dim nodes without error/warn issues. */
  issuesOnly?: boolean;
  /** System tab selection: a System node id or link id (not a code entity id). */
  system?: string;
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

export function encodeHash(s: HashState): string {
  const parts: string[] = [`tab=${s.tab}`];
  if (s.selection?.type === 'entity') parts.push(`sel=${encodePart(s.selection.id)}`);
  else if (s.selection?.type === 'edge')
    parts.push(`edge=${encodePart(s.selection.from)},${encodePart(s.selection.to)}`);
  if (s.expanded.length) {
    const sorted = [...new Set(s.expanded)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    parts.push(`x=${sorted.map(encodePart).join(',')}`);
  }
  if (!sameKinds(s.kinds, DEFAULT_MAP_KINDS)) parts.push(`k=${normalizeKinds(s.kinds).join(',') || '-'}`);
  if (s.externals) parts.push('ext=1');
  if (s.hideTests) parts.push('nt=1');
  if (s.issuesOnly) parts.push('iss=1');
  if (s.system) parts.push(`sys=${encodePart(s.system)}`);
  return parts.join('&');
}

/** Parse a hash (with or without leading '#'). Only keys present (and valid) are returned. */
export function decodeHash(hash: string): Partial<HashState> {
  const out: Partial<HashState> = {};
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!h) return out;
  for (const pair of h.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = eq >= 0 ? pair.slice(0, eq) : pair;
    const raw = eq >= 0 ? pair.slice(eq + 1) : '';
    switch (key) {
      case 'tab':
        if ((TABS as readonly string[]).includes(raw)) out.tab = raw as Tab;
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
      default:
        break;
    }
  }
  return out;
}

export function selectionEquals(a: Selection, b: Selection): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.type === 'entity' && b.type === 'entity') return a.id === b.id;
  if (a.type === 'edge' && b.type === 'edge') return a.from === b.from && a.to === b.to;
  return false;
}
