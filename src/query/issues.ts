/**
 * Query-derived broken links (docs/DESIGN.md "Broken links"): import-cycle, orphan-file,
 * unused-export (source 'structure') and rule-violation (source 'rules'). The analyzer's own
 * issues live in Model.issues; these are computed from the graph and never stored.
 *
 * Ids follow Issue.id: `${kind}|${file}|${scope}|${target}|${n}` and never contain a line
 * number, so an edit that only moves lines keeps every id (ModelDiff matches issues by id).
 *
 * This module only imports types from ./index.js (no runtime cycle).
 */
import type { Entity, EntityId, Issue, IssueKind, IssueSeverity, Relation, RelationKind } from '../model/types.js';
import { compareIssues, compareStrings, isSymbolKind } from '../model/types.js';
import type { ModelIndex } from './index.js';
import type { CompiledRule } from './rules.js';

/** Kinds that count as "using" a symbol (publicSurface, unusedExports, unused-export). `exports` is exposure, not use. */
export const USE_KINDS: readonly RelationKind[] = ['calls', 'references', 'renders', 'extends', 'implements'];
const USE_SET = new Set<RelationKind>(USE_KINDS);

export const SEVERITY_RANK: Record<IssueSeverity, number> = { error: 0, warn: 1, info: 2 };

/** Severity (error, warn, info), then file, line, col, id. */
export function compareIssuesBySeverity(a: Issue, b: Issue): number {
  return (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3) || compareIssues(a, b);
}

/** An issue before its occurrence index is known. */
export type DraftIssue = Omit<Issue, 'id'>;

function hasTag(e: Entity | undefined, tag: string): boolean {
  return !!e && !!e.tags && e.tags.includes(tag);
}

function idPrefix(d: DraftIssue): string {
  return `${d.kind}|${d.file}|${d.scope}|${d.target}`;
}

/**
 * Give drafts their ids: n = 0-based occurrence index among drafts sharing the
 * `${kind}|${file}|${scope}|${target}` prefix, in source order (line, col; then related and
 * message as tie-breaks). Returns issues with canonical key order, sorted with compareIssues.
 */
export function assignIssueIds(drafts: readonly DraftIssue[]): Issue[] {
  const keyed = drafts.map((d) => ({ d, p: idPrefix(d) }));
  keyed.sort(
    (a, b) =>
      compareStrings(a.p, b.p) ||
      a.d.line - b.d.line ||
      a.d.col - b.d.col ||
      compareStrings(a.d.related ?? '', b.d.related ?? '') ||
      compareStrings(a.d.message, b.d.message),
  );
  const seen = new Map<string, number>();
  const out: Issue[] = keyed.map(({ d, p }) => {
    const n = seen.get(p) ?? 0;
    seen.set(p, n + 1);
    return makeIssue(`${p}|${n}`, d);
  });
  out.sort(compareIssues);
  return out;
}

/** Issue with the canonical key order (stable JSON). */
export function makeIssue(id: string, d: DraftIssue): Issue {
  const i = {
    id,
    kind: d.kind,
    severity: d.severity,
    message: d.message,
    file: d.file,
    line: d.line,
    col: d.col,
    text: d.text,
    scope: d.scope,
    target: d.target,
  } as Issue;
  if (d.related !== undefined) i.related = d.related;
  if (d.code !== undefined) i.code = d.code;
  i.source = d.source; // last, like the type declares it
  return i;
}

// ---------------------------------------------------------------------------------------------
// unused-export (shared with summarize so the two can never disagree)
// ---------------------------------------------------------------------------------------------

const UNUSED_EXEMPT_FILE_TAGS = ['route', 'entry', 'test', 'declaration', 'generated'];

function isPublicFile(fe: Entity | undefined): boolean {
  return !!fe && fe.kind === 'file' && (hasTag(fe, 'route') || hasTag(fe, 'entry'));
}

/**
 * True for an exported symbol that nothing else uses: no incoming calls/references/renders/
 * extends/implements from another entity (uses of its members from outside the symbol count as
 * uses), not declared in a route/entry/test/declaration/generated file, and not re-exported by a
 * route/entry file (public API).
 */
export function isUnusedExport(ix: ModelIndex, e: Entity): boolean {
  if (!isSymbolKind(e.kind) || e.exported !== true) return false;
  if (hasTag(e, 'test')) return false;
  const f = ix.fileEntityOf(e);
  if (f && UNUSED_EXEMPT_FILE_TAGS.some((t) => hasTag(f, t))) return false;
  const incoming = ix.inRaw(e.id);
  for (const r of incoming) if (USE_SET.has(r.kind) && r.from !== e.id) return false;
  // Members (methods) used from outside the symbol.
  const kids = ix.childrenRaw(e.id);
  if (kids.length) {
    const inside = new Set<EntityId>([e.id]);
    const stack = [...kids];
    const members: Entity[] = [];
    while (stack.length) {
      const k = stack.pop()!;
      if (inside.has(k.id)) continue;
      inside.add(k.id);
      members.push(k);
      stack.push(...ix.childrenRaw(k.id));
    }
    for (const m of members) for (const r of ix.inRaw(m.id)) if (USE_SET.has(r.kind) && !inside.has(r.from)) return false;
  }
  if (incoming.some((r) => r.kind === 'exports' && r.from !== f?.id && isPublicFile(ix.get(r.from)))) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------
// orphan-file
// ---------------------------------------------------------------------------------------------

const ORPHAN_EXEMPT_TAGS = ['test', 'route', 'entry', 'declaration', 'generated'];
const ORPHAN_EXEMPT_DIRS = new Set(['scripts', 'bin', 'migrations', 'seeds', '__mocks__', 'e2e', 'fixtures']);
const SCRIPT_EXT = '(?:[cm]?[jt]sx?)';
const ORPHAN_EXEMPT_NAMES: readonly RegExp[] = [
  /\.config\./, // *.config.*
  /rc\./, // *rc.*
  /\.setup\./, // *.setup.*
  new RegExp(`^setup.*\\.${SCRIPT_EXT}$`), // setup*.ts
  /\.stories\./, // *.stories.*
  /\.story\./, // *.story.*
];
const PKG_SRC_ROOT = new RegExp(`^src/(?:main|index)\\.${SCRIPT_EXT}$`);

function dirOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

/** Directory of the nearest package (or the project root '') containing the entity. */
function packageDirOf(ix: ModelIndex, e: Entity): string {
  let cur = e.parent;
  const seen = new Set<EntityId>();
  while (cur !== undefined && !seen.has(cur)) {
    seen.add(cur);
    const p = ix.get(cur);
    if (!p) break;
    if (p.kind === 'package') return p.file ?? '';
    if (p.kind === 'project') return '';
    cur = p.parent;
  }
  return '';
}

/** Why a file can never be an orphan (or undefined when it can). */
export function orphanExemption(ix: ModelIndex, f: Entity): string | undefined {
  const path = f.file ?? '';
  for (const t of ORPHAN_EXEMPT_TAGS) if (hasTag(f, t)) return `tag ${t}`;
  const base = path.slice(path.lastIndexOf('/') + 1);
  for (const re of ORPHAN_EXEMPT_NAMES) if (re.test(base)) return `name ${re.source}`;
  const segs = path.split('/');
  for (let i = 0; i < segs.length - 1; i++) if (ORPHAN_EXEMPT_DIRS.has(segs[i])) return `dir ${segs[i]}/`;
  const pkg = packageDirOf(ix, f);
  if (dirOf(path) === pkg) return 'package root file';
  const rel = pkg === '' ? path : path.startsWith(`${pkg}/`) ? path.slice(pkg.length + 1) : undefined;
  if (rel !== undefined && PKG_SRC_ROOT.test(rel)) return 'package src entry';
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// derived issues
// ---------------------------------------------------------------------------------------------

const MAX_CYCLE_LABEL_FILES = 8;
const MAX_TEXT = 200;

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** Stable label of a cycle from its sorted membership (never positions). */
export function cycleLabel(sortedPaths: readonly string[]): string {
  if (sortedPaths.length <= MAX_CYCLE_LABEL_FILES) return sortedPaths.join(' <-> ');
  return `${sortedPaths.slice(0, MAX_CYCLE_LABEL_FILES).join(' <-> ')} <-> ... (+${sortedPaths.length - MAX_CYCLE_LABEL_FILES} more, ${fnv1a(sortedPaths.join('\n'))})`;
}

function entityPath(e: Entity | undefined): string | undefined {
  if (!e || e.kind === 'external' || e.kind === 'project' || e.kind === 'package' || e.kind === 'chunk') return undefined;
  return e.file;
}

function fileOfEntity(ix: ModelIndex, id: EntityId): string | undefined {
  const e = ix.get(id);
  if (!e) return undefined;
  if (e.kind === 'file') return e.id;
  if (isSymbolKind(e.kind)) {
    if (e.file !== undefined) return `file:${e.file}`;
    return ix.fileEntityOf(e)?.id;
  }
  return undefined;
}

const VERB: Record<RelationKind, string> = {
  imports: 'imports',
  exports: 'exports',
  calls: 'calls',
  renders: 'renders',
  references: 'references',
  extends: 'extends',
  implements: 'implements',
};

function cycleDrafts(ix: ModelIndex): DraftIssue[] {
  const out: DraftIssue[] = [];
  for (const c of ix.cycles()) {
    if (c.files.length === 0) continue;
    const first = c.files[0];
    const firstPath = first.file ?? first.id.replace(/^file:/, '');
    const rels = c.loop.map((id) => ix.relation(id)).filter((r): r is Relation => !!r);
    const r0 = rels[0];
    const ev = r0 ? (r0.evidence.find((e) => e.file === firstPath) ?? r0.evidence[0]) : undefined;
    const members = c.files.map((f) => f.file ?? f.id.replace(/^file:/, '')).sort(compareStrings);
    const hops = [firstPath, ...rels.map((r) => ix.get(r.to)?.file ?? r.to.replace(/^file:/, ''))];
    const shown = hops.length > MAX_CYCLE_LABEL_FILES + 1 ? `${hops.slice(0, MAX_CYCLE_LABEL_FILES).join(' -> ')} -> ... (${c.files.length} files)` : hops.join(' -> ');
    out.push({
      kind: 'import-cycle',
      severity: 'warn',
      message: c.files.length === 1 ? `File imports itself: ${firstPath}` : `Import cycle (${c.files.length} files): ${shown}`,
      file: ev?.file ?? firstPath,
      line: ev?.line ?? 1,
      col: ev?.col ?? 1,
      text: ev?.text ?? '',
      scope: first.id,
      target: cycleLabel(members),
      source: 'structure',
    });
  }
  return out;
}

function orphanDrafts(ix: ModelIndex): DraftIssue[] {
  // Files with any incoming relation (to the file or one of its symbols) from another file / entity.
  const reached = new Set<EntityId>();
  for (const r of ix.relations()) {
    if (r.from === r.to) continue;
    const toFile = fileOfEntity(ix, r.to);
    if (toFile === undefined) continue;
    const fromFile = fileOfEntity(ix, r.from);
    if (fromFile !== toFile) reached.add(toFile);
  }
  const out: DraftIssue[] = [];
  for (const f of ix.ofKind('file')) {
    if (reached.has(f.id)) continue;
    if (orphanExemption(ix, f) !== undefined) continue;
    const path = f.file ?? f.id.replace(/^file:/, '');
    out.push({
      kind: 'orphan-file',
      severity: 'info',
      message: `File is not imported or used by any other file: ${path}`,
      file: path,
      line: 1,
      col: 1,
      text: '',
      scope: f.id,
      target: path,
      source: 'structure',
    });
  }
  return out;
}

function unusedDrafts(ix: ModelIndex): DraftIssue[] {
  const out: DraftIssue[] = [];
  for (const e of ix.entities()) {
    if (!isUnusedExport(ix, e)) continue;
    const f = ix.fileEntityOf(e);
    const path = e.file ?? f?.file ?? '';
    // Prefer the real declaration line from the file's `exports` relation evidence.
    const exp = f ? ix.inRaw(e.id).find((r) => r.kind === 'exports' && r.from === f.id) : undefined;
    const ev = exp?.evidence.find((x) => x.file === path) ?? exp?.evidence[0];
    out.push({
      kind: 'unused-export',
      severity: 'info',
      message: `Exported ${e.kind} '${e.name}' is never used`,
      file: ev?.file ?? path,
      line: ev?.line ?? e.range?.start.line ?? 1,
      col: ev?.col ?? e.range?.start.col ?? 1,
      text: (ev?.text ?? e.signature ?? '').slice(0, MAX_TEXT),
      scope: e.id,
      target: e.name,
      source: 'structure',
    });
  }
  return out;
}

function ruleDrafts(ix: ModelIndex, rules: readonly CompiledRule[]): DraftIssue[] {
  if (!rules.length) return [];
  const out: DraftIssue[] = [];
  const pathCache = new Map<EntityId, string | undefined>();
  const pathOf = (id: EntityId): string | undefined => {
    if (pathCache.has(id)) return pathCache.get(id);
    const p = entityPath(ix.get(id));
    pathCache.set(id, p);
    return p;
  };
  for (const rule of rules) {
    const fromHit = new Map<string, boolean>();
    const toHit = new Map<string, boolean>();
    const test = (cache: Map<string, boolean>, re: RegExp, p: string): boolean => {
      let v = cache.get(p);
      if (v === undefined) cache.set(p, (v = re.test(p)));
      return v;
    };
    for (const r of ix.relations()) {
      if (!rule.kindSet.has(r.kind) || r.from === r.to) continue;
      const fp = pathOf(r.from);
      if (fp === undefined || !test(fromHit, rule.fromRe, fp)) continue;
      const tp = pathOf(r.to);
      if (tp === undefined || !test(toHit, rule.toRe, tp)) continue;
      const te = ix.get(r.to)!;
      const what = te.kind === 'file' ? tp : `${te.name} (${tp})`;
      const base = {
        kind: 'rule-violation' as IssueKind,
        severity: rule.severity,
        message: `Rule "${rule.name}": ${fp} ${VERB[r.kind]} ${what}`,
        scope: r.from,
        target: rule.name,
        related: r.to,
        source: 'rules' as const,
      };
      if (r.evidence.length === 0) {
        const fe = ix.get(r.from);
        out.push({ ...base, file: fp, line: fe?.range?.start.line ?? 1, col: fe?.range?.start.col ?? 1, text: '' });
        continue;
      }
      for (const ev of r.evidence) out.push({ ...base, file: ev.file, line: ev.line, col: ev.col, text: ev.text.slice(0, MAX_TEXT) });
    }
  }
  return out;
}

/** All query-derived issues (structure + rules), ids assigned, sorted with compareIssues. */
export function computeDerivedIssues(ix: ModelIndex, rules: readonly CompiledRule[]): Issue[] {
  return assignIssueIds([...cycleDrafts(ix), ...orphanDrafts(ix), ...unusedDrafts(ix), ...ruleDrafts(ix, rules)]);
}
