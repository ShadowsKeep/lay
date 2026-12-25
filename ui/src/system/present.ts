/**
 * Pure presentation helpers for the System canvas: CSS classes, labels, tooltips, stroke widths.
 * Kept out of the components so tests can assert exactly what a node/edge renders as.
 */
import type { SystemModel } from '../../../src/system/types';
import { many } from '../util';
import { attrLine, linkStyleOf, maxSeverity, nodeStyleOf, type NodeFlag, type Severity, type ViewEdge, type ViewNode } from './graph';

/** Safe CSS class fragment for an open-ended kind string. */
export function cssIdent(s: string): string {
  const v = String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return v || 'x';
}

export interface VisualState {
  selected: boolean;
  /** Neighbour of the selection (or an end of the selected link). */
  neighbour: boolean;
  /** Something is selected and this is not part of it. */
  dimmed: boolean;
  /** Text filter is active (non-matching nodes fade). */
  textActive: boolean;
}

export const NO_STATE: VisualState = { selected: false, neighbour: false, dimmed: false, textActive: false };

/** Strongest check-flag severity and whether any flag is a map (user-map) failure. */
export function flagInfo(flags: readonly NodeFlag[]): { level?: Severity; map: boolean; isolated: boolean } {
  let level: Severity | undefined;
  let map = false;
  let isolated = false;
  for (const f of flags) {
    level = maxSeverity(level, f.severity);
    if (f.rule.startsWith('map/')) map = true;
    if (f.rule === 'system/isolated') isolated = true;
  }
  return { level, map, isolated };
}

export function nodeClass(vn: ViewNode, st: VisualState = NO_STATE): string {
  const c = ['sn', vn.container ? 'sn-cont' : 'sn-leaf', `snk-${cssIdent(vn.node.kind)}`];
  if (vn.collapsed) c.push('sn-collapsed');
  if (vn.issueLevel) c.push(`sn-iss-${vn.issueLevel}`);
  const fi = flagInfo(vn.flags);
  if (fi.level) c.push(`sn-flag-${fi.level}`);
  if (fi.map) c.push('sn-flag-map');
  if (fi.isolated) c.push('sn-isolated');
  if (st.textActive) c.push(vn.match ? 'sn-match' : 'sn-nomatch');
  if (st.selected) c.push('sn-sel');
  else if (st.neighbour) c.push('sn-nb');
  else if (st.dimmed) c.push('sn-dim');
  return c.join(' ');
}

export function edgeClass(ve: ViewEdge, st: VisualState = NO_STATE): string {
  const c = ['se', `sek-${cssIdent(ve.kind)}`];
  if (ve.inferred) c.push('se-inferred');
  if (ve.intended) c.push('se-intended');
  if (ve.status === 'missing') c.push('se-missing');
  if (ve.status === 'confirmed') c.push('se-confirmed');
  if (ve.lifted) c.push('se-lifted');
  if (st.selected) c.push('se-sel');
  else if (st.neighbour) c.push('se-nb');
  else if (st.dimmed) c.push('se-dim');
  return c.join(' ');
}

/** Stroke width grows gently with the number of underlying links. */
export function edgeStrokeWidth(ve: ViewEdge): number {
  const n = Math.max(1, ve.links.length);
  return Math.round((1 + Math.log2(n) * 0.35) * 10) / 10;
}

/** Hover label for a drawn edge, in the words of the key: "http ×3 · worked out". */
export function edgeLabel(ve: ViewEdge, styles?: SystemModel['styles']): string {
  const parts = [linkStyleOf(styles, ve.kind).label + (ve.links.length > 1 ? ` ×${ve.links.length}` : '')];
  if (ve.inferred) parts.push('worked out');
  if (ve.status === 'missing') parts.push('in your map, not found');
  else if (ve.status === 'confirmed') parts.push('in your map, found');
  else if (ve.intended) parts.push('in your map');
  if (ve.lifted) parts.push('inside a closed box');
  return parts.join(' · ');
}

export function edgeTooltip(ve: ViewEdge, names: (id: string) => string, styles?: SystemModel['styles']): string {
  const lines = [`${names(ve.from)} → ${names(ve.to)}`, edgeLabel(ve, styles)];
  const ev = ve.links.reduce((a, l) => a + (l.evidence?.length ?? 0), 0);
  lines.push(`${many(ve.links.length, 'link')} · ${many(ev, 'place')} in the code`);
  return lines.join('\n');
}

export function nodeTooltip(vn: ViewNode, styles?: SystemModel['styles']): string {
  const st = nodeStyleOf(styles, vn.node.kind);
  const lines = [`${st.label} ${vn.node.name}`, vn.id];
  const a = attrLine(vn.node);
  if (a) lines.push(a);
  if (vn.node.file) lines.push(`${vn.node.file}${vn.node.line ? `:${vn.node.line}` : ''}`);
  lines.push(`pack ${vn.node.pack}`);
  if (vn.collapsed) lines.push(`${vn.hiddenCount} inside (double-click to expand)`);
  else if (vn.container) lines.push('double-click to collapse');
  if (vn.issueCount) lines.push(many(vn.issueCount, 'problem'));
  const seen = new Set<string>();
  for (const f of vn.flags) {
    const t = `${f.severity === 'error' ? '✗' : '!'} ${f.message}`;
    if (!seen.has(t)) {
      seen.add(t);
      lines.push(t);
    }
    if (seen.size >= 6) break;
  }
  return lines.join('\n');
}

/** Short corner marker text for a node's strongest finding (issue count or flag). */
export function nodeMarker(vn: ViewNode): { text: string; level: Severity; title: string } | null {
  const fi = flagInfo(vn.flags);
  if (vn.issueCount > 0) {
    const level = maxSeverity(vn.issueLevel, fi.level === 'error' ? 'error' : undefined) ?? 'info';
    return { text: String(vn.issueCount), level, title: many(vn.issueCount, 'problem') };
  }
  if (fi.level === 'error') return { text: '✗', level: 'error', title: vn.flags.find((f) => f.severity === 'error')?.message ?? 'check failed' };
  if (fi.isolated) return { text: '!', level: 'warn', title: 'no connections' };
  if (fi.level) return { text: '!', level: fi.level, title: vn.flags[0]?.message ?? '' };
  return null;
}
