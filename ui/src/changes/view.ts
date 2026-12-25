/** What changed since another version of the code, as one list with sections. Pure (unit tested). */
import type { EntitySummary, IssueView, ModelDiff } from '../../../src/model/api';
import type { IssueSeverity } from '../../../src/model/types';
import { sitesOf, type Site } from '../code/rows';
import { cleanIssues, compareIssueViews } from '../issues';
import { fmtNum, many, relationLabel } from '../util';

export type SectionId = 'broken' | 'notes' | 'fixed' | 'folders' | 'files' | 'code' | 'links';

export interface ChangeRow {
  key: string;
  /** As Git marks a file: added, modified, deleted. */
  mark?: 'A' | 'M' | 'D';
  /** Of a problem. */
  tone?: IssueSeverity;
  text: string;
  /** The kind of code in front of the text. */
  kind?: string;
  /** The other end of a link. */
  to?: string;
  toKind?: string;
  about: string;
  title: string;
  /** What a click picks. */
  entity?: string;
  /** Only in the older version. */
  gone?: true;
  /** Of what is gone: its place then, to copy. */
  path?: string;
  /** Where it was then. */
  was?: Array<{ at: string; text: string }>;
  /** Where in the code it is now. */
  sites?: Site[];
  before?: string;
  after?: string;
}

export interface ChangeSection {
  id: SectionId;
  title: string;
  added: number;
  removed: number;
  changed: number;
  rows: ChangeRow[];
}

const FIELD = { signature: 'signature', exported: 'export', kind: 'kind', hash: 'code' } as const;
const STRUCTURE = new Set(['project', 'package', 'chunk', 'file']);

const place = (e: EntitySummary): string => (e.file ? `${e.file}${e.line ? `:${e.line}` : ''}` : '');
const list = (words: readonly string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? ''));

const wasAt = (list: ReadonlyArray<{ file: string; line: number; text?: string }> | undefined) => (list ?? []).map((e) => ({ at: `${e.file}:${e.line}`, text: e.text ?? '' }));

const problem = (i: IssueView, gone: boolean, still: (id: string | undefined) => string | undefined): ChangeRow => ({
  key: `${gone ? 'fixed' : 'broken'} ${i.id}`,
  tone: i.severity,
  text: i.message,
  about: `${i.file}:${i.line}`,
  title: `${i.message}\n${i.file}:${i.line}`,
  entity: still(i.scopeSummary?.id),
  ...(gone ? { gone: true as const, was: wasAt([i]) } : { sites: sitesOf([i]) }),
});

const entity = (e: EntitySummary, mark: 'A' | 'M' | 'D', more: Partial<ChangeRow> = {}): ChangeRow => ({
  key: `${mark} ${e.id}`,
  mark,
  kind: e.kind,
  text: e.name,
  about: STRUCTURE.has(e.kind) ? (e.file ?? '').slice(0, Math.max(0, (e.file ?? '').lastIndexOf('/'))) : place(e),
  title: `${e.name}\n${place(e)}`,
  ...(mark === 'D' ? { gone: true as const, ...(place(e) ? { path: place(e), was: [{ at: place(e), text: '' }] } : {}) } : { entity: e.id, ...(e.file && e.kind !== 'chunk' && e.kind !== 'package' && e.kind !== 'project' ? { sites: [{ file: e.file, line: e.line ?? 1 }] } : {}) }),
  ...more,
});

export function changeSections(d: ModelDiff): ChangeSection[] {
  const section = (id: SectionId, title: string, rows: ChangeRow[]): ChangeSection => {
    const n = (mark: string) => rows.filter((r) => r.mark === mark).length;
    return { id, title, added: n('A'), removed: n('D'), changed: n('M'), rows };
  };
  const { added = [], removed = [], changed = [] } = d.entities ?? {};
  const links = d.relations ?? { added: [], removed: [] };
  const goneIds = new Set(removed.map((e) => e.id));
  const still = (id: string | undefined) => (id && !goneIds.has(id) ? id : undefined);
  const entities = [
    ...added.map((e) => entity(e, 'A')),
    ...removed.map((e) => entity(e, 'D')),
    ...changed.map((c) => entity(c.entity, 'M', { ...(STRUCTURE.has(c.entity.kind) ? {} : { about: list((c.fields ?? []).map((f) => FIELD[f] ?? f)) }), before: c.before, after: c.after })),
  ];
  const link = (r: ModelDiff['relations']['added'][number], mark: 'A' | 'D'): ChangeRow => ({
    key: `${mark} ${r.relationId}`,
    mark,
    kind: r.from.kind,
    text: r.from.name,
    to: r.to.name,
    toKind: r.to.kind,
    about: relationLabel(r.kind, 'out'),
    title: `${r.from.name} ${relationLabel(r.kind, 'out')} ${r.to.name}\n${place(r.from)}`,
    entity: still(r.from.id),
    ...(mark === 'A' ? { sites: sitesOf(r.evidence) } : { gone: true as const, was: wasAt(r.evidence) }),
  });
  const sections: ChangeSection[] = [];
  // a scan of an older lay did not look for problems: then nothing is said about them
  if (d.issues && typeof d.issues === 'object') {
    const sorted = (x: unknown) => cleanIssues(x).sort(compareIssueViews);
    const now = sorted(d.issues.added).map((i) => problem(i, false, still));
    const notes = now.filter((r) => r.tone === 'info');
    sections.push(section('broken', 'Newly Broken', now.filter((r) => r.tone !== 'info')));
    if (notes.length) sections.push(section('notes', 'New Notes', notes));
    sections.push(section('fixed', 'Fixed', sorted(d.issues.removed).map((i) => problem(i, true, still))));
  }
  sections.push(
    section(
      'folders',
      'Links between Folders',
      (d.structureEdges ?? []).map((s) => {
        const mark = !s.before ? 'A' : !s.after ? 'D' : 'M';
        const about = !s.before ? many(s.after, 'link') : !s.after ? `${many(s.before, 'link')} before` : `${many(s.before, 'link')} before, ${fmtNum(s.after)} now`;
        return { key: `${s.from.id} ${s.to.id}`, mark, kind: s.from.kind, text: s.from.name, to: s.to.name, toKind: s.to.kind, about, title: `${s.from.name} to ${s.to.name}: ${about}`, entity: still(s.from.id), ...(mark === 'D' ? { gone: true as const } : {}) };
      }),
    ),
    section('files', 'Files and Folders', entities.filter((r) => STRUCTURE.has(r.kind!))),
    section('code', 'Functions and Types', entities.filter((r) => !STRUCTURE.has(r.kind!))),
    section('links', 'Links in the Code', [...(links.added ?? []).map((r) => link(r, 'A')), ...(links.removed ?? []).map((r) => link(r, 'D'))]),
  );
  return sections;
}

export function countText(s: ChangeSection): string {
  if (s.id === 'notes') return many(s.rows.length, 'note');
  if (s.id === 'broken' || s.id === 'fixed') return s.rows.length ? many(s.rows.length, 'problem') : 'none';
  return [s.added && `${fmtNum(s.added)} added`, s.removed && `${fmtNum(s.removed)} removed`, s.changed && `${fmtNum(s.changed)} changed`].filter(Boolean).join(', ') || 'none';
}

/** What a version is called: "git:HEAD" is a name for lay itself. */
export function versionName(source: string | undefined): string {
  if (!source || source === 'working tree') return 'your files now';
  const ref = source.replace(/^git:/, '');
  return ref === 'HEAD' ? 'The last commit' : ref;
}

export type ListRow = { section: ChangeSection; open: boolean } | { row: ChangeRow; section: ChangeSection };

export const changeRows = (sections: readonly ChangeSection[], closed: ReadonlySet<string>): ListRow[] =>
  sections.flatMap((section) => {
    const open = !closed.has(section.id);
    return [{ section, open }, ...(open ? section.rows.map((row) => ({ row, section })) : [])];
  });
