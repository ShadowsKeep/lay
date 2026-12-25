/**
 * The analysis engine: full analysis (`init`) and incremental re-analysis (`update`).
 *
 * Facts are partitioned by origin file (file entity + symbols + relations whose evidence lives in
 * the file). The model = recomputed structure + union of partitions, so a fresh analysis and an
 * incrementally updated one go through the same assembly code.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import type { Diagnostic, EntityId, Model } from '../model/types.js';
import { compareStrings } from '../model/types.js';
import { VERSION } from '../version.js';
import { type ExtractEnv, type SymbolPass, collectRelations, collectSymbols, collectTypecheckIssues, pathAliasesOf } from './extract.js';
import { type TypecheckDecision, type TypecheckMode, decideTypecheck, dependenciesInstalled, typecheckInfo } from './issues.js';
import {
  type BuiltProgram,
  type Discovery,
  SourceFileCache,
  buildPrograms,
  discoverPrograms,
  discoverWorkspacePackages,
  isCandidateSourceFile,
} from './program.js';
import { PackageIndex } from './routes.js';
import { type Scope, createScope } from './scope.js';
import { type FilePartition, assembleModel } from './structure.js';
import {
  IS_WIN,
  LineIndex,
  absPosix,
  basename,
  hasSourceExtension,
  isDeclarationFile,
  isIgnoredRel,
  isJsFile,
  normalizeExcludes,
  pathKey,
  relativeTo,
  sha1Hex12,
  toPosix,
} from './util.js';
import { WorkspaceIndex } from './workspace.js';

export interface AnalyzeOptions {
  root: string; // absolute path of the repo/folder to analyze
  tsconfig?: string; // explicit tsconfig path (absolute or relative to root)
  exclude?: string[]; // extra glob-ish dir names / path prefixes to skip
  source?: string; // Model.source label, default "working tree"
  onProgress?: (message: string) => void;
  /**
   * Semantic diagnostics -> typecheck issues (unresolved-name, missing-member, call-mismatch).
   * 'auto' (default): on when dependencies are installed and the repo has <= 2500 files (tsconfig programs only).
   * 'on': always, every program. 'off': never.
   */
  typecheck?: TypecheckMode;
  /**
   * Root-relative directories (or globs) to analyze, from lay.config.json "include". Each included
   * directory gets its own program discovery (multi-repo); nothing outside becomes part of the model.
   */
  include?: string[];
  /**
   * Package names or patterns (`@scope/*`, `*`) whose issues are never marked as broken, from lay.config.json
   * "ignorePackages": see ./ignore-packages.ts.
   */
  ignorePackages?: string[];
  /**
   * The most source files one scan reads (lay.config.json "maxFiles"); a project with more is refused with a
   * message that says how to narrow it, instead of drawing a map of part of it. 0 = no limit. Default 50,000.
   */
  maxFiles?: number;
}

/** The default of AnalyzeOptions.maxFiles: far above an ordinary project, below what would exhaust a computer. */
export const DEFAULT_MAX_FILES = 50_000;

/** Tool version recorded in models (src/version.ts). */
export const ANALYZER_TOOL_VERSION = VERSION;

interface Owned {
  rel: string;
  key: string;
  sf: ts.SourceFile;
  programIndex: number;
}

interface Ownership {
  owned: Map<string, Owned>;
  relOfAbsKey: Map<string, string>;
  countByProgram: number[];
}

function relKey(rel: string): string {
  return IS_WIN ? rel.toLowerCase() : rel;
}

function partitionFacts(p: FilePartition): string {
  return JSON.stringify([p.file, p.symbols, p.relations, p.diagnostics, p.issues, p.typecheckIssues]);
}

/** A file whose edits can change other files' types without an import edge (scripts, augmentations). */
function affectsGlobalScope(sf: ts.SourceFile): boolean {
  if (!ts.isExternalModule(sf) && !(sf as { commonJsModuleIndicator?: unknown }).commonJsModuleIndicator) return true;
  return sf.statements.some(
    (st) => ts.isModuleDeclaration(st) && (ts.isStringLiteral(st.name) || (st.flags & ts.NodeFlags.GlobalAugmentation) !== 0),
  );
}

interface RunContext {
  discovery: Discovery;
  built: BuiltProgram[];
  ownership: Ownership;
  packages: PackageIndex;
  workspace: WorkspaceIndex;
  depsInstalled: boolean;
  decision: TypecheckDecision;
}

function publicFacts(p: FilePartition): string {
  return JSON.stringify([
    p.symbols.map((s) => [s.id, s.kind, s.signature, s.exported]),
    p.relations.filter((r) => r.kind === 'exports').map((r) => r.to),
    p.isModule,
  ]);
}

export class IncrementalAnalyzer {
  private readonly rootAbs: string;
  private readonly rootName: string;
  private readonly excludes: string[];
  private readonly cache = new SourceFileCache();
  private built: BuiltProgram[] = [];
  private discovery: Discovery | undefined;
  private partitions = new Map<string, FilePartition>();
  private model: Model | undefined;
  private decision: TypecheckDecision | undefined;
  private disposed = false;
  private readonly mode: TypecheckMode;
  private readonly scope: Scope | undefined;

  constructor(private readonly options: AnalyzeOptions) {
    this.rootAbs = absPosix(options.root);
    this.rootName = basename(this.rootAbs) || this.rootAbs;
    this.excludes = normalizeExcludes(options.exclude);
    this.mode = options.typecheck ?? 'auto';
    this.scope = createScope(options.include);
  }

  /** Refuse a project with more source files than the limit, before the compiler reads any of them. */
  private checkFileLimit(discovery: Discovery): void {
    const max = this.options.maxFiles ?? DEFAULT_MAX_FILES;
    if (!(max > 0)) return;
    const files = new Set<string>();
    for (const spec of discovery.specs) for (const f of spec.rootNames) files.add(relKey(f));
    if (files.size <= max) return;
    throw new Error(
      `This project has ${files.size.toLocaleString('en-US')} source files, more than the ${max.toLocaleString('en-US')} lay reads at once. ` +
        `Narrow what is scanned with "include" or "exclude" in lay.config.json, or raise the limit with "maxFiles" there (0 for no limit).`,
    );
  }

  private progress(message: string): void {
    try {
      this.options.onProgress?.(message);
    } catch {
      /* ignore */
    }
  }

  /** True if a path should trigger an update (source extension, not ignored). */
  isRelevant(absPath: string): boolean {
    const rel = relativeTo(this.rootAbs, absPosix(absPath));
    if (rel === undefined || rel === '') return false;
    if (!hasSourceExtension(rel)) return false;
    if (this.scope && !this.scope.file(rel)) return false;
    return !isIgnoredRel(rel, this.excludes, this.rootAbs);
  }

  dispose(): void {
    this.disposed = true;
    this.built = [];
    this.partitions.clear();
    this.cache.clear();
    this.model = undefined;
  }

  private computeOwnership(built: BuiltProgram[]): Ownership {
    const owned = new Map<string, Owned>();
    const relOfAbsKey = new Map<string, string>();
    const countByProgram = built.map(() => 0);
    const claim = (i: number, wanted?: (rel: string, fileName: string) => boolean) => {
      const b = built[i];
      for (const sf of b.program.getSourceFiles()) {
        if (!isCandidateSourceFile(b.program, sf)) continue;
        const rel = relativeTo(this.rootAbs, sf.fileName);
        if (rel === undefined || isIgnoredRel(rel, this.excludes, this.rootAbs)) continue;
        if (this.scope && !this.scope.file(rel)) continue;
        if (wanted && !wanted(rel, sf.fileName)) continue;
        const key = relKey(rel);
        const absKey = pathKey(sf.fileName);
        if (owned.has(key)) {
          if (!relOfAbsKey.has(absKey)) relOfAbsKey.set(absKey, owned.get(key)!.rel);
          continue;
        }
        owned.set(key, { rel, key, sf, programIndex: i });
        relOfAbsKey.set(absKey, rel);
        countByProgram[i]++;
      }
    };
    const all = built.map((_, i) => i);
    const top = all.filter((i) => built[i].spec.kind === 'tsconfig' && built[i].spec.nestedDir === undefined);
    // Deepest folder first, so a nested project owns its files before an enclosing one.
    const depth = (i: number) => (built[i].spec.nestedDir as string).split('/').filter(Boolean).length;
    const nested = all.filter((i) => built[i].spec.nestedDir !== undefined).sort((a, b) => depth(b) - depth(a));
    // Apps side by side: a file another program loads still belongs to the config that lists it, and
    // one no config lists to the app whose folder holds it (each resolves with that app's settings).
    const roots = new Map(all.map((i) => [i, new Set(built[i].spec.rootNames.map(pathKey))]));
    const listed = (i: number) => (_rel: string, fileName: string) => roots.get(i)!.has(pathKey(fileName));
    const ownFolder = (i: number) => (rel: string) => {
      const dir = built[i].spec.nestedDir as string;
      return dir === '' || rel.startsWith(`${dir}/`);
    };
    if (nested.length) for (const i of top) claim(i, listed(i));
    for (const i of nested) claim(i, (rel, fileName) => ownFolder(i)(rel) && listed(i)(rel, fileName));
    for (const i of nested) claim(i, listed(i));
    for (const i of nested) claim(i, ownFolder(i));
    for (const i of top) claim(i);
    // What is outside every app is nobody's: the inferred program, not whichever app imported it.
    const inferred = all.filter((i) => built[i].spec.kind === 'inferred');
    for (const i of inferred) claim(i, listed(i));
    for (const i of inferred) claim(i);
    for (const i of nested) claim(i);
    return { owned, relOfAbsKey, countByProgram };
  }

  private makeEnvs(ctx: RunContext, declMapOf: (rel: string) => Map<string, EntityId> | undefined): ExtractEnv[] {
    const getCanonical = (s: string) => (IS_WIN ? s.toLowerCase() : s);
    const { ownership } = ctx;
    return ctx.built.map((b) => {
      const options = b.program.getCompilerOptions();
      return {
        program: b.program,
        checker: b.program.getTypeChecker(),
        relOf: (fileName: string) => ownership.relOfAbsKey.get(pathKey(fileName)),
        declMapOf,
        moduleResolutionCache: ts.createModuleResolutionCache(this.rootAbs, getCanonical, options),
        moduleResolutionHost: ts.sys,
        pathAliases: pathAliasesOf(options),
        packages: ctx.packages,
        workspace: ctx.workspace,
        stripRoot: (m: string) => this.stripRoot(m),
      };
    });
  }

  /** Discover + build programs, ownership, package/workspace indexes and the typecheck decision. */
  private prepare(old?: BuiltProgram[]): RunContext {
    const discovery = discoverPrograms(this.rootAbs, this.options.tsconfig, this.excludes, this.scope);
    this.checkFileLimit(discovery);
    const { length } = discovery.specs;
    const quiet = this.model !== undefined || length < 20;
    const first = discovery.specs.slice(0, 3).map((s) => s.key).join(', ');
    if (!this.model) this.progress(`building ${length} ${length === 1 ? 'program' : 'programs'}: ${first}${length > 3 ? ` and ${length - 3} more` : ''}`);
    // Apps found in sub folders are type-checked with 'on' only (see typecheckEligible).
    if (this.mode !== 'on') for (const spec of discovery.specs) spec.shareGlobalTypes = spec.nestedDir !== undefined;
    // A folder with many apps takes minutes here.
    const built = buildPrograms(discovery.specs, this.cache, old, (count) => {
      if (!quiet && count % 10 === 0 && count < length) this.progress(`built ${count} of ${length} programs`);
    });
    const ownership = this.computeOwnership(built);
    const packages = new PackageIndex(this.rootAbs);
    // A scoped scan of a monorepo still knows the names of its other workspace packages.
    const outside = this.scope ? discoverWorkspacePackages(this.rootAbs, this.excludes) : [];
    const workspace = new WorkspaceIndex(this.rootAbs, discovery.packageDirs, packages, outside);
    const depsInstalled = dependenciesInstalled(this.rootAbs, discovery.packageDirs, packages);
    const decision = decideTypecheck(this.mode, depsInstalled, ownership.owned.size);
    return { discovery, built, ownership, packages, workspace, depsInstalled, decision };
  }

  /** True if semantic diagnostics are computed for this owned file. */
  private typecheckEligible(ctx: RunContext, key: string): boolean {
    if (!ctx.decision.enabled) return false;
    const o = ctx.ownership.owned.get(key);
    if (!o) return false;
    const spec = ctx.built[o.programIndex].spec;
    // 'auto' checks the projects the root names, not the ones found by looking through its sub folders:
    // whether each of those is installed, and with which TypeScript, is not something lay can tell.
    if (this.mode === 'auto' && (spec.kind !== 'tsconfig' || spec.nestedDir !== undefined)) return false;
    if (isDeclarationFile(o.rel)) return false;
    if (isJsFile(o.rel)) {
      const pragma = (o.sf as { checkJsDirective?: { enabled: boolean } }).checkJsDirective;
      if (pragma ? !pragma.enabled : !spec.checkJs) return false;
    }
    return true;
  }

  /** Typecheck issues for `keys` (after their extraction, so the checker does not influence printed signatures). */
  private typecheck(keys: string[], ctx: RunContext, envs: ExtractEnv[], passes: Map<string, SymbolPass>, parts: Map<string, FilePartition>): number {
    const t0 = Date.now();
    let n = 0;
    for (const key of keys) {
      const part = parts.get(key);
      if (!part) continue;
      part.typecheckIssues = [];
      part.typechecked = false;
      if (!this.typecheckEligible(ctx, key)) continue;
      const o = ctx.ownership.owned.get(key)!;
      const pass = passes.get(key);
      if (!pass) continue;
      try {
        part.typecheckIssues = collectTypecheckIssues(o.sf, pass, envs[o.programIndex]);
      } catch {
        part.typecheckIssues = [];
      }
      part.typechecked = true;
      n++;
    }
    if (n) this.progress(`typecheck: ${n} ${n === 1 ? 'file' : 'files'} in ${Date.now() - t0} ms`);
    return n;
  }

  private globalDiagnostics(ctx: RunContext): Diagnostic[] {
    const { discovery, ownership } = ctx;
    const out: Diagnostic[] = [];
    discovery.specs.forEach((spec, i) => {
      const n = ownership.countByProgram[i] ?? 0;
      if (spec.kind === 'tsconfig') {
        const files = `${n} ${n === 1 ? 'file' : 'files'}`;
        out.push({ level: 'info', message: `TypeScript settings for ${files}`, file: spec.configRel });
        for (const e of spec.errors) out.push({ level: 'warn', message: e, file: spec.configRel });
      } else {
        const where = spec.key.startsWith('(inferred) ') ? ` in ${spec.key.slice('(inferred) '.length)}` : '';
        out.push({ level: 'info', message: `${n === 1 ? `1 file${where} has` : `${n} files${where} have`} no tsconfig.json: read with the usual settings` });
      }
    });
    if (this.mode === 'auto' && ctx.decision.enabled && discovery.specs.some((s, i) => s.nestedDir !== undefined && ownership.countByProgram[i])) {
      out.push({ level: 'info', message: 'apps found in sub folders are not typechecked (list a folder under "include" in lay.config.json to typecheck it)' });
    }
    for (const w of discovery.warnings ?? []) out.push({ level: 'warn', message: w });
    return out;
  }

  private stripRoot(msg: string): string {
    const r = this.rootAbs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const r2 = this.rootAbs.replace(/\//g, '\\').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return msg.replace(new RegExp(r + '/?', 'gi'), '').replace(new RegExp(r2 + '\\\\?', 'gi'), '').replace(/\r?\n/g, ' ');
  }

  /** Extract facts for `keys`: pass 1 for all, then pass 2 for all. */
  private extract(
    keys: string[],
    ownership: Ownership,
    envs: ExtractEnv[],
    passes: Map<string, SymbolPass>,
  ): Map<string, FilePartition> {
    const out = new Map<string, FilePartition>();
    const failed = new Map<string, string>();
    for (const key of keys) {
      const o = ownership.owned.get(key)!;
      try {
        passes.set(key, collectSymbols(o.sf, o.rel, envs[o.programIndex].checker));
      } catch (e) {
        failed.set(key, this.stripRoot(String((e as Error)?.message ?? e)));
        passes.delete(key);
      }
    }
    for (const key of keys) {
      const o = ownership.owned.get(key)!;
      const pass = passes.get(key);
      const absPath = toPosix(o.sf.fileName);
      if (!pass) {
        const lines = new LineIndex(o.sf.text);
        const lastLine = Math.max(1, lines.lineCount);
        out.set(key, {
          rel: o.rel,
          absPath,
          file: {
            id: `file:${o.rel}`,
            kind: 'file',
            name: basename(o.rel),
            file: o.rel,
            range: { start: { line: 1, col: 1 }, end: { line: lastLine, col: lines.lineText(lastLine - 1).length + 1 } },
            hash: sha1Hex12(o.sf.text),
            loc: lines.lineCount,
          },
          symbols: [],
          relations: [],
          diagnostics: [{ level: 'warn', message: `failed to analyze: ${failed.get(key) ?? 'unknown error'}`, file: o.rel }],
          issues: [],
          typecheckIssues: [],
          typechecked: false,
          affectsGlobal: affectsGlobalScope(o.sf),
          declMap: new Map(),
          imports: [],
          hasUnresolved: false,
          isModule: true,
          programIndex: o.programIndex,
        });
        continue;
      }
      let rp: ReturnType<typeof collectRelations>;
      const diagnostics: Diagnostic[] = [];
      try {
        rp = collectRelations(o.sf, pass, envs[o.programIndex]);
      } catch (e) {
        rp = { relations: [], diagnostics: [], issues: [], imports: [], hasUnresolved: false };
        diagnostics.push({ level: 'warn', message: `failed to analyze: ${this.stripRoot(String((e as Error)?.message ?? e))}`, file: o.rel });
      }
      out.set(key, {
        rel: o.rel,
        absPath,
        file: pass.file,
        symbols: pass.symbols,
        relations: rp.relations,
        diagnostics: [...rp.diagnostics, ...diagnostics],
        issues: rp.issues,
        typecheckIssues: [],
        typechecked: false,
        affectsGlobal: affectsGlobalScope(o.sf),
        declMap: pass.declMap,
        imports: rp.imports,
        hasUnresolved: rp.hasUnresolved,
        isModule: pass.isModule,
        programIndex: o.programIndex,
      });
    }
    return out;
  }

  /** Why 'auto' checked no file: it checks only what a tsconfig.json of the project itself lists. */
  private uncheckedReason(ctx: RunContext): string | undefined {
    if (this.mode !== 'auto') return undefined;
    const { specs } = ctx.discovery;
    const read = specs.filter((_, i) => ctx.ownership.countByProgram[i]);
    if (!read.length || read.some((s) => s.kind === 'tsconfig' && s.nestedDir === undefined)) return undefined;
    return read.some((s) => s.nestedDir !== undefined)
      ? 'the apps are in sub folders; pass --typecheck on to check them'
      : 'no tsconfig.json; pass --typecheck on to check anyway';
  }

  private assemble(ctx: RunContext): Model {
    const partitions = Array.from(this.partitions.values());
    const files = partitions.filter((p) => p.typechecked).length;
    return assembleModel({
      rootAbs: this.rootAbs,
      rootName: this.rootName,
      source: this.options.source ?? 'working tree',
      toolVersion: ANALYZER_TOOL_VERSION,
      tsconfigs: ctx.discovery.specs.filter((s) => s.kind === 'tsconfig').map((s) => s.configRel as string),
      packageDirs: ctx.discovery.packageDirs,
      partitions,
      globalDiagnostics: this.globalDiagnostics(ctx),
      typecheck: typecheckInfo(ctx.decision, files, this.uncheckedReason(ctx)),
      dependenciesInstalled: ctx.depsInstalled,
      ...(this.options.ignorePackages?.length ? { ignorePackages: this.options.ignorePackages } : {}),
    });
  }

  /** Full analysis; keeps Program + per-file fact partitions for later updates. */
  async init(): Promise<Model> {
    if (this.disposed) throw new Error('IncrementalAnalyzer disposed');
    const t0 = Date.now();
    this.progress(`discovering programs in ${this.rootName}`);
    const ctx = this.prepare();
    const { ownership } = ctx;
    this.progress(`programs built in ${Date.now() - t0} ms; ${ownership.owned.size} files`);
    this.progress(
      ctx.decision.enabled ? `typecheck: on (${this.mode})` : `typecheck: off (${ctx.decision.reason ?? this.mode})`,
    );
    const passes = new Map<string, SymbolPass>();
    const envs = this.makeEnvs(ctx, (rel) => passes.get(relKey(rel))?.declMap);
    const keys = Array.from(ownership.owned.keys()).sort(compareStrings);
    const t1 = Date.now();
    const parts = this.extract(keys, ownership, envs, passes);
    this.progress(`extracted facts in ${Date.now() - t1} ms`);
    this.typecheck(keys, ctx, envs, passes, parts);
    this.partitions = parts;
    this.built = ctx.built;
    this.discovery = ctx.discovery;
    this.decision = ctx.decision;
    this.model = this.assemble(ctx);
    this.progress(`analysis done in ${Date.now() - t0} ms`);
    return this.model;
  }

  /**
   * Absolute paths of changed/added/deleted files. Re-extracts the changed files plus the files
   * that import them (and files whose relations point into them), propagating to further
   * importers while a re-extracted file's public facts change. Rebuilds structure.
   */
  async update(changedAbsPaths: string[]): Promise<{ model: Model; changedFiles: string[] }> {
    if (this.disposed) throw new Error('IncrementalAnalyzer disposed');
    if (!this.model || !this.discovery) {
      const model = await this.init();
      return { model, changedFiles: model.entities.filter((e) => e.kind === 'file').map((e) => e.file as string) };
    }
    const relevant = Array.from(new Set(changedAbsPaths.map((p) => absPosix(p)).filter((p) => this.isRelevant(p))));
    if (!relevant.length) return { model: this.model, changedFiles: [] };
    const relevantKeys = new Set(relevant.map((p) => relKey(relativeTo(this.rootAbs, p) as string)));
    for (const p of relevant) this.cache.invalidate(p);

    const oldBuilt = this.built;
    const oldPartitions = this.partitions;
    const prevTypecheck = this.decision?.enabled ?? false;
    // A reused program keeps "cannot find" answers, and among apps side by side a new file may be one
    // that only another app's program asked for: look everything up again.
    const created =
      oldBuilt.some((b) => b.spec.nestedDir !== undefined) &&
      relevant.some((p) => {
        const rel = relativeTo(this.rootAbs, p);
        return rel !== undefined && !oldPartitions.has(relKey(rel)) && fs.existsSync(p);
      });
    const ctx = this.prepare(created ? undefined : oldBuilt);
    const { discovery, built, ownership } = ctx;
    // What a file's program is configured with, and for loose files which declarations they can see.
    const settings = (b: BuiltProgram) =>
      JSON.stringify([b.spec.key, b.spec.options, b.spec.kind === 'inferred' ? b.spec.rootNames.filter(isDeclarationFile) : []]);
    const typecheckOn = ctx.decision.enabled;

    const added = new Set<string>();
    const deleted = new Set<string>();
    const modified = new Set<string>();
    for (const key of ownership.owned.keys()) if (!oldPartitions.has(key)) added.add(key);
    for (const key of oldPartitions.keys()) if (!ownership.owned.has(key)) deleted.add(key);
    for (const [key, o] of ownership.owned) {
      const old = oldPartitions.get(key);
      if (!old) continue;
      // A tsconfig that appeared, went or changed gives a file other settings.
      if (old.programIndex !== o.programIndex || old.rel !== o.rel || settings(oldBuilt[old.programIndex]) !== settings(built[o.programIndex])) {
        modified.add(key);
        continue;
      }
      if (relevantKeys.has(key) && sha1Hex12(o.sf.text) !== old.file.hash) modified.add(key);
    }

    this.built = built;
    this.discovery = discovery;
    this.decision = ctx.decision;
    if (!added.size && !deleted.size && !modified.size && typecheckOn === prevTypecheck) {
      return { model: this.model, changedFiles: [] };
    }
    const changedSet = new Set<string>([...added, ...deleted, ...modified]);

    // Reverse indexes over the previous partitions.
    const importers = new Map<string, Set<string>>();
    const addImporter = (target: string, from: string) => {
      let s = importers.get(target);
      if (!s) importers.set(target, (s = new Set()));
      s.add(from);
    };
    const referrers = new Map<string, Set<string>>();
    for (const [key, p] of oldPartitions) {
      for (const imp of p.imports) addImporter(relKey(imp), key);
      for (const r of p.relations) {
        const to = r.to;
        let targetRel: string | undefined;
        if (to.startsWith('file:')) targetRel = to.slice(5);
        else if (to.startsWith('sym:')) targetRel = to.slice(4, to.indexOf('#'));
        if (targetRel === undefined) continue;
        const tk = relKey(targetRel);
        if (tk === key) continue;
        let s = referrers.get(tk);
        if (!s) referrers.set(tk, (s = new Set()));
        s.add(key);
      }
    }

    let wave = new Set<string>([...modified, ...added]);
    for (const c of changedSet) {
      for (const k of importers.get(c) ?? []) wave.add(k);
      for (const k of referrers.get(c) ?? []) wave.add(k);
    }
    if (added.size || deleted.size) for (const [key, p] of oldPartitions) if (p.hasUnresolved) wave.add(key);
    // A global (non-module) script can be referenced from anywhere without an import.
    let global = false;
    for (const k of [...modified, ...deleted]) if (oldPartitions.get(k) && !oldPartitions.get(k)!.isModule) global = true;
    for (const k of added) {
      const sf = ownership.owned.get(k)!.sf;
      if (!ts.isExternalModule(sf) && !(sf as { commonJsModuleIndicator?: unknown }).commonJsModuleIndicator) global = true;
    }
    if (typecheckOn) {
      // Augmentations (`declare global`, `declare module 'x'`) change other files' types without import edges.
      for (const k of [...modified, ...deleted]) if (oldPartitions.get(k)?.affectsGlobal) global = true;
      for (const k of [...modified, ...added]) if (affectsGlobalScope(ownership.owned.get(k)!.sf)) global = true;
      // Typecheck just turned on: every file needs its diagnostics.
      if (!prevTypecheck) global = true;
    }
    if (global) wave = new Set(ownership.owned.keys());

    const newPartitions = new Map<string, FilePartition>();
    for (const [key, p] of oldPartitions) {
      if (deleted.has(key) || modified.has(key)) continue;
      // Typecheck turned off: drop the kept partitions' typecheck issues.
      newPartitions.set(key, typecheckOn || !p.typechecked ? p : { ...p, typecheckIssues: [], typechecked: false });
    }
    const passes = new Map<string, SymbolPass>();
    const envs = this.makeEnvs(ctx, (rel) => {
      const k = relKey(rel);
      return passes.get(k)?.declMap ?? newPartitions.get(k)?.declMap;
    });

    const done = new Set<string>();
    const reextracted: string[] = [];
    let queue = Array.from(wave)
      .filter((k) => ownership.owned.has(k))
      .sort(compareStrings);
    let rounds = 0;
    while (queue.length) {
      rounds++;
      const parts = this.extract(queue, ownership, envs, passes);
      const next = new Set<string>();
      for (const key of queue) {
        const part = parts.get(key)!;
        const old = oldPartitions.get(key);
        newPartitions.set(key, part);
        done.add(key);
        reextracted.push(key);
        for (const imp of part.imports) addImporter(relKey(imp), key);
        // With typecheck on, every importer is re-checked (transitive reverse-import closure): a removed member
        // surfaces in files that reach it through barrels even when no public fact of the barrel changed.
        let propagate = typecheckOn || changedSet.has(key);
        if (!propagate && old) {
          propagate = publicFacts(old) !== publicFacts(part) || this.typeFingerprintChanged(oldBuilt, built, old, part);
        }
        if (propagate) for (const k of importers.get(key) ?? []) if (!done.has(k) && ownership.owned.has(k)) next.add(k);
      }
      // Deleted files: their importers were already in the first wave.
      queue = Array.from(next)
        .filter((k) => !done.has(k))
        .sort(compareStrings);
    }

    if (typecheckOn) this.typecheck(reextracted, ctx, envs, passes, newPartitions);

    const changedFiles = new Set<string>();
    for (const k of deleted) changedFiles.add(oldPartitions.get(k)!.rel);
    if (!typecheckOn && prevTypecheck) {
      for (const [k, p] of oldPartitions) if (p.typecheckIssues.length && newPartitions.has(k)) changedFiles.add(p.rel);
    }
    for (const k of reextracted) {
      const now = newPartitions.get(k)!;
      const old = oldPartitions.get(k);
      if (!old || partitionFacts(old) !== partitionFacts(now)) changedFiles.add(now.rel);
    }

    this.partitions = newPartitions;
    this.model = this.assemble(ctx);
    this.progress(`update: ${changedSet.size} changed, ${reextracted.length} re-extracted in ${rounds} ${rounds === 1 ? 'round' : 'rounds'}`);
    return { model: this.model, changedFiles: Array.from(changedFiles).sort(compareStrings) };
  }

  /** Compare the printed types of a module's value exports in the old vs new program. */
  private typeFingerprintChanged(oldBuilt: BuiltProgram[], built: BuiltProgram[], old: FilePartition, now: FilePartition): boolean {
    const fp = (b: BuiltProgram | undefined, absPath: string): string | undefined => {
      if (!b) return undefined;
      const sf = b.program.getSourceFile(absPath) ?? b.program.getSourceFile(path.resolve(absPath));
      if (!sf) return undefined;
      const checker = b.program.getTypeChecker();
      try {
        const modSym = checker.getSymbolAtLocation(sf);
        if (!modSym) return '';
        const parts: string[] = [];
        for (const s of checker.getExportsOfModule(modSym)) {
          let target = s;
          if (target.flags & ts.SymbolFlags.Alias) target = checker.getAliasedSymbol(target);
          if (!(target.flags & ts.SymbolFlags.Value)) continue;
          parts.push(`${String(s.escapedName)}:${checker.typeToString(checker.getTypeOfSymbolAtLocation(target, sf))}`);
        }
        return parts.join('\n');
      } catch {
        return undefined;
      }
    };
    const a = fp(oldBuilt[old.programIndex], old.absPath);
    const b = fp(built[now.programIndex], now.absPath);
    return a === undefined || b === undefined || a !== b;
  }
}

/** Full analysis of a root. Never writes inside the analyzed root. */
export async function analyze(options: AnalyzeOptions): Promise<Model> {
  const a = new IncrementalAnalyzer(options);
  try {
    return await a.init();
  } finally {
    a.dispose();
  }
}
