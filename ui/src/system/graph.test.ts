import { describe, expect, it } from 'vitest';
import { IDS, bigModel, ev, link, model, twentyModel } from './fixture';
import {
  ancestorsOf,
  attrLine,
  attrLines,
  buildIndex,
  buildViewGraph,
  crossingLinks,
  defaultCollapsed,
  emptyFilters,
  groupByKind,
  groupIssues,
  highlightFor,
  linkStyleOf,
  localNodeDetail,
  matchesText,
  neighbours,
  nodeStyleOf,
  pathOf,
  resolveSelection,
  revealIn,
  selectionString,
  unhide,
  visibleLeafCount,
  type SysFilters,
  type ViewOptions,
} from './graph';
import { runChecks } from './checks';

const M = twentyModel();
const IDX = buildIndex(M);

function view(filters: Partial<SysFilters> = {}, collapsed: Iterable<string> = [], flags?: ViewOptions['flags']) {
  return buildViewGraph(M, IDX, { filters: { ...emptyFilters(), ...filters }, collapsed: new Set(collapsed), flags });
}

const ids = (v: ReturnType<typeof view>) => v.nodes.map((n) => n.id).sort();

describe('buildIndex', () => {
  it('builds the parent tree with sorted roots and children', () => {
    expect(IDX.parent.get(IDS.F_INTAKE)).toBe(IDS.APP);
    expect(IDX.children.get(IDS.APP)).toEqual([IDS.F_HOURLY, IDS.F_INTAKE, IDS.OBJ].sort());
    expect(ancestorsOf(IDX, IDS.F_INTAKE)).toEqual([IDS.APP, IDS.SRV, IDS.RT]);
    expect(IDX.roots).toContain(IDS.RT);
    expect(IDX.roots).not.toContain(IDS.APP);
    expect(IDX.depth.get(IDS.F_INTAKE)).toBe(3);
  });

  it('breaks parent cycles and keeps nodes hanging below them reachable', () => {
    const m = model({
      nodes: [
        { id: 'a', kind: 'app', name: 'a', pack: 'x', parent: 'b' },
        { id: 'b', kind: 'app', name: 'b', pack: 'x', parent: 'a' },
        { id: 'c', kind: 'app', name: 'c', pack: 'x', parent: 'a' },
        { id: 'd', kind: 'app', name: 'd', pack: 'x', parent: 'd' },
        { id: 'e', kind: 'app', name: 'e', pack: 'x', parent: 'nope' },
      ],
    });
    const idx = buildIndex(m);
    expect(idx.parent.get('a')).toBeUndefined();
    expect(idx.parent.get('b')).toBeUndefined();
    expect(idx.parent.get('c')).toBe('a');
    expect(idx.parent.get('d')).toBeUndefined();
    expect(idx.parent.get('e')).toBeUndefined();
    const v = buildViewGraph(m, idx, { filters: emptyFilters(), collapsed: new Set() });
    expect(v.nodes.map((n) => n.id).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('buildViewGraph', () => {
  it('nests expanded nodes and draws links between them', () => {
    const v = view();
    expect(v.nodes).toHaveLength(M.nodes.length);
    const app = v.nodes.find((n) => n.id === IDS.APP)!;
    expect(app.container).toBe(true);
    expect(app.collapsed).toBe(false);
    // parent is listed before its children
    expect(v.nodes.findIndex((n) => n.id === IDS.APP)).toBeLessThan(v.nodes.findIndex((n) => n.id === IDS.F_INTAKE));
    expect(v.edges.some((e) => e.from === IDS.F_INTAKE && e.to === IDS.OBJ && e.kind === 'writes')).toBe(true);
  });

  it('never draws a parent -> child link as an edge', () => {
    const v = view();
    expect(v.edges.some((e) => e.from === IDS.APP && e.to === IDS.F_INTAKE)).toBe(false);
    expect(v.nested.map((l) => l.id)).toContain(`defines|${IDS.APP}|${IDS.F_INTAKE}`);
  });

  it('lifts links onto a collapsed ancestor and merges parallel ones', () => {
    const v = view({}, [IDS.APP]);
    expect(ids(v)).not.toContain(IDS.F_INTAKE);
    const app = v.nodes.find((n) => n.id === IDS.APP)!;
    expect(app.collapsed).toBe(true);
    expect(app.hiddenCount).toBe(3);
    expect(app.issueCount).toBe(2);
    expect(app.issueLevel).toBe('error');
    const out = v.edges.find((e) => e.from === IDS.APP && e.to === IDS.SHIPPO && e.kind === 'http')!;
    expect(out.lifted).toBe(true);
    // writes app -> object inside the same app is internal now
    expect(v.edges.some((e) => e.kind === 'writes')).toBe(false);
    expect(v.rep.get(IDS.F_INTAKE)).toBe(IDS.APP);
  });

  it('keeps user-map links separate and carries their status', () => {
    const v = view();
    const confirmed = v.edges.find((e) => e.intended && e.kind === 'connects')!;
    expect(confirmed.status).toBe('confirmed');
    const missing = v.edges.find((e) => e.intended && e.kind === 'http')!;
    expect(missing.status).toBe('missing');
    // the compose depends-on edge between the same pair is its own edge
    expect(v.edges.filter((e) => e.from === IDS.SRV && e.to === IDS.PG)).toHaveLength(2);
  });

  it('applies pack, kind and confidence filters', () => {
    expect(ids(view({ packsOff: new Set(['compose']) }))).not.toContain(IDS.SRV);
    // children of a filtered-out node move up to the next shown ancestor
    const v = view({ nodeKindsOff: new Set(['service']) });
    expect(v.nodes.find((n) => n.id === IDS.APP)!.parent).toBe(IDS.RT);
    expect(view({ linkKindsOff: new Set(['http']) }).edges.some((e) => e.kind === 'http')).toBe(false);
    expect(view().edges.some((e) => e.kind === 'webhook')).toBe(true);
    expect(view({ hideInferred: true }).edges.some((e) => e.kind === 'webhook')).toBe(false);
  });

  it('marks text matches, including inside collapsed containers', () => {
    const v = view({ text: 'intake' }, [IDS.APP]);
    expect(v.matches).toEqual([IDS.F_INTAKE]);
    expect(v.nodes.find((n) => n.id === IDS.APP)!.match).toBe(true);
    expect(v.nodes.find((n) => n.id === IDS.PG)!.match).toBe(false);
  });

  it('finds what a part is called, not what stands in its file name, kind or details', () => {
    const intake = IDX.byId.get(IDS.F_INTAKE)!;
    expect(matchesText(intake, 'INTAKE')).toBe(true);
    expect(matchesText(intake, 'function')).toBe(false);
    expect(matchesText(intake, intake.file!)).toBe(false);
    expect(matchesText(intake, '/acme/intake/shippo')).toBe(false);
    expect(matchesText(intake, ' ')).toBe(false);
  });

  it('writes what a pack stored as data in words, one line for each', () => {
    expect(attrLines('POST /x')).toEqual(['POST /x']);
    expect(attrLines(['a', 'b'])).toEqual(['a, b']);
    expect(attrLines(['{"line":7,"op":"create","fields":["a","b"]}', '{"line":9}'])).toEqual(['line: 7 · op: create · fields: a, b', 'line: 9']);
    expect(attrLines('{not data')).toEqual(['{not data']);
    expect(attrLines(undefined)).toEqual(['']);
  });

  it('"only issues" keeps issue / failed nodes and their ancestors', () => {
    const report = runChecks(M, IDX);
    const v = view({ onlyIssues: true }, [], report.nodeFlags);
    expect(ids(v)).toContain(IDS.F_HOURLY);
    expect(ids(v)).toContain(IDS.RT); // ancestor
    expect(ids(v)).toContain(IDS.STRIPE); // end of the missing map link
    expect(ids(v)).not.toContain(IDS.PG);
  });

  it('"only issues" ignores info-level flags such as isolated nodes', () => {
    const m = model({
      nodes: [
        { id: 'a', kind: 'service', name: 'a', pack: 'x' },
        { id: 'b', kind: 'service', name: 'b', pack: 'x' },
        { id: 'lonely', kind: 'service', name: 'lonely', pack: 'x' },
      ],
      links: [link('http', 'a', 'b', 'x', [ev('a.ts', 1, 'fetch(b)')])],
    });
    const idx = buildIndex(m);
    const report = runChecks(m, idx);
    expect(report.nodeFlags.get('lonely')?.[0].rule).toBe('system/isolated');
    const v = buildViewGraph(m, idx, { filters: { ...emptyFilters(), onlyIssues: true }, collapsed: new Set(), flags: report.nodeFlags });
    expect(v.nodes).toHaveLength(0);
  });

  it('is deterministic regardless of input order', () => {
    const shuffled = { ...M, nodes: [...M.nodes].reverse(), links: [...M.links].reverse() };
    const a = view();
    const b = buildViewGraph(shuffled, buildIndex(shuffled), { filters: emptyFilters(), collapsed: new Set() });
    expect(b).toEqual(a);
  });
});

describe('default collapse', () => {
  it('leaves a small system fully open', () => {
    expect(defaultCollapsed(IDX).size).toBe(0);
  });

  it('collapses inner containers but never the top level when there are many leaves', () => {
    const idx = buildIndex(bigModel(6, 14));
    expect(visibleLeafCount(idx, new Set())).toBe(84);
    const c = defaultCollapsed(idx);
    expect(c.has('x:system:rt')).toBe(false);
    expect(c.has('x:app:a0')).toBe(true);
    expect(visibleLeafCount(idx, c)).toBeLessThanOrEqual(60);
  });

  it('collapses functions before apps', () => {
    const base = bigModel(3, 30);
    const fn = 'x:function:a0/f00';
    for (const r of [1, 2, 3]) base.nodes.push({ id: `${fn}/route${r}`, kind: 'endpoint', name: `route${r}`, pack: 'x', parent: fn });
    // 92 leaves; closing the one function container is enough to fit in 90.
    const c = defaultCollapsed(buildIndex(base), 90);
    expect([...c]).toEqual([fn]);
  });

  it('revealIn opens every ancestor', () => {
    const c = new Set([IDS.RT, IDS.APP, IDS.SRV, IDS.PG]);
    expect([...revealIn(IDX, c, IDS.F_INTAKE)]).toEqual([IDS.PG]);
  });
});

describe('selection', () => {
  it('resolves node ids and link ids', () => {
    expect(resolveSelection(IDX, IDS.APP)).toEqual({ type: 'node', id: IDS.APP });
    const lid = `writes|${IDS.F_INTAKE}|${IDS.OBJ}`;
    expect(resolveSelection(IDX, lid)).toEqual({ type: 'link', id: lid });
    expect(resolveSelection(IDX, 'nope')).toBeUndefined();
    expect(resolveSelection(IDX, undefined)).toBeUndefined();
    expect(selectionString({ type: 'edge', key: 'k' })).toBeUndefined();
    expect(selectionString({ type: 'node', id: IDS.APP })).toBe(IDS.APP);
  });

  it('highlights neighbours of a node, a container and a link', () => {
    const v = view();
    const n = neighbours(v, IDS.F_INTAKE);
    expect([...n.nodes].sort()).toEqual([IDS.SHIPPO, IDS.OBJ].sort());
    // an open container stands for everything inside it
    const app = neighbours(v, IDS.APP);
    expect(app.nodes.has(IDS.SHIPPO)).toBe(true);
    expect(app.nodes.has(IDS.STRIPE)).toBe(true);
    expect(app.nodes.has(IDS.APP)).toBe(false);

    const h = highlightFor(v, IDX, { type: 'link', id: `writes|${IDS.F_INTAKE}|${IDS.OBJ}` })!;
    expect(h.neighbours).toEqual(new Set([IDS.F_INTAKE, IDS.OBJ]));
    expect(h.edges.size).toBe(1);
  });

  it('highlights the collapsed container when the selected node is hidden', () => {
    const v = view({}, [IDS.APP]);
    expect(highlightFor(v, IDX, { type: 'node', id: IDS.F_INTAKE })!.selected).toEqual(new Set([IDS.APP]));
  });

  it('dims nothing when the selection is filtered out', () => {
    const v = view({ packsOff: new Set(['compose']) });
    expect(highlightFor(v, IDX, { type: 'node', id: IDS.PG })).toBeUndefined();
  });

  it('unhide relaxes only the filters that hide the target', () => {
    const report = runChecks(M, IDX);
    const f: SysFilters = { ...emptyFilters(), packsOff: new Set(['compose', 'http']), nodeKindsOff: new Set(['datastore']), onlyIssues: true };
    const next = unhide(IDX, f, IDS.PG, report.nodeFlags);
    expect(next.packsOff).toEqual(new Set(['http']));
    expect(next.nodeKindsOff.size).toBe(0);
    expect(next.onlyIssues).toBe(false);
    const same = emptyFilters();
    expect(unhide(IDX, same, IDS.PG, report.nodeFlags)).toBe(same);
  });
});

describe('detail and display helpers', () => {
  it('localNodeDetail has the /api/system/node shape', () => {
    const d = localNodeDetail(M, IDS.APP, IDX)!;
    expect(d.ancestors.map((a) => a.id)).toEqual([IDS.SRV, IDS.RT]);
    expect(d.children).toHaveLength(3);
    expect(d.outgoing.map((o) => o.other.id).sort()).toEqual([IDS.F_INTAKE, IDS.STRIPE].sort());
    expect(d.incoming).toHaveLength(0);
    expect(d.issues).toHaveLength(2); // descendants' issues
    expect(localNodeDetail(M, 'nope', IDX)).toBeUndefined();
  });

  it('lists links that leave a container through its children', () => {
    const c = crossingLinks(IDX, IDS.APP);
    expect(c.map((x) => x.link.kind).sort()).toEqual(['http', 'triggers', 'webhook']);
    expect(c.find((x) => x.link.kind === 'triggers')!.out).toBe(false);
  });

  it('groups links by kind and issues by kind, errors first', () => {
    const d = localNodeDetail(M, IDS.F_INTAKE, IDX)!;
    expect(groupByKind(d.outgoing).map((g) => g.kind)).toEqual(['http', 'writes']);
    expect(groupIssues(M.issues).map((g) => [g.kind, g.count, g.severity])).toEqual([
      ['twenty/unknown-object', 1, 'error'],
      ['env/undeclared', 1, 'warn'],
    ]);
  });

  it('writes the attr line', () => {
    const byId = (id: string) => IDX.byId.get(id)!;
    expect(attrLine(byId(IDS.F_INTAKE))).toBe('POST /acme/intake/shippo');
    expect(attrLine(byId(IDS.CRON))).toBe('cron 0 * * * *');
    expect(attrLine(byId(IDS.PG))).toBe('postgres:17');
    expect(attrLine({ id: 'e', kind: 'endpoint', name: 'e', pack: 'x', attrs: { method: 'get', servedPath: '/s/x' } })).toBe('GET /s/x');
    expect(attrLine({ id: 'f', kind: 'function', name: 'f', pack: 'x', attrs: { universalIdentifier: 'abc' } })).toBe('');
    expect(attrLine({ id: 'h', kind: 'external', name: 'h', pack: 'x', attrs: { host: ['a.com', 'b.com'] } })).toBe('a.com, b.com');
  });

  it('falls back to default styles and uses pack styles when given', () => {
    expect(nodeStyleOf(M.styles, 'function')).toMatchObject({ glyph: 'fn', color: '#c9a26b' });
    expect(nodeStyleOf(undefined, 'datastore').glyph).toBe('db');
    expect(nodeStyleOf(undefined, 'custom-thing').glyph).toBe('cust');
    expect(linkStyleOf(undefined, 'writes').color).toBe('var(--mutual)');
    expect(linkStyleOf(undefined, 'something').color).toBe('var(--rk-mixed)');
  });
});

describe('pathOf', () => {
  // start -> fn -> bill -> reader, writer; fn -> log -> writer; reader -> out
  const LINES = ['start>fn', 'fn>bill', 'bill>reader', 'bill>writer', 'fn>log', 'log>writer', 'reader>out'];
  const edges = LINES.map((key) => ({ key, from: key.split('>')[0], to: key.split('>')[1] }));
  const drawing = (lines = edges) => ({ nodes: [...new Set([...lines.flatMap((e) => [e.from, e.to]), 'alone'])].map((id) => ({ id })), edges: lines }) as unknown as Parameters<typeof pathOf>[0];
  const path = (id: string, lines = edges) => {
    const h = pathOf(drawing(lines), id);
    return h && { box: [...h.selected], boxes: [...h.neighbours].sort(), lines: [...h.near].sort(), before: h.before, after: h.after };
  };

  it('is everything that leads to a box and everything that it leads to', () => {
    expect(path('bill')).toEqual({ box: ['bill'], boxes: ['fn', 'out', 'reader', 'start', 'writer'], lines: ['bill>reader', 'bill>writer', 'fn>bill', 'reader>out', 'start>fn'], before: 2, after: 3 });
  });

  it('never turns round: what else comes out of a box before it stays dark', () => {
    expect(path('reader')).toEqual({ box: ['reader'], boxes: ['bill', 'fn', 'out', 'start'], lines: ['bill>reader', 'fn>bill', 'reader>out', 'start>fn'], before: 3, after: 1 });
    expect(path('start')!.lines).toEqual([...LINES].sort());
  });

  it('comes to an end in a circle', () => {
    expect(path('bill', [...edges, { key: 'out>fn', from: 'out', to: 'fn' }])!.lines).toEqual([...LINES, 'out>fn'].sort());
  });

  it('is the box alone when it has no lines, and nothing when it is not drawn', () => {
    expect(path('alone')).toEqual({ box: ['alone'], boxes: [], lines: [], before: 0, after: 0 });
    expect(path('gone')).toBeUndefined();
  });
});
