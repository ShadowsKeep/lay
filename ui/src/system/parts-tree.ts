/** The rows of the tree of parts: by what they are, and above 60 parts by app first. Pure (unit tested). */
import { partGroups } from '../../../src/system/groups';
import type { SystemModel, SystemNode } from '../../../src/system/types';
import { FOCUS_THRESHOLD, type Facts } from './focus';
import { matchesText, type SysIndex } from './graph';

export interface TreeData {
  model: SystemModel;
  index: SysIndex;
  facts: Facts;
}

export interface TreeRow {
  key: string;
  title: string;
  depth: number;
  /** The part, for a row that is one. */
  part?: string;
  kind?: string;
  /** How many are in it. */
  count?: number;
  /** Undefined for a row that has nothing in it. */
  open?: boolean;
  /** What was typed is in it. */
  hit: boolean;
}

interface Branch {
  key: string;
  title: string;
  node?: SystemNode;
  inside: Branch[];
  count: number;
  open: boolean;
}

const byName = (a: SystemNode, b: SystemNode): number => a.name.localeCompare(b.name, undefined, { numeric: true }) || (a.id < b.id ? -1 : 1);

function groupsOf(under: string, nodes: readonly SystemNode[], d: TreeData): Branch[] {
  return partGroups(nodes, d.model.styles).map((g) => ({
    key: `${under}/${g.id}`,
    title: g.title,
    count: g.ids.length,
    open: true,
    inside: g.ids
      .map((id) => d.index.byId.get(id)!)
      .sort(byName)
      .map((node) => ({ key: node.id, title: node.name || node.id, node, inside: [], count: 0, open: false })),
  }));
}

function branchesOf(d: TreeData): Branch[] {
  const { nodes } = d.model;
  if (nodes.length <= FOCUS_THRESHOLD) return groupsOf('', nodes, d);
  const units = [...d.facts.platforms, ...d.facts.apps];
  const own = new Set(units);
  const inside = new Map<string, SystemNode[]>(units.map((u) => [u, []]));
  const rest: SystemNode[] = [];
  for (const n of nodes) if (!own.has(n.id)) (inside.get(d.facts.unitOf.get(n.id) ?? '') ?? rest).push(n);
  const top: Branch[] = units
    .map((u) => ({ node: d.index.byId.get(u)!, parts: inside.get(u)! }))
    .sort((a, b) => byName(a.node, b.node))
    .map(({ node, parts }) => ({ key: node.id, title: node.name || node.id, node, inside: groupsOf(node.id, parts, d), count: parts.length, open: false }));
  if (rest.length) top.push({ key: 'none', title: 'Not in an app', inside: groupsOf('none', rest, d), count: rest.length, open: false });
  return top;
}

/** `turned`: the rows that were folded or opened by hand. `filter` opens everything above a match. */
export function treeRows(d: TreeData, turned: ReadonlySet<string>, filter: string): TreeRow[] {
  const q = filter.trim().toLowerCase();
  const rows: TreeRow[] = [];
  const add = (b: Branch, depth: number): number => {
    const at = rows.length;
    const hit = !!q && !!b.node && matchesText(b.node, q);
    const open = !!q || b.open !== turned.has(b.key);
    const row: TreeRow = { key: b.key, title: b.title, depth, hit };
    if (b.node) Object.assign(row, { part: b.node.id, kind: b.node.kind });
    rows.push(row);
    let found = hit ? 1 : 0;
    let direct = 0;
    if (open) {
      for (const inner of b.inside) {
        const n = add(inner, depth + 1);
        found += n;
        direct += n;
      }
    }
    if (q && !found) rows.length = at;
    else if (b.inside.length) Object.assign(row, { count: q ? direct : b.count, open });
    return found;
  };
  for (const b of branchesOf(d)) add(b, 0);
  return rows;
}

export const hitsIn = (rows: readonly TreeRow[]): string[] => rows.flatMap((r) => (r.hit && r.part ? [r.part] : []));
