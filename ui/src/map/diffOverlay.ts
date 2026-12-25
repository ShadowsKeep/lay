/**
 * Map diff overlay: classify visible aggregate edges against ModelDiff.structureEdges
 * (added: before 0 -> after > 0, changed: different non-zero counts) and produce
 * baseline-only edges between visible nodes (removed: before > 0 -> after 0).
 */
import type { AggregateGraph, ModelDiff } from '../../../src/model/api';
import { pathScopeOfId } from '../util';
import { touchedBy, type EdgeDiffInfo, type ExtraEdge } from './layout';

export interface DiffOverlay {
  /** keyed by AggregateEdge.id */
  edgeStatus: Map<string, EdgeDiffInfo>;
  extraEdges: ExtraEdge[];
  nodeStatus: Map<string, 'added' | 'changed'>;
}

export const EMPTY_OVERLAY: DiffOverlay = { edgeStatus: new Map(), extraEdges: [], nodeStatus: new Map() };

const SEP = '\u0000';

export function computeDiffOverlay(graph: AggregateGraph | undefined, diff: ModelDiff | null | undefined): DiffOverlay {
  if (!graph || !diff) return EMPTY_OVERLAY;
  const visible = new Set((graph.nodes ?? []).map((n) => n.id));
  const byPair = new Map((graph.edges ?? []).map((e) => [`${e.from}${SEP}${e.to}`, e] as const));
  const edgeStatus = new Map<string, EdgeDiffInfo>();
  const extraEdges: ExtraEdge[] = [];
  for (const se of diff.structureEdges ?? []) {
    const from = se?.from?.id;
    const to = se?.to?.id;
    if (!from || !to || from === to) continue;
    const before = Number(se.before) || 0;
    const after = Number(se.after) || 0;
    const e = byPair.get(`${from}${SEP}${to}`);
    if (e) {
      if (before === 0 && after > 0) edgeStatus.set(e.id, { status: 'added', before, after });
      else if (before !== after) edgeStatus.set(e.id, { status: 'changed', before, after });
    } else if (before > 0 && after === 0 && visible.has(from) && visible.has(to)) {
      extraEdges.push({ from, to, info: { status: 'removed', before, after } });
    }
  }
  extraEdges.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
  const nodeStatus = new Map<string, 'added' | 'changed'>();
  for (const a of diff.entities?.added ?? []) if (a && visible.has(a.id)) nodeStatus.set(a.id, 'added');
  for (const c of diff.entities?.changed ?? []) if (c?.entity && visible.has(c.entity.id)) nodeStatus.set(c.entity.id, 'changed');
  // a closed box says that something in it is different
  const files = [...(diff.entities?.added ?? []), ...(diff.entities?.removed ?? []), ...(diff.entities?.changed ?? []).map((c) => c?.entity)].flatMap((e) => (e ? (pathScopeOfId(e.id)?.file ?? []) : []));
  for (const id of touchedBy(graph.nodes ?? [], files)) if (!nodeStatus.has(id)) nodeStatus.set(id, 'changed');
  return { edgeStatus, extraEdges, nodeStatus };
}
