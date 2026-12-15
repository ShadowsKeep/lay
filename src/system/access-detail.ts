/**
 * What one code site does to a record object: stored on `reads` / `writes` links as the `detail`
 * attribute (a list of JSON strings, one per site), so it travels with the saved scan and merges like
 * any other link attribute. Shared by the packs that write it and the workbench that shows it.
 */
import type { AttrValue } from './types.js';

export type AccessOp = 'find' | 'create' | 'update' | 'upsert' | 'delete';

export interface AccessDetail {
  file: string;
  line: number;
  op?: AccessOp;
  /** Fields selected (reads) or written (writes), sorted. Absent when the code does not name them. */
  fields?: string[];
  /** Fields used in the filter, sorted. */
  where?: string[];
  /** Written field to the value the code states. Fields without a static value are not listed. */
  set?: Record<string, string>;
  /** Some fields are decided at run time (spread data, computed keys). */
  dynamic?: true;
  /** The nearest comment in the source; never invented. */
  why?: string;
  /** The helpers the function went through to reach this site, outermost first. */
  via?: string[];
}

export const DETAIL_ATTR = 'detail';

const OPS: ReadonlySet<string> = new Set(['find', 'create', 'update', 'upsert', 'delete']);
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (xs: readonly string[]): string[] => Array.from(new Set(xs)).sort(compare);

/** One site as a JSON string with a fixed key order and sorted lists, so equal sites merge. */
export function encodeDetail(d: AccessDetail): string {
  const out: Record<string, unknown> = { file: d.file, line: d.line };
  if (d.op) out.op = d.op;
  if (d.fields?.length) out.fields = sorted(d.fields);
  if (d.where?.length) out.where = sorted(d.where);
  if (d.set && Object.keys(d.set).length) out.set = Object.fromEntries(Object.keys(d.set).sort(compare).map((k) => [k, d.set![k]]));
  if (d.dynamic) out.dynamic = true;
  if (d.why) out.why = d.why;
  if (d.via?.length) out.via = [...d.via];
  return JSON.stringify(out);
}

const strings = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every((x) => typeof x === 'string') && v.length ? (v as string[]) : undefined);

function parse(text: string): AccessDetail | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.file !== 'string' || typeof r.line !== 'number') return undefined;
  const d: AccessDetail = { file: r.file, line: r.line };
  if (typeof r.op === 'string' && OPS.has(r.op)) d.op = r.op as AccessOp;
  const fields = strings(r.fields);
  if (fields) d.fields = fields;
  const where = strings(r.where);
  if (where) d.where = where;
  if (r.set && typeof r.set === 'object' && !Array.isArray(r.set)) {
    const entries = Object.entries(r.set as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string');
    if (entries.length) d.set = Object.fromEntries(entries);
  }
  if (r.dynamic === true) d.dynamic = true;
  if (typeof r.why === 'string' && r.why) d.why = r.why;
  const via = strings(r.via);
  if (via) d.via = via;
  return d;
}

/** The sites recorded on a link's attributes, ordered by file and line. Entries that do not parse are skipped. */
export function detailOf(attrs: Record<string, AttrValue> | undefined): AccessDetail[] {
  const raw = attrs?.[DETAIL_ATTR];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const out: AccessDetail[] = [];
  for (const text of list) {
    const d = parse(text);
    if (d) out.push(d);
  }
  return out.sort((a, b) => compare(a.file, b.file) || a.line - b.line || compare(encodeDetail(a), encodeDetail(b)));
}
