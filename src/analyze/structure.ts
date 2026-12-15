/**
 * Structure entities (project / packages / chunks with chain collapsing), file parents, route and
 * entry tags, externals, and final model assembly with deterministic ordering.
 */
import type { Diagnostic, Entity, EntityId, Issue, Model, Relation, TypecheckInfo } from '../model/types.js';
import { MODEL_VERSION, compareIssues, compareStrings } from '../model/types.js';
import { compilePackageIgnore, packageOfIssue } from './ignore-packages.js';
import { canonicalIssue } from './issues.js';
import { PackageIndex, entryFiles, routeOf } from './routes.js';
import { basename, dirname, sortedUnique } from './util.js';

/** Per-file facts. A file's partition = its file entity + its symbols + relations whose evidence lives in it. */
export interface FilePartition {
  rel: string;
  /** Absolute file name as seen by the program (POSIX). */
  absPath: string;
  /** File entity without parent / route / entry (those are structural). */
  file: Entity;
  symbols: Entity[];
  relations: Relation[];
  diagnostics: Diagnostic[];
  /** Syntax issues (unresolved-import, missing-export, undeclared-dependency) found in this file. */
  issues: Issue[];
  /** Typecheck issues of this file (empty when typecheck is off). Recomputed independently of extraction. */
  typecheckIssues: Issue[];
  /** Semantic diagnostics were computed for this file (counts toward Model.typecheck.files). */
  typechecked: boolean;
  /** Script or augmentation file: edits can change other files' types without an import edge. */
  affectsGlobal: boolean;
  /** Declaration node key -> entity id, for resolving references into this file. */
  declMap: Map<string, EntityId>;
  /** Model files this file imports (rel, sorted). */
  imports: string[];
  hasUnresolved: boolean;
  isModule: boolean;
  /** Index of the owning program. */
  programIndex: number;
}

export interface AssembleInput {
  rootAbs: string;
  rootName: string;
  source: string;
  toolVersion: string;
  tsconfigs: string[];
  packageDirs: string[];
  partitions: FilePartition[];
  globalDiagnostics: Diagnostic[];
  typecheck: TypecheckInfo;
  dependenciesInstalled: boolean;
  /** lay.config.json "ignorePackages": issues about these packages are left out. */
  ignorePackages?: string[];
  generatedAt?: string;
}

function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  return (
    compareStrings(a.file ?? '', b.file ?? '') ||
    (a.line ?? 0) - (b.line ?? 0) ||
    compareStrings(a.message, b.message) ||
    compareStrings(a.level, b.level)
  );
}

/** Rebuild an entity with a fixed key order (keeps output byte-stable across code paths). */
function canonicalEntity(e: Entity): Entity {
  const out: Entity = { id: e.id, kind: e.kind, name: e.name };
  if (e.parent !== undefined) out.parent = e.parent;
  if (e.file !== undefined) out.file = e.file;
  if (e.range !== undefined) out.range = { start: { line: e.range.start.line, col: e.range.start.col }, end: { line: e.range.end.line, col: e.range.end.col } };
  if (e.exported !== undefined) out.exported = e.exported;
  if (e.signature !== undefined) out.signature = e.signature;
  if (e.doc !== undefined) out.doc = e.doc;
  if (e.hash !== undefined) out.hash = e.hash;
  if (e.loc !== undefined) out.loc = e.loc;
  if (e.tags !== undefined && e.tags.length) out.tags = sortedUnique(e.tags);
  if (e.route !== undefined) out.route = e.route;
  return out;
}

function canonicalRelation(r: Relation): Relation {
  const out: Relation = {
    id: r.id,
    kind: r.kind,
    from: r.from,
    to: r.to,
    evidence: r.evidence.map((e) => ({ file: e.file, line: e.line, col: e.col, text: e.text })),
  };
  if (r.attrs) {
    const a: Relation['attrs'] = {};
    if (r.attrs.typeOnly) a.typeOnly = true;
    if (r.attrs.dynamic) a.dynamic = true;
    if (r.attrs.reexport) a.reexport = true;
    if (Object.keys(a).length) out.attrs = a;
  }
  return out;
}

/** Structure entities + parent of every file (by rel). */
export function buildStructure(
  rootName: string,
  files: Array<{ rel: string; loc: number }>,
  packageDirs: string[],
  pkgs: PackageIndex,
): { entities: Entity[]; fileParent: Map<string, EntityId> } {
  const pkgSet = new Set(packageDirs);
  const childDirs = new Map<string, Set<string>>();
  const ownFiles = new Map<string, string[]>();
  const locUnder = new Map<string, number>();
  const ensureDir = (d: string) => {
    if (!childDirs.has(d)) childDirs.set(d, new Set());
  };
  ensureDir('');
  for (const f of files) {
    const d = dirname(f.rel);
    if (!ownFiles.has(d)) ownFiles.set(d, []);
    ownFiles.get(d)!.push(f.rel);
    // register the dir chain
    let cur = d;
    while (cur !== '') {
      ensureDir(cur);
      const parent = dirname(cur);
      ensureDir(parent);
      childDirs.get(parent)!.add(cur);
      cur = parent;
    }
    // loc sums
    let a = d;
    for (;;) {
      locUnder.set(a, (locUnder.get(a) ?? 0) + f.loc);
      if (a === '') break;
      a = dirname(a);
    }
  }

  const entities: Entity[] = [];
  const fileParent = new Map<string, EntityId>();
  const sortedKids = (d: string) => Array.from(childDirs.get(d) ?? []).sort(compareStrings);

  entities.push({ id: 'project:.', kind: 'project', name: rootName, file: '', loc: locUnder.get('') ?? 0 });
  for (const f of ownFiles.get('') ?? []) fileParent.set(f, 'project:.');

  const build = (dir: string, parentId: EntityId, labelPrefix: string) => {
    const isPkg = pkgSet.has(dir);
    const kids = sortedKids(dir);
    const hasOwn = (ownFiles.get(dir)?.length ?? 0) > 0;
    if (!isPkg && !hasOwn && kids.length === 1) {
      build(kids[0], parentId, `${labelPrefix}${basename(dir)}/`);
      return;
    }
    let id: EntityId;
    let entity: Entity;
    if (isPkg) {
      id = `package:${dir}`;
      const name = pkgs.at(dir)?.name ?? basename(dir);
      entity = { id, kind: 'package', name, parent: parentId, file: dir, loc: locUnder.get(dir) ?? 0 };
    } else {
      id = `chunk:${dir}`;
      entity = { id, kind: 'chunk', name: `${labelPrefix}${basename(dir)}`, parent: parentId, file: dir, loc: locUnder.get(dir) ?? 0 };
    }
    entities.push(entity);
    for (const f of ownFiles.get(dir) ?? []) fileParent.set(f, id);
    for (const k of kids) build(k, id, '');
  };
  for (const k of sortedKids('')) build(k, 'project:.', '');
  return { entities, fileParent };
}

export function assembleModel(input: AssembleInput): Model {
  const pkgs = new PackageIndex(input.rootAbs);
  const partitions = [...input.partitions].sort((a, b) => compareStrings(a.rel, b.rel));
  const files = partitions.map((p) => ({ rel: p.rel, loc: p.file.loc ?? 0 }));
  const { entities: structure, fileParent } = buildStructure(input.rootName, files, input.packageDirs, pkgs);
  const entries = entryFiles(
    partitions.map((p) => p.rel),
    input.packageDirs,
    pkgs,
  );

  const entities: Entity[] = [...structure];
  const relations: Relation[] = [];
  const diagnostics: Diagnostic[] = [...input.globalDiagnostics];
  const issues: Issue[] = [];
  for (const p of partitions) {
    const tags = [...(p.file.tags ?? [])];
    const route = routeOf(p.rel, pkgs);
    if (route !== undefined) tags.push('route');
    if (entries.has(p.rel)) tags.push('entry');
    const file: Entity = { ...p.file, parent: fileParent.get(p.rel) ?? 'project:.' };
    if (tags.length) file.tags = sortedUnique(tags);
    else delete file.tags;
    if (route !== undefined) file.route = route;
    entities.push(file);
    entities.push(...p.symbols);
    relations.push(...p.relations);
    diagnostics.push(...p.diagnostics);
    issues.push(...p.issues, ...p.typecheckIssues);
  }

  // Externals: one entity per relation target.
  const ids = new Set(entities.map((e) => e.id));
  const exts = new Set<string>();
  for (const r of relations) if (r.to.startsWith('ext:') && !ids.has(r.to)) exts.add(r.to);
  for (const x of Array.from(exts).sort(compareStrings)) {
    entities.push({ id: x, kind: 'external', name: x.slice('ext:'.length) });
    ids.add(x);
  }

  // Integrity: every relation end must exist.
  const finalRelations = relations.filter((r) => ids.has(r.from) && ids.has(r.to) && r.evidence.length > 0);

  // Dedupe entity ids (defensive; ids are unique by construction).
  const seen = new Set<string>();
  const finalEntities: Entity[] = [];
  for (const e of entities.sort((a, b) => compareStrings(a.id, b.id))) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    finalEntities.push(canonicalEntity(e));
  }

  // Issues: `scope` always exists (file or own symbol); keep `related` only when it names an entity.
  // Packages listed in "ignorePackages" are never marked as broken; the model says how many were left out.
  const ignored = compilePackageIgnore(input.ignorePackages);
  const byId = ignored ? new Map(entities.map((e) => [e.id, e] as const)) : undefined;
  let leftOut = 0;
  const finalIssues = issues
    .filter((i) => ids.has(i.scope))
    .filter((i) => {
      const pkg = ignored && byId ? packageOfIssue(i, byId) : undefined;
      if (pkg === undefined || !ignored?.(pkg)) return true;
      leftOut++;
      return false;
    })
    .map((i) => {
      if (i.related === undefined || ids.has(i.related)) return canonicalIssue(i);
      const { related: _dropped, ...rest } = i;
      return canonicalIssue(rest as Issue);
    })
    .sort(compareIssues);

  if (leftOut > 0) {
    diagnostics.push({
      level: 'info',
      message: `${leftOut} issue${leftOut === 1 ? '' : 's'} about packages ${leftOut === 1 ? 'is' : 'are'} left out because of "ignorePackages" in lay.config.json`,
    });
  }

  const typecheck: TypecheckInfo = { enabled: input.typecheck.enabled };
  if (input.typecheck.reason !== undefined) typecheck.reason = input.typecheck.reason;
  if (input.typecheck.files !== undefined) typecheck.files = input.typecheck.files;
  if (input.typecheck.ms !== undefined) typecheck.ms = input.typecheck.ms;

  return {
    version: MODEL_VERSION,
    tool: { name: 'lay', version: input.toolVersion },
    root: input.rootAbs,
    rootName: input.rootName,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    source: input.source,
    tsconfigs: [...input.tsconfigs],
    entities: finalEntities,
    relations: finalRelations.sort((a, b) => compareStrings(a.id, b.id)).map(canonicalRelation),
    diagnostics: diagnostics.sort(compareDiagnostics).map((d) => {
      const out: Diagnostic = { level: d.level, message: d.message };
      if (d.file !== undefined) out.file = d.file;
      if (d.line !== undefined) out.line = d.line;
      return out;
    }),
    issues: finalIssues,
    typecheck,
    dependenciesInstalled: input.dependenciesInstalled,
  };
}


