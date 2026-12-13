import { describe, expect, it } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkNode } from 'elkjs/lib/elk-api';
import type { AggregateEdge, AggregateGraph, AggregateNode } from '../../../src/model/api';
import {
  arrowHead,
  buildElkGraph,
  clipToBox,
  descendantsInGraph,
  fitTransform,
  gridLayout,
  pathFor,
  readLayout,
  resolveParents,
  type LayoutInput,
} from './layout';

function node(id: string, extra: Partial<AggregateNode> = {}): AggregateNode {
  return {
    id,
    kind: id.startsWith('file:') ? 'file' : id.startsWith('sym:') ? 'function' : id.startsWith('ext:') ? 'external' : 'chunk',
    name: id.split(/[:/#]/).pop() || id,
    expanded: false,
    expandable: !id.startsWith('sym:') && !id.startsWith('ext:'),
    files: 1,
    symbols: 3,
    loc: 40,
    degreeIn: 0,
    degreeOut: 0,
    ...extra,
  };
}

function edge(from: string, to: string, weight = 1, mutual = false): AggregateEdge {
  return { id: `${from}->${to}`, from, to, kinds: { imports: weight }, weight, evidenceCount: weight, mutual };
}

const nested: AggregateGraph = {
  root: 'project:.',
  nodes: [
    node('chunk:src/api'),
    node('chunk:src/ui', { expanded: true }),
    node('file:src/ui/Button.tsx', { container: 'chunk:src/ui', expanded: true }),
    node('sym:src/ui/Button.tsx#Button', { container: 'file:src/ui/Button.tsx' }),
    node('sym:src/ui/Button.tsx#useThing', { container: 'file:src/ui/Button.tsx', kind: 'hook' }),
    node('file:src/ui/List.tsx', { container: 'chunk:src/ui' }),
    node('chunk:src/lib', { expanded: true }), // expanded, but no visible children
    node('ext:react', { container: 'ext:*' }), // container not in graph -> root
  ],
  edges: [
    edge('chunk:src/api', 'sym:src/ui/Button.tsx#Button', 3),
    edge('file:src/ui/List.tsx', 'sym:src/ui/Button.tsx#Button', 2, true),
    edge('sym:src/ui/Button.tsx#Button', 'file:src/ui/List.tsx', 1, true),
    edge('sym:src/ui/Button.tsx#Button', 'ext:react', 5),
    edge('file:src/ui/Button.tsx', 'sym:src/ui/Button.tsx#useThing', 1), // container -> own child
    edge('chunk:src/api', 'chunk:missing', 1), // dangling: dropped
    edge('chunk:src/api', 'chunk:src/api', 1), // self: dropped
  ],
};

describe('resolveParents', () => {
  it('uses containers present in the graph and drops unknown ones', () => {
    const p = resolveParents(nested.nodes);
    expect(p.get('file:src/ui/Button.tsx')).toBe('chunk:src/ui');
    expect(p.get('sym:src/ui/Button.tsx#Button')).toBe('file:src/ui/Button.tsx');
    expect(p.get('ext:react')).toBeUndefined();
    expect(p.get('chunk:src/api')).toBeUndefined();
  });
  it('breaks container cycles', () => {
    const p = resolveParents([node('chunk:a', { container: 'chunk:b' }), node('chunk:b', { container: 'chunk:a' })]);
    expect(p.get('chunk:a')).toBeUndefined();
    expect(p.get('chunk:b')).toBeUndefined();
  });
});

describe('buildElkGraph', () => {
  it('nests expanded nodes as containers and filters bad edges', () => {
    const b = buildElkGraph({ graph: nested });
    const top = (b.elk.children ?? []).map((c) => c.id);
    expect(top).toEqual(['chunk:src/api', 'chunk:src/ui', 'chunk:src/lib', 'ext:react']);
    const ui = b.elk.children!.find((c) => c.id === 'chunk:src/ui')!;
    expect(ui.children!.map((c) => c.id)).toEqual(['file:src/ui/Button.tsx', 'file:src/ui/List.tsx']);
    const btn = ui.children!.find((c) => c.id === 'file:src/ui/Button.tsx')!;
    expect(btn.children!.length).toBe(2);
    const lib = b.elk.children!.find((c) => c.id === 'chunk:src/lib')!;
    expect(lib.width).toBeGreaterThan(0);
    expect(lib.height).toBeGreaterThan(0);
    expect(b.elk.edges!.length).toBe(5);
    expect(b.edgeSeeds.size).toBe(5);
  });
  it('adds baseline-only edges between visible nodes', () => {
    const input: LayoutInput = {
      graph: nested,
      extraEdges: [
        { from: 'chunk:src/api', to: 'chunk:src/lib', info: { status: 'removed', before: 2, after: 0 } },
        { from: 'chunk:src/api', to: 'chunk:gone', info: { status: 'removed', before: 1, after: 0 } },
      ],
    };
    const b = buildElkGraph(input);
    const keys = [...b.edgeSeeds.values()].map((s) => s.key);
    expect(keys).toContain('removed:chunk:src/api->chunk:src/lib');
    expect(keys.filter((k) => k.startsWith('removed:')).length).toBe(1);
  });
});

describe('ELK layout (real run in node)', () => {
  it('lays out nested containers with absolute coordinates', async () => {
    const input: LayoutInput = { graph: nested };
    const b = buildElkGraph(input);
    const res = (await new ELK().layout(b.elk)) as ElkNode;
    const lay = readLayout(res, input, b);
    expect(lay.width).toBeGreaterThan(0);
    expect(lay.height).toBeGreaterThan(0);
    const byId = new Map(lay.nodes.map((n) => [n.id, n]));
    const ui = byId.get('chunk:src/ui')!;
    const btn = byId.get('file:src/ui/Button.tsx')!;
    const sym = byId.get('sym:src/ui/Button.tsx#Button')!;
    expect(ui.container).toBe(true);
    expect(btn.container).toBe(true);
    expect(sym.container).toBe(false);
    // children inside their containers (absolute coords)
    expect(btn.x).toBeGreaterThanOrEqual(ui.x);
    expect(btn.y).toBeGreaterThanOrEqual(ui.y);
    expect(btn.x + btn.w).toBeLessThanOrEqual(ui.x + ui.w + 0.5);
    expect(sym.x).toBeGreaterThanOrEqual(btn.x);
    expect(sym.y + sym.h).toBeLessThanOrEqual(btn.y + btn.h + 0.5);
    // containers painted before leaves, outermost first
    const idxUi = lay.nodes.indexOf(ui);
    const idxBtn = lay.nodes.indexOf(btn);
    const idxSym = lay.nodes.indexOf(sym);
    expect(idxUi).toBeLessThan(idxBtn);
    expect(idxBtn).toBeLessThan(idxSym);
    expect(lay.edges.length).toBe(5);
    for (const e of lay.edges) {
      expect(e.points.length).toBeGreaterThanOrEqual(2);
      for (const p of e.points) {
        expect(Number.isFinite(p.x)).toBe(true);
        expect(Number.isFinite(p.y)).toBe(true);
      }
    }
  });

  it('handles ~150 visible nodes in reasonable time', async () => {
    const nodes: AggregateNode[] = [];
    const edges: AggregateEdge[] = [];
    for (let c = 0; c < 10; c++) {
      nodes.push(node(`chunk:c${c}`, { expanded: c < 6 }));
      if (c < 6) for (let f = 0; f < 22; f++) nodes.push(node(`file:c${c}/f${f}.ts`, { container: `chunk:c${c}` }));
    }
    const leafIds = nodes.filter((n) => !n.expanded).map((n) => n.id);
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const seen = new Set<string>();
    for (let i = 0; i < 420; i++) {
      const a = leafIds[Math.floor(rnd() * leafIds.length)];
      const b2 = leafIds[Math.floor(rnd() * leafIds.length)];
      if (a === b2 || seen.has(`${a}->${b2}`)) continue;
      seen.add(`${a}->${b2}`);
      edges.push(edge(a, b2, 1 + Math.floor(rnd() * 9)));
    }
    const graph: AggregateGraph = { root: 'project:.', nodes, edges };
    const input = { graph };
    const b = buildElkGraph(input);
    const t0 = Date.now();
    const res = (await new ELK().layout(b.elk)) as ElkNode;
    const ms = Date.now() - t0;
    const lay = readLayout(res, input, b);
    expect(lay.nodes.length).toBe(nodes.length);
    expect(lay.edges.length).toBe(edges.length);
    expect(ms).toBeLessThan(20000);
    // eslint-disable-next-line no-console
    console.log(`[layout] ${nodes.length} nodes / ${edges.length} edges in ${ms} ms (cold JIT)`);
  }, 60000);
});

describe('gridLayout fallback', () => {
  it('places every node and nests children inside containers', () => {
    const lay = gridLayout({ graph: nested });
    expect(lay.fallback).toBe(true);
    expect(lay.nodes.length).toBe(nested.nodes.length);
    const byId = new Map(lay.nodes.map((n) => [n.id, n]));
    const ui = byId.get('chunk:src/ui')!;
    const list = byId.get('file:src/ui/List.tsx')!;
    expect(list.x).toBeGreaterThanOrEqual(ui.x);
    expect(list.y).toBeGreaterThan(ui.y);
    expect(list.x + list.w).toBeLessThanOrEqual(ui.x + ui.w);
    expect(list.y + list.h).toBeLessThanOrEqual(ui.y + ui.h);
    expect(lay.edges.length).toBe(5);
  });
});

describe('geometry helpers', () => {
  it('clips to the box border', () => {
    const p = clipToBox({ x: 0, y: 0, w: 100, h: 20 }, { x: 1000, y: 10 });
    expect(p).toEqual({ x: 100, y: 10 });
  });
  it('builds an SVG path', () => {
    expect(pathFor([{ x: 0, y: 0 }, { x: 10.04, y: 5 }])).toBe('M0,0 L10,5');
    expect(pathFor([])).toBe('');
  });
  it('finds descendants via container links', () => {
    expect(descendantsInGraph(nested, 'chunk:src/ui').sort()).toEqual([
      'file:src/ui/Button.tsx',
      'file:src/ui/List.tsx',
      'sym:src/ui/Button.tsx#Button',
      'sym:src/ui/Button.tsx#useThing',
    ]);
  });
  it('fits content into the viewport', () => {
    const t = fitTransform(1000, 500, 524, 524);
    expect(t.k).toBeCloseTo(0.5, 5);
    expect(t.x).toBeCloseTo(12, 5);
    expect(t.y).toBeCloseTo((524 - 250) / 2, 5);
    expect(fitTransform(0, 0, 100, 100)).toEqual({ x: 0, y: 0, k: 1 });
  });
});

describe('arrowHead', () => {
  it('tips at the end point and shortens the line', () => {
    const ah = arrowHead([{ x: 0, y: 0 }, { x: 100, y: 0 }], 1)!;
    expect(ah.head.startsWith('M100,0')).toBe(true);
    const last = ah.line[ah.line.length - 1];
    expect(last.y).toBe(0);
    expect(last.x).toBeLessThan(100);
    expect(last.x).toBeGreaterThan(90);
  });

  it('scales with the stroke width', () => {
    const thin = arrowHead([{ x: 0, y: 0 }, { x: 0, y: 100 }], 1)!;
    const thick = arrowHead([{ x: 0, y: 0 }, { x: 0, y: 100 }], 5)!;
    const baseY = (h: string) => Number(h.split(' L')[1].split(',')[1]);
    expect(100 - baseY(thick.head)).toBeGreaterThan(100 - baseY(thin.head));
  });

  it('skips duplicate trailing points and rejects degenerate input', () => {
    const ah = arrowHead([{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 0, y: 50 }], 1)!;
    expect(ah.head.startsWith('M0,50')).toBe(true);
    expect(arrowHead([{ x: 1, y: 1 }], 1)).toBeNull();
    expect(arrowHead([{ x: 1, y: 1 }, { x: 1, y: 1 }], 1)).toBeNull();
  });
});
