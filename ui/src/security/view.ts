/** The report as the lists and pages of Security show it. Its words, numbers and order are the server's: nothing is sorted, counted or worded here. Pure. */
import type { GoneRow, Report, ReportRow, Severity } from '../../../src/security/types';

/** The report names its groups in capitals, for a terminal. */
export const inSentence = (title: string): string => title.charAt(0) + title.slice(1).toLowerCase();

/** What the server says goes on after "lay: " in a terminal. On the page it stands alone. A file or an address at its start keeps its name. */
export const sentence = (text: string): string => (/^\S*[./\\]\S/.test(text) ? text : text.charAt(0).toUpperCase() + text.slice(1)) + (text === '' || /[.!?]$/.test(text) ? '' : '.');

/** A colour beside the word of a rating. What nobody rated can be anything. */
export const toneOf = (severity: Severity): 'error' | 'warn' | undefined => (severity === 'low' ? undefined : severity === 'moderate' ? 'warn' : 'error');

export interface SideRow {
  /** Of its page. */
  key?: string;
  name: string;
  version: string;
  /** The rating, as a word. */
  severity?: string;
  tone?: 'error' | 'warn';
  text: string;
  badge?: string;
}
export interface SideList {
  id: string;
  title: string;
  rows: SideRow[];
}

const sideRow = (row: ReportRow, text: string): SideRow => {
  const tone = toneOf(row.severity);
  return { key: row.key, name: row.package, version: row.version, severity: row.head.severity, ...(tone && { tone }), text, ...(row.badge && { badge: row.badge }) };
};

/** One that is gone is found under every version it had. */
export const goneKey = (gone: GoneRow): string | undefined => gone.keys[0];
const goneSideRow = (gone: GoneRow): SideRow => {
  const key = goneKey(gone);
  return { ...(key && { key }), name: gone.package, version: gone.versions.join(', '), text: gone.text };
};

export function sideLists({ groups, snoozed, gone }: Report): SideList[] {
  return [
    ...groups.map(({ id, title, rows }) => ({ id, title: inSentence(title), rows: rows.map((row) => sideRow(row, row.head.fix)) })),
    { id: 'snoozed', title: inSentence(snoozed.title), rows: snoozed.rows.map(({ row, text }) => sideRow(row, text)) },
    { id: 'gone', title: inSentence(gone.title), rows: gone.rows.map(goneSideRow) },
  ].filter((list) => list.rows.length > 0);
}

export interface PackageView {
  row?: ReportRow;
  /** The title of the group it is in. */
  group?: string;
  snooze?: Report['snoozed']['rows'][number];
  /** What was found for it before, and is not any more. */
  gone: GoneRow[];
}

/** What the report has under the key in an address. */
export function packageAt({ groups, snoozed, gone }: Report, key: string): PackageView | undefined {
  const snooze = snoozed.rows.find((s) => s.row.key === key);
  const group = groups.find((g) => g.rows.some((r) => r.key === key));
  const row = snooze?.row ?? group?.rows.find((r) => r.key === key);
  const before = gone.rows.filter((g) => g.keys.includes(key));
  return row || before.length > 0 ? { ...(row && { row }), ...(group && { group: group.title }), ...(snooze && { snooze }), gone: before } : undefined;
}

/** "2026-12-26" and 29 days later: "2027-01-24". */
export function dayAfter(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return '';
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The first of many, and how many there are more: never just one, which takes no more room than saying so. */
export function firstNames(names: readonly string[], most: number): { shown: readonly string[]; more: number } {
  return names.length <= most + 1 ? { shown: names, more: 0 } : { shown: names.slice(0, most), more: names.length - most };
}
