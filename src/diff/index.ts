/**
 * Model diffs and git ref materialization (docs/DESIGN.md "src/diff/index.ts").
 *
 * diffModels(base, head) compares two substrates by id. analyzeGitRef(root, ref) writes the files of a ref
 * into a temporary folder outside the project and analyzes them there.
 *
 * Nothing in the repository (its .git folder included) is created, changed or deleted, and no code of it
 * runs: git is only read (git.ts), there is no worktree or checkout (materialize.ts), and node_modules is
 * mapped in memory, never linked (overlay.ts).
 */
import { promises as fsp, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Entity, EntityId, Issue, Model, Relation, RelationKind } from '../model/types.js';
import { compareStrings } from '../model/types.js';
import type { EntitySummary, IssueView, ModelDiff } from '../model/api.js';
import type { AnalyzeOptions } from '../analyze/index.js';
import { DEFAULT_AGGREGATE_KINDS, ModelIndex, type RulesConfig, compareIssuesBySeverity, issueView, stubSummary, toSummary } from '../query/index.js';
import { Git, GitError, segmentsBelow } from './git.js';
import { materialize } from './materialize.js';
import { withNodeModules } from './overlay.js';
import { TempFolder } from './temp.js';

/** Options of diffModels. */
export interface DiffOptions {
  /** Rules applied to the head side (and to the base side unless `baseRules` is given). */
  rules?: RulesConfig;
  /** Rules applied to the base side. Default: `rules`, so adding a rule never turns old violations into "added". */
  baseRules?: RulesConfig;
  /** Prebuilt indexes (must be built from the same models and rules); saves a rebuild. */
  baseIndex?: ModelIndex;
  headIndex?: ModelIndex;
}

/** AnalyzeOptions plus the v0.2 typecheck mode (passed through untouched to the analyzer). */
export type GitAnalyzeOptions = Partial<AnalyzeOptions> & { typecheck?: 'auto' | 'on' | 'off' };

const MAX_DIFF_EVIDENCE = 10;

type ChangedField = 'signature' | 'exported' | 'kind' | 'hash';
type RelationChange = ModelDiff['relations']['added'][number];

// ---------------------------------------------------------------------------------------------
// diffModels
// ---------------------------------------------------------------------------------------------

function byId<T extends { id: string }>(list: readonly T[] | undefined): Map<string, T> {
  const m = new Map<string, T>();
  for (const x of list ?? []) if (!m.has(x.id)) m.set(x.id, x);
  return m;
}

function summaryIn(entities: Map<EntityId, Entity>, id: EntityId): EntitySummary {
  const e = entities.get(id);
  return e ? toSummary(e) : stubSummary(id);
}

function isContainerKind(kind: string): boolean {
  return kind === 'project' || kind === 'package' || kind === 'chunk';
}

/** Nearest non-file structure ancestor-or-self (chunk/package/project); externals stay themselves. */
function liftToStructure(entities: Map<EntityId, Entity>, id: EntityId, cache: Map<EntityId, EntityId | null>): EntityId | null {
  const hit = cache.get(id);
  if (hit !== undefined) return hit;
  let e = entities.get(id);
  let result: EntityId | null = null;
  if (e) {
    if (e.kind === 'external') result = e.id;
    else {
      const seen = new Set<EntityId>();
      while (e && !isContainerKind(e.kind) && e.parent !== undefined && !seen.has(e.id)) {
        seen.add(e.id);
        e = entities.get(e.parent);
      }
      result = e && isContainerKind(e.kind) ? e.id : null;
    }
  }
  cache.set(id, result);
  return result;
}

function structureEdgeCounts(model: Model, entities: Map<EntityId, Entity>): Map<string, { from: EntityId; to: EntityId; count: number }> {
  const kinds = new Set<RelationKind>(DEFAULT_AGGREGATE_KINDS);
  const cache = new Map<EntityId, EntityId | null>();
  const out = new Map<string, { from: EntityId; to: EntityId; count: number }>();
  for (const r of model.relations ?? []) {
    if (!kinds.has(r.kind)) continue;
    const a = liftToStructure(entities, r.from, cache);
    const b = liftToStructure(entities, r.to, cache);
    if (a === null || b === null || a === b) continue;
    const key = `${a}->${b}`;
    const x = out.get(key);
    if (x) x.count++;
    else out.set(key, { from: a, to: b, count: 1 });
  }
  return out;
}

function relationChange(r: Relation, entities: Map<EntityId, Entity>): RelationChange {
  return {
    relationId: r.id,
    kind: r.kind,
    from: summaryIn(entities, r.from),
    to: summaryIn(entities, r.to),
    evidence: r.evidence.slice(0, MAX_DIFF_EVIDENCE),
  };
}

/**
 * Compare two models by id.
 * - entities: added (head summaries), removed (base summaries), changed = same id with a different
 *   signature / exported / kind / hash (`before`/`after` show the signature, else the kind, else the
 *   export state; hash-only changes carry no before/after).
 * - relations: added / removed by relation id (evidence capped at 10 sites each).
 * - structureEdges: relations of the aggregate kinds (everything but `exports`) lifted on both ends
 *   to the nearest chunk/package/project (externals stay as ext:* targets); pairs collapsing onto
 *   one node are dropped; only pairs whose count differs are reported, sorted by (from, to).
 * - filesTouched: distinct files of added/removed/changed file & symbol entities plus the evidence
 *   files of added/removed relations.
 */
export function diffModels(base: Model, head: Model, opts: DiffOptions = {}): ModelDiff {
  const bE = byId(base.entities);
  const hE = byId(head.entities);
  const bR = byId(base.relations);
  const hR = byId(head.relations);
  const touched = new Set<string>();
  const touch = (e: Entity): void => {
    if (e.kind !== 'external' && !isContainerKind(e.kind) && e.file) touched.add(e.file);
  };

  const added: EntitySummary[] = [];
  const removed: EntitySummary[] = [];
  const changed: ModelDiff['entities']['changed'] = [];

  for (const id of [...hE.keys()].sort(compareStrings)) {
    const h = hE.get(id)!;
    const b = bE.get(id);
    if (!b) {
      added.push(toSummary(h));
      touch(h);
      continue;
    }
    const fields: ChangedField[] = [];
    const sigChanged = (b.signature ?? '') !== (h.signature ?? '');
    const expChanged = !!b.exported !== !!h.exported;
    const kindChanged = b.kind !== h.kind;
    if (sigChanged) fields.push('signature');
    if (expChanged) fields.push('exported');
    if (kindChanged) fields.push('kind');
    if ((b.hash ?? '') !== (h.hash ?? '')) fields.push('hash');
    if (fields.length === 0) continue;
    const entry: ModelDiff['entities']['changed'][number] = { entity: toSummary(h), fields };
    if (sigChanged) {
      entry.before = b.signature ?? '';
      entry.after = h.signature ?? '';
    } else if (kindChanged) {
      entry.before = b.kind;
      entry.after = h.kind;
    } else if (expChanged) {
      entry.before = b.exported ? 'exported' : 'not exported';
      entry.after = h.exported ? 'exported' : 'not exported';
    }
    changed.push(entry);
    touch(h);
  }
  for (const id of [...bE.keys()].sort(compareStrings)) {
    if (hE.has(id)) continue;
    const b = bE.get(id)!;
    removed.push(toSummary(b));
    touch(b);
  }

  const relAdded: RelationChange[] = [];
  const relRemoved: RelationChange[] = [];
  for (const id of [...hR.keys()].sort(compareStrings)) {
    if (bR.has(id)) continue;
    const r = hR.get(id)!;
    relAdded.push(relationChange(r, hE));
    for (const ev of r.evidence) touched.add(ev.file);
  }
  for (const id of [...bR.keys()].sort(compareStrings)) {
    if (hR.has(id)) continue;
    const r = bR.get(id)!;
    relRemoved.push(relationChange(r, bE));
    for (const ev of r.evidence) touched.add(ev.file);
  }

  const before = structureEdgeCounts(base, bE);
  const after = structureEdgeCounts(head, hE);
  const keys = new Set<string>([...before.keys(), ...after.keys()]);
  const structureEdges: ModelDiff['structureEdges'] = [];
  for (const key of keys) {
    const b = before.get(key);
    const a = after.get(key);
    const nb = b?.count ?? 0;
    const na = a?.count ?? 0;
    if (nb === na) continue;
    const from = (a ?? b)!.from;
    const to = (a ?? b)!.to;
    structureEdges.push({
      from: hE.has(from) ? summaryIn(hE, from) : summaryIn(bE, from),
      to: hE.has(to) ? summaryIn(hE, to) : summaryIn(bE, to),
      before: nb,
      after: na,
    });
  }
  structureEdges.sort((x, y) => compareStrings(x.from.id, y.from.id) || compareStrings(x.to.id, y.to.id));

  const meta = (m: Model): { source?: string; generatedAt: string } => {
    const o: { source?: string; generatedAt: string } = { generatedAt: m.generatedAt };
    if (m.source !== undefined) o.source = m.source;
    return o;
  };

  const issues = diffIssues(base, head, opts);

  return {
    base: meta(base),
    head: meta(head),
    entities: { added, removed, changed },
    relations: { added: relAdded, removed: relRemoved },
    structureEdges,
    issues,
    stats: {
      entitiesAdded: added.length,
      entitiesRemoved: removed.length,
      entitiesChanged: changed.length,
      relationsAdded: relAdded.length,
      relationsRemoved: relRemoved.length,
      filesTouched: touched.size,
      issuesAdded: issues.added.length,
      issuesRemoved: issues.removed.length,
    },
  };
}

/** Of each file in an import cycle: the files of that cycle. */
function cyclesByFile(ix: ModelIndex): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const c of ix.cycles()) {
    const files = new Set(c.files.map((f) => f.id));
    for (const f of files) out.set(f, files);
  }
  return out;
}

/**
 * Issues (analyzer + structure + rules) matched by Issue.id: added = in head only (newly broken),
 * removed = in base only (fixed). Both lists sorted by severity, then file, line, col, id.
 * A cycle that is part of an older one is not new, and one whose files are still in a circle is not fixed.
 */
export function diffIssues(base: Model, head: Model, opts: DiffOptions = {}): ModelDiff['issues'] {
  const bIx = opts.baseIndex ?? new ModelIndex(base, { rules: opts.baseRules ?? opts.rules });
  const hIx = opts.headIndex ?? new ModelIndex(head, { rules: opts.rules });
  const bIds = new Set(bIx.allIssues().map((i) => i.id));
  const hIds = new Set(hIx.allIssues().map((i) => i.id));
  const bCycles = cyclesByFile(bIx);
  const hCycles = cyclesByFile(hIx);
  const partOfOlder = (i: Issue): boolean => {
    const files = [...(hCycles.get(i.scope ?? '') ?? [])];
    const older = bCycles.get(files[0] ?? '');
    return !!older && files.every((f) => older.has(f));
  };
  const stillThere = (i: Issue): boolean => {
    const files = [...(bCycles.get(i.scope ?? '') ?? [])];
    return files.some((f) => files.some((g) => g !== f && hCycles.get(f)?.has(g)));
  };
  const pick = (ix: ModelIndex, other: Set<string>, same: (i: Issue) => boolean): IssueView[] =>
    ix
      .allIssues()
      .filter((i: Issue) => !other.has(i.id) && !(i.kind === 'import-cycle' && same(i)))
      .sort(compareIssuesBySeverity)
      .map((i) => issueView(ix, i));
  return { added: pick(hIx, bIds, partOfOlder), removed: pick(bIx, hIds, stillThere) };
}

// ---------------------------------------------------------------------------------------------
// git ref materialization
// ---------------------------------------------------------------------------------------------

/** Where the files of a ref were written. */
export interface GitCheckout {
  /** The temporary folder that holds the ref's files (the repository top level). Not a git worktree. */
  dir: string;
  /** The directory inside it that corresponds to the requested root (dir + root's repo prefix). */
  root: string;
  /** The resolved commit sha. */
  sha: string;
}

/**
 * Write the files of `ref` into a temporary folder, run `fn`, and always remove the folder (also on failure
 * and on a signal). Inside `fn` the folder sees the repository's node_modules (in memory, no link on disk).
 * Only reads the repository that contains `root`: no worktree, no checkout, no hooks, no filters.
 */
export async function withGitWorktree<T>(
  root: string,
  ref: string,
  fn: (checkout: GitCheckout) => Promise<T>,
  opts?: { onProgress?: (message: string) => void },
): Promise<T> {
  if (typeof ref !== 'string' || ref.trim() === '' || ref.startsWith('-') || /[\0\r\n]/.test(ref)) {
    throw new GitError(`invalid git ref: ${JSON.stringify(ref)}`);
  }
  const absRoot = path.resolve(root);
  const git = Git.open(absRoot);
  const top = path.resolve(await git.line('rev-parse', '--show-toplevel'));
  const prefix = (await git.line('rev-parse', '--show-prefix')).replace(/\/+$/, '');
  // The repository's git directories: they need not be below the work tree.
  const realRoot = realpathSync.native(absRoot);
  const gitDirs: string[] = [];
  for (const which of ['--git-dir', '--git-common-dir']) {
    // a git too old for --path-format echoes it and prints a path relative to the folder it works in
    const printed = await git.line('rev-parse', '--path-format=absolute', which);
    gitDirs.push(realpathSync.native(path.resolve(realRoot, printed.split(/\r?\n/).pop()!)));
  }
  let sha: string;
  try {
    sha = await git.line('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  } catch {
    const any = await git.line('rev-parse', '--all').catch(() => 'unknown');
    throw new GitError(any ? `unknown git ref: ${ref}` : `${top} has no commit yet, so there is no older state to compare with`);
  }
  if (!sha) throw new GitError(`unknown git ref: ${ref}`);

  const warn = (m: string): void => opts?.onProgress?.(m);
  const realTop = realpathSync.native(top);
  // the repository lay reads is never let through, wherever the home folder is
  const temp = TempFolder.create([realRoot, realTop, ...gitDirs]);
  try {
    const dir = path.join(temp.dir, path.basename(top) || 'repo');
    const checkoutRoot = prefix ? path.join(dir, ...prefix.split('/')) : dir;
    await fsp.mkdir(dir);
    warn(`reading ${ref} (${sha.slice(0, 12)}) from git`);
    // the index is the work tree's own (gitDirs[0]), the attributes belong to the repository (gitDirs[1])
    const indexFile = path.join(gitDirs[0], 'index');
    await materialize(git, sha, dir, { workTop: realTop, commonDir: gitDirs[1], indexFile, warn, check: () => temp.check() });
    temp.check();
    const result = await withNodeModules(dir, realTop, () => fn({ dir, root: checkoutRoot, sha }));
    await temp.settle();
    temp.check();
    return result;
  } finally {
    const problem = await temp.remove();
    if (problem) warn(`could not remove ${temp.dir}: ${problem}`);
  }
}

// The analyzer (and with it the TypeScript compiler) is loaded lazily, so importing this module
// for diffModels stays cheap.
async function loadAnalyzer(): Promise<(options: AnalyzeOptions) => Promise<Model>> {
  const mod = await import('../analyze/index.js');
  if (typeof mod.analyze !== 'function') throw new Error('src/analyze/index.ts does not export analyze()');
  return mod.analyze;
}

function replaceAll(s: string, find: string, repl: string): string {
  return find ? s.split(find).join(repl) : s;
}

/**
 * Analyze the files of `ref` (see withGitWorktree) with source "git:<ref>" and return the model. The
 * returned model's `root` (and rootName) are the real root, not the temporary folder.
 */
export async function analyzeGitRef(root: string, ref: string, options?: GitAnalyzeOptions): Promise<Model> {
  const absRoot = path.resolve(root);
  const o = options ?? {};
  return withGitWorktree(
    absRoot,
    ref,
    async (checkout) => {
      const analyze = await loadAnalyzer();
      const opts: AnalyzeOptions = { ...o, root: checkout.root, source: `git:${ref}` };
      // The repository top, spelled like the root (which may be reached through a junction).
      const up = path.relative(checkout.root, checkout.dir);
      const top = path.resolve(absRoot, up);
      if (o.tsconfig && path.isAbsolute(o.tsconfig)) {
        // Also one above the root but inside the repository: its ref version counts.
        const below = segmentsBelow(top, o.tsconfig);
        if (below?.length) opts.tsconfig = path.join(checkout.dir, ...below);
      }
      const model = await analyze(opts);
      const posix = (p: string): string => p.replace(/\\/g, '/');
      const usesPosix = typeof model.root === 'string' && !model.root.includes('\\');
      model.root = usesPosix ? posix(absRoot) : absRoot;
      model.rootName = path.basename(absRoot);
      model.source = `git:${ref}`;
      const fixPath = (s: string): string => {
        let out = replaceAll(replaceAll(s, checkout.root, absRoot), posix(checkout.root), posix(absRoot));
        out = replaceAll(replaceAll(out, checkout.dir, top), posix(checkout.dir), posix(top));
        return out;
      };
      // Printed types can name files (import("...")); they must read the same on both sides.
      for (const e of model.entities) if (e.signature) e.signature = fixPath(e.signature);
      if (Array.isArray(model.diagnostics)) {
        for (const d of model.diagnostics) {
          if (typeof d.message !== 'string') continue;
          d.message = fixPath(d.message);
        }
      }
      // v0.2 fields (may be absent while the analyzer lacks them): no temp checkout paths in messages.
      const v2 = model as Partial<Model>;
      if (Array.isArray(v2.issues)) for (const i of v2.issues) if (typeof i.message === 'string') i.message = fixPath(i.message);
      if (v2.typecheck && typeof v2.typecheck.reason === 'string') v2.typecheck.reason = fixPath(v2.typecheck.reason);
      return model;
    },
    { onProgress: o.onProgress },
  );
}
