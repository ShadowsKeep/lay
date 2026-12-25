import { describe, expect, it } from 'vitest';
import { IDS, mapWithoutConnections, noLinksModel, twentyModel } from './fixture';
import type { SystemModel } from '../../../src/system/types';
import { formatReport, runChecks, unlinkedNodes } from './checks';

describe('runChecks', () => {
  it('passes confirmed map links and fails missing ones', () => {
    const r = runChecks(twentyModel());
    expect(r.map).toMatchObject({ present: true, intended: 2, confirmed: 1, missing: 1, unverified: 0, files: ['lay.ts'] });
    expect(r.verdict).toBe('fail');
    expect(r.items[0]).toMatchObject({ rule: 'map/link', outcome: 'fail' });
    expect(r.nodeFlags.get(IDS.STRIPE)?.[0].severity).toBe('error');
    expect(formatReport(r)).toContain('FAIL:');
  });

  it('fails a map that declares no connections', () => {
    const r = runChecks(mapWithoutConnections());
    expect(r.verdict).toBe('fail');
    expect(r.items.some((i) => i.rule === 'map/no-connections')).toBe(true);
    expect(r.nodeFlags.get('map:service:billing')?.length).toBeGreaterThan(0);
  });

  it('fails a system with nodes and no links', () => {
    const r = runChecks(noLinksModel());
    expect(r.items.map((i) => i.rule)).toContain('system/no-connections');
    expect(r.verdict).toBe('fail');
    expect(unlinkedNodes(noLinksModel()).length).toBe(noLinksModel().nodes.length);
  });

  it('counts in plain words', () => {
    for (const m of [twentyModel(), mapWithoutConnections(), noLinksModel()]) expect(formatReport(runChecks(m))).not.toMatch(/\(s\)|\bnodes?\b|user map/);
  });

  it('a project without a lay.ts has no map, also when the map pack was asked and did not apply', () => {
    const m = twentyModel();
    m.links = m.links.filter((l) => l.pack !== 'map');
    m.packs = [...m.packs.filter((p) => p.name !== 'map'), { name: 'map', source: 'builtin', applied: false, reason: 'no lay.ts', nodes: 0, links: 0, issues: 0 }];
    expect(runChecks(m).map.present).toBe(false);
    expect(formatReport(runChecks(m))).toContain('no lay.ts');
  });
});

describe('runChecks with the map pack\'s stored results', () => {
  const model = (): SystemModel => {
    const m = twentyModel();
    m.nodes.push({
      id: 'map:file:lay.ts',
      kind: 'config',
      name: 'lay.ts',
      pack: 'map',
      file: 'lay.ts',
      attrs: {
        results: [
          JSON.stringify({ line: 3, label: 'api -> db (depends-on)', status: 'pass' }),
          JSON.stringify({ line: 4, label: 'api -> Shippo (http)', status: 'fail', message: 'Unknown node "Shippo"' }),
        ],
      },
    });
    // the code line that satisfies a declared link is evidence on it too
    for (const l of m.links) if (l.attrs?.intended) l.evidence.push({ file: 'src/code.ts', line: 1, col: 1, text: 'x' });
    return m;
  };

  it('lists every assertion, so a failure without a link (unknown name, broken flow) is not lost', () => {
    const r = runChecks(model());
    expect(r.items.filter((i) => i.rule === 'map/assertion').map((i) => [i.outcome, i.title])).toEqual([
      ['fail', 'api -> Shippo (http)'],
      ['pass', 'api -> db (depends-on)'],
    ]);
    expect(r.items.some((i) => i.rule === 'map/link')).toBe(false);
    expect(r.items.some((i) => i.rule === 'map/unconnected-node' && i.node === 'map:file:lay.ts')).toBe(false);
    expect(r.map).toMatchObject({ intended: 2, confirmed: 1, missing: 1, assertions: true, files: ['lay.ts'] });
    expect(formatReport(r)).toContain('lay.ts: 2 checks: 1 passed, 1 failed\n');
    expect(r.verdict).toBe('fail');
  });

  it('shows the map pack warnings without counting them as assertions', () => {
    const m = model();
    const node = m.nodes.find((n) => n.id === 'map:file:lay.ts')!;
    (node.attrs!.results as string[]).push(JSON.stringify({ line: 1, label: 'not declared: api -> cache (depends-on)', status: 'warn', message: 'not in the strict map' }));
    const r = runChecks(m);
    expect(r.items.filter((i) => i.rule === 'map/warning').map((i) => [i.outcome, i.title])).toEqual([['warn', 'not declared: api -> cache (depends-on)']]);
    expect(r.map).toMatchObject({ intended: 2, confirmed: 1, missing: 1, unverified: 0 });
  });
});
