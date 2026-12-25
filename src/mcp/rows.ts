/**
 * The lines the MCP tools answer with. The fields that lead a row are in a fixed order; the rest are
 * labelled. Everything taken from the scanned code goes through `field`.
 */
import type { Entity } from '../model/types.js';
import type { GoneRow, Report, ReportRow } from '../security/types.js';
import type { TouchedCode } from '../system/touches.js';
import type { SystemLink, SystemNode } from '../system/types.js';
import { type Row, field, row } from './shape.js';

const LINK_ATTRS = ['method', 'path', 'event', 'schedule', 'env', 'port', 'protocol', 'status'];
/** Places a link row shows; "sites=N" says when there are more. */
const SITES = 2;
const NAME = 120;
/** GHSA, CVE and other numbers a row shows. */
const NUMBERS = 6;

const at = (file: string, line: number): string => `${file}:${line}`;

/** Whether an id spells the name out, so the row does not say it again. */
function spells(ref: string, name: string): boolean {
  return ref.slice(ref.indexOf(':') + 1) === name || ['#', '.', '/', ':'].some((mark) => ref.endsWith(mark + name));
}

const holds = (ref: string, file: string): boolean => ref.slice(ref.indexOf(':') + 1).split('#')[0] === file;

const lines = (start: number | undefined, end: number | undefined): string | false =>
  start !== undefined && (end !== undefined && end !== start ? `L${start}-${end}` : `L${start}`);

function named(ref: string, name: string, file: string | undefined): [string | false, string | false] {
  return [!spells(ref, name) && `name=${field(name, NAME)}`, !!file && !holds(ref, file) && `file=${field(file)}`];
}

export function entityRow(e: Entity, lead?: string): Row {
  return row(lead, e.kind, field(e.id), lines(e.range?.start.line, e.range?.end.line), ...named(e.id, e.name, e.file));
}

export function nodeRow(n: SystemNode, lead?: string): Row {
  return row(lead, field(n.kind), field(n.id), lines(n.line, undefined), ...named(n.id, n.name, n.file));
}

/**
 * One related symbol or file. The line of the use is bare when it is in the obvious file: the caller's own
 * for "in", the target's for "out". Elsewhere, as two steps out often is, the path comes with it.
 */
export function codeRow(c: TouchedCode, targetFile: string | undefined, depth: boolean): Row {
  const e = c.entity;
  const obvious = c.direction === 'in' ? e?.file : targetFile;
  return row(
    c.direction,
    c.kinds.join(','),
    e?.kind,
    field(c.other),
    lines(e?.range?.start.line, e?.range?.end.line),
    ...(e ? named(e.id, e.name, e.file) : []),
    depth && `depth=${c.level}`,
    c.site && `at ${c.site.file === obvious ? c.site.line : field(at(c.site.file, c.site.line))}`,
  );
}

/** Name and version are fields of their own: "pkg@1.0.0-rc.dev" would be taken for an e-mail address. */
export function findingRow(group: string, r: ReportRow): Row {
  return row(
    group,
    field(r.severity),
    field(r.package),
    field(r.version),
    r.badge ?? false,
    `fix=${r.fix ? field(r.fix.version) : 'none'}`,
    r.fix?.major && 'major',
    `ids=${field(r.numbers.slice(0, NUMBERS).join(','))}`,
    r.numbers.length > NUMBERS && `numbers=${r.numbers.length}`,
    group !== 'dev' && r.dev && 'dev',
    r.ids[0]?.title !== '' && `title=${field(r.ids[0]!.title, 200)}`,
    ...r.sites.slice(0, SITES).map((s) => `at ${field(at(s.file, s.line))}`),
    r.sites.length > SITES && `sites=${r.sites.length}`,
  );
}

export const snoozedRow = ({ row: r, text }: Report['snoozed']['rows'][number]): Row => row(field(r.severity), field(r.package), field(r.version), field(text, 200));

export const goneRow = (g: GoneRow): Row => row(field(g.package), field(g.versions.slice(0, NUMBERS).join(',')), field(g.text, 200), `ids=${field(g.numbers.slice(0, NUMBERS).join(','))}`);

export function linkRow(link: SystemLink, ...lead: string[]): Row {
  return row(
    ...lead,
    field(link.kind),
    field(link.from),
    field(link.to),
    link.confidence,
    ...link.evidence.slice(0, SITES).map((e) => `at ${field(at(e.file, e.line))}`),
    link.evidence.length > SITES && `sites=${link.evidence.length}`,
    ...LINK_ATTRS.map((k) => link.attrs?.[k] !== undefined && `${k}=${field(String(link.attrs[k]))}`),
  );
}
