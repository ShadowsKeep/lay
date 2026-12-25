import { describe, expect, it } from 'vitest';
import { IDS, twentyModel } from './fixture';
import { buildIndex, buildViewGraph, emptyFilters } from './graph';
import { NO_STATE, cssIdent, edgeClass, edgeLabel, edgeStrokeWidth, edgeTooltip, nodeClass, nodeMarker, nodeTooltip } from './present';
import { runChecks } from './checks';

const m = twentyModel();
const idx = buildIndex(m);
const report = runChecks(m, idx);
const v = buildViewGraph(m, idx, { filters: emptyFilters(), collapsed: new Set(), flags: report.nodeFlags });
const node = (id: string) => v.nodes.find((n) => n.id === id)!;
const edge = (kind: string, intended = false) => v.edges.find((e) => e.kind === kind && e.intended === intended)!;

describe('edges', () => {
  it('classes and labels tell inferred, map, missing and confirmed apart', () => {
    expect(edgeClass(edge('webhook'))).toBe('se sek-webhook se-inferred');
    expect(edgeClass(edge('depends-on'))).toBe('se sek-depends-on');
    expect(edgeClass(edge('http', true))).toBe('se sek-http se-intended se-missing');
    expect(edgeClass(edge('connects', true))).toBe('se sek-connects se-intended se-confirmed');
    expect(edgeLabel(edge('webhook'), m.styles)).toBe('webhook · worked out');
    expect(edgeLabel(edge('http', true), m.styles)).toBe('http · in your map, not found');
    expect(edgeLabel(edge('connects', true))).toBe('connects · in your map, found');
    expect(edgeClass(edge('webhook'), { ...NO_STATE, dimmed: true })).toContain('se-dim');
  });

  it('tooltips name both ends and count evidence', () => {
    const t = edgeTooltip(edge('writes'), (id) => idx.byId.get(id)!.name, m.styles);
    expect(t).toContain('intake-shippo → shipment');
    expect(t).toContain('1 link · 2 places in the code');
    expect(edgeStrokeWidth(edge('writes'))).toBe(1);
  });
});

describe('nodes', () => {
  it('classes carry kind, issues, failures and state', () => {
    expect(nodeClass(node(IDS.F_HOURLY))).toBe('sn sn-leaf snk-function sn-iss-error');
    expect(nodeClass(node(IDS.STRIPE))).toContain('sn-flag-map');
    expect(nodeClass(node(IDS.APP), { ...NO_STATE, selected: true })).toContain('sn-sel');
    expect(nodeClass(node(IDS.PG), { ...NO_STATE, textActive: true })).toContain('sn-nomatch');
    expect(cssIdent('Custom Kind/1')).toBe('custom-kind-1');
  });

  it('marker shows the issue count, else a failed check', () => {
    expect(nodeMarker(node(IDS.F_HOURLY))).toMatchObject({ text: '1', level: 'error' });
    expect(nodeMarker(node(IDS.STRIPE))).toMatchObject({ text: '✗', level: 'error' });
    expect(nodeMarker(node(IDS.PG))).toBeNull();
    expect(nodeTooltip(node(IDS.F_INTAKE), m.styles)).toContain('POST /acme/intake/shippo');
  });
});
