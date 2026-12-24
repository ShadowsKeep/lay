/** The rows of the lists about the code. Pure (unit tested). */
import type { Cycle, EntitySummary, FlowNode } from '../../../src/model/api';
import type { RelationKind } from '../../../src/model/types';
import { ENTITY_KINDS, RELATION_KINDS, baseName, fmtNum, parseRelationId, relationLabel } from '../util';

// ------------------------------------------------------------------ words

/** One of it, and more of it, where that is not an "s" more. */
const KIND: Record<string, readonly [string, string?]> = {
  project: ['project'], package: ['package'], chunk: ['folder'], file: ['file'], component: ['component'], hook: ['hook'], function: ['function'], class: ['class', 'classes'], method: ['method'],
  interface: ['interface'], type: ['type'], enum: ['enum'], variable: ['variable'], property: ['property', 'properties'], external: ['outside package'],
};
const LINK: Record<RelationKind, readonly [string, string?]> = {
  imports: ['import'], exports: ['export'], calls: ['call'], references: ['reference'], renders: ['render'], extends: ['extends', 'extends'], implements: ['implements', 'implements'],
};

export const many = (n: number, one: string, more = `${one}s`): string => `${fmtNum(n)} ${n === 1 ? one : more}`;
export const kindWord = (kind: string): string => KIND[kind]?.[0] ?? kind;
export const kindsWord = (kind: string): string => KIND[kind]?.[1] ?? `${kindWord(kind)}s`;

/** "3 files, 12 functions" */
export const contentsText = (counts: Partial<Record<string, number>>): string =>
  ENTITY_KINDS.flatMap((k) => (counts[k] ? [many(counts[k]!, kindWord(k), kindsWord(k))] : [])).join(', ');

/** "1 import, 12 calls" */
export const linksText = (counts: Partial<Record<RelationKind, number>>): string => RELATION_KINDS.flatMap((k) => (counts[k] ? [many(counts[k]!, ...LINK[k])] : [])).join(', ');

/** "Calls", or "Called by" from the other side. */
export function linkTitle(kind: RelationKind, direction: 'out' | 'in'): string {
  const text = relationLabel(kind, direction);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ------------------------------------------------------------------ places

/** A place in the code. */
export interface Site {
  file: string;
  line: number;
  col?: number;
}

export const sitesOf = (list: ReadonlyArray<{ file?: string; line?: number; col?: number }> | undefined): Site[] =>
  (Array.isArray(list) ? list : []).flatMap(({ file, line, col }) => (typeof file === 'string' && file ? [{ file, line: line ?? 1, ...(col ? { col } : {}) }] : []));

// ------------------------------------------------------------------ calls

export interface CallRow {
  /** "0/2/1": where in the tree, since one function can be in it more than once. */
  path: string;
  depth: number;
  node: FlowNode;
  /** Undefined: there is nothing in it. */
  open?: boolean;
}

export function callRows(root: FlowNode, closed: ReadonlySet<string>): CallRow[] {
  const rows: CallRow[] = [];
  const add = (node: FlowNode, path: string, depth: number) => {
    const inside = node.children ?? [];
    const open = inside.length ? !closed.has(path) : undefined;
    rows.push({ path, depth, node, open });
    if (open) inside.forEach((c, i) => add(c, `${path}/${i}`, depth + 1));
  };
  add(root, '0', 0);
  return rows;
}

/** What is under the root: how many, which come back to one above them, and which have more than is shown. */
export function flowFacts(root: FlowNode): { found: number; again: number; more: number } {
  const n = { found: 0, again: 0, more: 0 };
  const look = (node: FlowNode) => {
    for (const c of node.children ?? []) {
      n.found++;
      if (c.cycle) n.again++;
      if (c.truncated) n.more++;
      look(c);
    }
  };
  look(root);
  return n;
}

// ------------------------------------------------------------------ import cycles

export interface CycleStep {
  id: string;
  kind: string;
  from: EntitySummary;
  to: EntitySummary;
}

export type CycleRow = { number: number; files: number; names: string; open: boolean } | { step: CycleStep };

/** Who imports whom, round to the first one again. */
export function stepsOf(cycle: Cycle): CycleStep[] {
  const files = new Map((cycle.files ?? []).map((f) => [f.id, f]));
  const known = new Set(files.keys());
  const summary = (id: string): EntitySummary => files.get(id) ?? { id, kind: id.startsWith('file:') ? 'file' : 'external', name: baseName(id.replace(/^[a-z]+:/, '')) };
  return (cycle.loop ?? []).flatMap((id) => {
    const link = parseRelationId(id, known);
    return link ? [{ id, kind: link.kind, from: summary(link.from), to: summary(link.to) }] : [];
  });
}

/** `closed`: the numbers of those that are folded. A cycle keeps its number when others are filtered out. */
export function cycleRows(cycles: readonly Cycle[], filter: string, closed: ReadonlySet<number>): CycleRow[] {
  const text = filter.trim().toLowerCase();
  return cycles.flatMap((cycle, i): CycleRow[] => {
    const files = cycle.files ?? [];
    if (text && !files.some((f) => (f.file ?? f.name).toLowerCase().includes(text))) return [];
    const open = !closed.has(i + 1);
    return [{ number: i + 1, files: files.length, names: files.map((f) => f.name).join(', '), open }, ...(open ? stepsOf(cycle).map((step) => ({ step })) : [])];
  });
}
