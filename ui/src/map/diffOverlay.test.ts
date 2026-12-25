import { describe, expect, it } from 'vitest';
import type { AggregateGraph, EntitySummary, ModelDiff } from '../../../src/model/api';
import { EMPTY_OVERLAY, computeDiffOverlay } from './diffOverlay';

const sum = (id: string): EntitySummary => ({ id, kind: 'chunk', name: id.split(':')[1] ?? id });

function graph(): AggregateGraph {
  const n = (id: string) => ({
    id,
    kind: 'chunk' as const,
    name: id,
    expanded: false,
    expandable: true,
    files: 1,
    symbols: 1,
    loc: 1,
    degreeIn: 0,
    degreeOut: 0,
  });
  return {
    root: 'project:.',
    nodes: [n('chunk:a'), n('chunk:b'), n('chunk:c')],
    edges: [
      { id: 'chunk:a->chunk:b', from: 'chunk:a', to: 'chunk:b', kinds: { imports: 2 }, weight: 2, evidenceCount: 2, mutual: false },
      { id: 'chunk:b->chunk:c', from: 'chunk:b', to: 'chunk:c', kinds: { calls: 3 }, weight: 3, evidenceCount: 3, mutual: false },
    ],
  };
}

function diff(structureEdges: ModelDiff['structureEdges'], added: EntitySummary[] = []): ModelDiff {
  return {
    base: { generatedAt: 'x' },
    head: { generatedAt: 'y' },
    entities: { added, removed: [], changed: [] },
    relations: { added: [], removed: [] },
    structureEdges,
    issues: { added: [], removed: [] },
    stats: {
      entitiesAdded: 0,
      entitiesRemoved: 0,
      entitiesChanged: 0,
      relationsAdded: 0,
      relationsRemoved: 0,
      filesTouched: 0,
      issuesAdded: 0,
      issuesRemoved: 0,
    },
  };
}

describe('computeDiffOverlay', () => {
  it('returns the empty overlay without a graph or diff', () => {
    expect(computeDiffOverlay(undefined, diff([]))).toBe(EMPTY_OVERLAY);
    expect(computeDiffOverlay(graph(), null)).toBe(EMPTY_OVERLAY);
  });

  it('classifies visible edges as added / changed and adds removed edges between visible nodes', () => {
    const o = computeDiffOverlay(
      graph(),
      diff([
        { from: sum('chunk:a'), to: sum('chunk:b'), before: 0, after: 2 },
        { from: sum('chunk:b'), to: sum('chunk:c'), before: 1, after: 3 },
        { from: sum('chunk:c'), to: sum('chunk:a'), before: 4, after: 0 },
        { from: sum('chunk:a'), to: sum('chunk:zzz'), before: 4, after: 0 },
      ]),
    );
    expect(o.edgeStatus.get('chunk:a->chunk:b')?.status).toBe('added');
    expect(o.edgeStatus.get('chunk:b->chunk:c')?.status).toBe('changed');
    expect(o.extraEdges).toEqual([{ from: 'chunk:c', to: 'chunk:a', info: { status: 'removed', before: 4, after: 0 } }]);
  });

  it('marks a closed folder in which something came, went or changed, but not the open one around it', () => {
    const file = (path: string): EntitySummary => ({ id: `file:${path}`, kind: 'file', name: path, file: path });
    const g = graph();
    g.nodes = [{ ...g.nodes[0], id: 'chunk:apps', expanded: true }, { ...g.nodes[1], id: 'chunk:apps/shop', container: 'chunk:apps' }, { ...g.nodes[2], id: 'chunk:site' }];
    const d = diff([], [file('apps/shop/new.ts')]);
    expect([...computeDiffOverlay(g, d).nodeStatus]).toEqual([['chunk:apps/shop', 'changed']]);
    d.entities.added = [];
    d.entities.removed = [file('site/old.ts')];
    expect([...computeDiffOverlay(g, d).nodeStatus]).toEqual([['chunk:site', 'changed']]);
  });
  it('sorts removed edges deterministically and marks visible added entities', () => {
    const o = computeDiffOverlay(
      graph(),
      diff(
        [
          { from: sum('chunk:c'), to: sum('chunk:b'), before: 1, after: 0 },
          { from: sum('chunk:b'), to: sum('chunk:a'), before: 1, after: 0 },
        ],
        [sum('chunk:c'), sum('chunk:hidden')],
      ),
    );
    expect(o.extraEdges.map((e) => e.from)).toEqual(['chunk:b', 'chunk:c']);
    expect([...o.nodeStatus.entries()]).toEqual([['chunk:c', 'added']]);
  });
});
