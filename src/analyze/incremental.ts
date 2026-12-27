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
  type Discovery,
  type ProgramFile,
  type ProgramSpec,
  Programs,
  SourceFileCache,
  affectsGlobalScope,
  discoverPrograms,
  discoverWorkspacePackages,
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
  /**
   * How much memory (MB) may be in use before lay stops holding the programs of all apps at once and reads one at a
   * time. The map is the same; an update takes longer. Default: a quarter of what Node allows the thread. 0 = always.
   */
  holdMb?: number;
}

/** The default of AnalyzeOptions.maxFiles: far above an ordinary project, below what would exhaust a computer. */
export const DEFAULT_MAX_FILES = 50_000;

/** Tool version recorded in models (src/version.ts). */
export const ANALYZER_TOOL_VERSION = VERSION;

interface Owned {
  rel: string;
  key: string;
  file: ProgramFile;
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

/** One program, opened to read its files. */
interface Reader {
  program: ts.Program;
  spec: ProgramSpec;
  /** What the first pass over a file found, for the second. Holds on to the program's files. */
  passes: Map<string, SymbolPass>;
  env: ExtractEnv;
}

const LET_GO = 'the programs of this folder do not fit in memory together: reading them one at a time';

interface RunContext {
  discovery: Discovery;
  programs: Programs;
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

/** `keys` by the program that owns them, in the order of the programs. */
function byProgram(keys: Iterable<string>, ownership: Ownership): Array<[number, string[]]> {
  const groups = new Map<number, string[]>();
  for (const key of keys) {
    const i = ownership.owned.get(key)!.programIndex;
    const group = groups.get(i);
    if (group) group.push(key);
    else groups.set(i, [key]);
  }
  return Array.from(groups).sort((a, b) => a[0] - b[0]);
}

export class IncrementalAnalyzer {
  private readonly rootAbs: string;
  private readonly rootName: string;
  private readonly excludes: string[];
  private readonly cache = new SourceFileCache();
  private programs: Programs | undefined;
  private discovery: Discovery | undefined;
  private partitions = new Map<string, FilePartition>();
  private model: Model | undefined;
  private decision: TypecheckDecision | undefined;
  private disposed = false;
  /** Source files that are there and in no program, a build tool's settings mostly (relKey). */
  private readonly outside = new Set<string>();
  private toldLetGo = false;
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
    this.programs?.drop();
    this.programs = undefined;
    this.partitions.clear();
    this.cache.clear();
    this.model = undefined;
  }

  private computeOwnership(programs: Programs): Ownership {
    const { specs } = programs;
    const owned = new Map<string, Owned>();
    const relOfAbsKey = new Map<string, string>();
    const countByProgram = specs.map(() => 0);
    // The files of each program that can be part of the map.
    const files = specs.map((_, i) =>
      programs.files(i).own.flatMap((file) => {
        const rel = relativeTo(this.rootAbs, file.name);
        if (rel === undefined || isIgnoredRel(rel, this.excludes, this.rootAbs)) return [];
        if (this.scope && !this.scope.file(rel)) return [];
        return [{ rel, key: relKey(rel), file }];
      }),
    );
    const claim = (i: number, wanted?: (rel: string, absKey: string) => boolean) => {
      for (const { rel, key, file } of files[i]) {
        if (wanted && !wanted(rel, file.key)) continue;
        const owner = owned.get(key);
        if (owner) {
          if (!relOfAbsKey.has(file.key)) relOfAbsKey.set(file.key, owner.rel);
          continue;
        }
        owned.set(key, { rel, key, file, programIndex: i });
        relOfAbsKey.set(file.key, rel);
        countByProgram[i]++;
      }
    };
    const all = specs.map((_, i) => i);
    const top = all.filter((i) => specs[i].kind === 'tsconfig' && specs[i].nestedDir === undefined);
    // Deepest folder first, so a nested project owns its files before an enclosing one.
    const depth = (i: number) => (specs[i].nestedDir as string).split('/').filter(Boolean).length;
    const nested = all.filter((i) => specs[i].nestedDir !== undefined).sort((a, b) => depth(b) - depth(a));
    // Apps side by side: a file another program loads still belongs to the config that lists it, and
    // one no config lists to the app whose folder holds it (each resolves with that app's settings).
    const roots = new Map(all.map((i) => [i, new Set(specs[i].rootNames.map(pathKey))]));
    const listed = (i: number) => (_rel: string, absKey: string) => roots.get(i)!.has(absKey);
    const ownFolder = (i: number) => (rel: string) => {
      const dir = specs[i].nestedDir as string;
      return dir === '' || rel.startsWith(`${dir}/`);
    };
    if (nested.length) for (const i of top) claim(i, listed(i));
    for (const i of nested) claim(i, (rel, absKey) => ownFolder(i)(rel) && listed(i)(rel, absKey));
    for (const i of nested) claim(i, listed(i));
    for (const i of nested) claim(i, ownFolder(i));
    for (const i of top) claim(i);
    // What is outside every app is nobody's: the inferred program, not whichever app imported it.
    const inferred = all.filter((i) => specs[i].kind === 'inferred');
    for (const i of inferred) claim(i, listed(i));
    for (const i of inferred) claim(i);
    for (const i of nested) claim(i);
    return { owned, relOfAbsKey, countByProgram };
  }

  private envOf(ctx: RunContext, program: ts.Program, declMapOf: (rel: string) => Map<string, EntityId> | undefined): ExtractEnv {
    const getCanonical = (s: string) => (IS_WIN ? s.toLowerCase() : s);
    const options = program.getCompilerOptions();
    return {
      program,
      checker: program.getTypeChecker(),
      relOf: (fileName: string) => ctx.ownership.relOfAbsKey.get(pathKey(fileName)),
      declMapOf,
      moduleResolutionCache: ts.createModuleResolutionCache(this.rootAbs, getCanonical, options),
      moduleResolutionHost: ts.sys,
      pathAliases: pathAliasesOf(options),
      packages: ctx.packages,
      workspace: ctx.workspace,
      stripRoot: (m: string) => this.stripRoot(m),
    };
  }

  /**
   * The ids of the declarations in a file that another program owns, from this program's own copy of it: the other
   * program may not have been read yet, or be gone already.
   */
  private declarationsIn(ctx: RunContext, program: ts.Program): (rel: string) => Map<string, EntityId> | undefined {
    const known = new Map<string, Map<string, EntityId> | undefined>();
    return (rel) => {
      if (known.has(rel)) return known.get(rel);
      const o = ctx.ownership.owned.get(relKey(rel));
      const sf = o && program.getSourceFile(o.file.name);
      let map: Map<string, EntityId> | undefined;
      try {
        map = sf && collectSymbols(sf, o.rel).declMap;
      } catch {
        map = undefined;
      }
      known.set(rel, map);
      return map;
    };
  }

  /** Discover + build programs, ownership, package/workspace indexes and the typecheck decision. */
  private prepare(earlier: { old?: Programs; changed?: ReadonlySet<string>; created?: boolean; afresh?: boolean } = {}): RunContext {
    const discovery = discoverPrograms(this.rootAbs, this.options.tsconfig, this.excludes, this.scope);
    this.checkFileLimit(discovery);
    const { length } = discovery.specs;
    const quiet = this.model !== undefined || length < 20;
    const first = discovery.specs.slice(0, 3).map((s) => s.key).join(', ');
    if (!this.model) this.progress(`building ${length} ${length === 1 ? 'program' : 'programs'}: ${first}${length > 3 ? ` and ${length - 3} more` : ''}`);
    // Apps found in sub folders are type-checked with 'on' only (see typecheckEligible).
    if (this.mode !== 'on') for (const spec of discovery.specs) spec.shareGlobalTypes = spec.nestedDir !== undefined;
    if (!this.model) this.findOutside(discovery);
    const { old, changed, created, afresh } = earlier;
    const programs = new Programs(discovery.specs, this.cache, this.options.holdMb, { ...(old ? { old } : {}), ...(changed ? { changed } : {}), ...(afresh ? { afresh } : {}) });
    // Those that were let go need not all be built again.
    if (old && old.held.length < old.specs.length) {
      const kept = created ? 0 : programs.adopt(old, changed ?? new Set());
      this.progress(`read again: ${length - kept} of ${length} programs`);
    }
    // A folder with many apps takes minutes here.
    for (let i = 0; i < length; i++) {
      this.sayLetGo(programs, () => programs.files(i));
      if (!quiet && (i + 1) % 10 === 0 && i + 1 < length) this.progress(`built ${i + 1} of ${length} programs`);
    }
    const ownership = this.computeOwnership(programs);
    const packages = new PackageIndex(this.rootAbs);
    // A scoped scan of a monorepo still knows the names of its other workspace packages.
    const outside = this.scope ? discoverWorkspacePackages(this.rootAbs, this.excludes) : [];
    const workspace = new WorkspaceIndex(this.rootAbs, discovery.packageDirs, packages, outside);
    const depsInstalled = dependenciesInstalled(this.rootAbs, discovery.packageDirs, packages);
    const decision = decideTypecheck(this.mode, depsInstalled, ownership.owned.size);
    return { discovery, programs, ownership, packages, workspace, depsInstalled, decision };
  }

  /** The source files beside those that the programs begin with: one that is saved later and is not among these is new. */
  private findOutside({ specs, packageDirs }: Discovery): void {
    const listed = new Set(specs.flatMap((s) => s.rootNames.map(pathKey)));
    const folders = new Set([this.rootAbs, ...packageDirs.map((dir) => absPosix(path.resolve(this.rootAbs, dir)))]);
    for (const spec of specs) for (const name of [...spec.rootNames, ...(spec.configPath ? [spec.configPath] : [])]) folders.add(name.slice(0, name.lastIndexOf('/')));
    for (const folder of folders) {
      let names: string[];
      try {
        names = fs.readdirSync(folder);
      } catch {
        continue;
      }
      for (const name of names) {
        const file = `${folder}/${name}`;
        const rel = hasSourceExtension(name) && !listed.has(pathKey(file)) ? relativeTo(this.rootAbs, file) : undefined;
        if (rel) this.outside.add(relKey(rel));
      }
    }
  }

  /**
   * True if files of this program can be type-checked. 'auto' checks the projects the root names, not the ones found by
   * looking through its sub folders: whether each of those is installed, and with which TypeScript, is not something lay
   * can tell.
   */
  private checksTypesOf(spec: ProgramSpec): boolean {
    return this.mode !== 'auto' || (spec.kind === 'tsconfig' && spec.nestedDir === undefined);
  }

  /** True if semantic diagnostics are computed for this owned file. */
  private typecheckEligible(o: Owned, sf: ts.SourceFile, spec: ProgramSpec): boolean {
    if (!this.checksTypesOf(spec)) return false;
    if (isDeclarationFile(o.rel)) return false;
    if (isJsFile(o.rel)) {
      const pragma = (sf as { checkJsDirective?: { enabled: boolean } }).checkJsDirective;
      if (pragma ? !pragma.enabled : !spec.checkJs) return false;
    }
    return true;
  }

  /** Say so, once, when a build shows that the programs do not fit in memory together. */
  private sayLetGo<T>(programs: Programs, build: () => T): T {
    const result = build();
    if (programs.letGo && !this.toldLetGo) {
      this.toldLetGo = true;
      this.progress(LET_GO);
    }
    return result;
  }

  /** What reading files of program `i` takes. `known`: the declarations of files read before. */
  private open(ctx: RunContext, i: number, known: (key: string) => Map<string, EntityId> | undefined): Reader {
    const program = this.sayLetGo(ctx.programs, () => ctx.programs.at(i));
    const passes = new Map<string, SymbolPass>();
    const elsewhere = this.declarationsIn(ctx, program);
    const env = this.envOf(ctx, program, (rel) => {
      const key = relKey(rel);
      return passes.get(key)?.declMap ?? known(key) ?? elsewhere(rel);
    });
    return { program, spec: ctx.programs.specs[i], passes, env };
  }

  /** Typecheck issues for `keys` (after their extraction, so the checker does not influence printed signatures). Returns how many files. */
  private typecheck(keys: string[], ctx: RunContext, { program, spec, passes, env }: Reader, parts: Map<string, FilePartition>): number {
    let n = 0;
    for (const key of keys) {
      const part = parts.get(key);
      if (!part) continue;
      part.typecheckIssues = [];
      part.typechecked = false;
      if (!ctx.decision.enabled) continue;
      const o = ctx.ownership.owned.get(key)!;
      const sf = program.getSourceFile(o.file.name);
      if (!sf || !this.typecheckEligible(o, sf, spec)) continue;
      try {
        // An update checks at its end, when what the extraction knew of the file may be gone.
        const pass = passes.get(key) ?? collectSymbols(sf, o.rel, env.checker);
        part.typecheckIssues = collectTypecheckIssues(sf, pass, env);
      } catch {
        part.typecheckIssues = [];
      }
      part.typechecked = true;
      n++;
    }
    return n;
  }

  private sayTypechecked(files: number, ms: number): void {
    if (files) this.progress(`typecheck: ${files} ${files === 1 ? 'file' : 'files'} in ${ms} ms`);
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

  /** Extract facts for `keys`, files of one program: pass 1 for all, then pass 2 for all. A file that is gone gets none. */
  private extract(keys: string[], ownership: Ownership, { program, passes, env }: Reader): Map<string, FilePartition> {
    const out = new Map<string, FilePartition>();
    const failed = new Map<string, string>();
    const files: Array<{ key: string; o: Owned; sf: ts.SourceFile }> = [];
    for (const key of keys) {
      const o = ownership.owned.get(key)!;
      const sf = program.getSourceFile(o.file.name);
      if (sf) files.push({ key, o, sf });
    }
    for (const { key, o, sf } of files) {
      try {
        passes.set(key, collectSymbols(sf, o.rel, env.checker));
      } catch (e) {
        failed.set(key, this.stripRoot(String((e as Error)?.message ?? e)));
        passes.delete(key);
      }
    }
    for (const { key, o, sf } of files) {
      const pass = passes.get(key);
      const absPath = toPosix(sf.fileName);
      if (!pass) {
        const lines = new LineIndex(sf.text);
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
            hash: sha1Hex12(sf.text),
            loc: lines.lineCount,
          },
          symbols: [],
          relations: [],
          diagnostics: [{ level: 'warn', message: `failed to analyze: ${failed.get(key) ?? 'unknown error'}`, file: o.rel }],
          issues: [],
          typecheckIssues: [],
          typechecked: false,
          affectsGlobal: affectsGlobalScope(sf),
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
        rp = collectRelations(sf, pass, env);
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
        affectsGlobal: affectsGlobalScope(sf),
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
    const keys = Array.from(ownership.owned.keys()).sort(compareStrings);
    const groups = byProgram(keys, ownership);
    const parts = new Map<string, FilePartition>();
    let readMs = 0;
    let checkMs = 0;
    let checked = 0;
    groups.forEach(([i, own], n) => {
      const t1 = Date.now();
      const reader = this.open(ctx, i, (key) => parts.get(key)?.declMap);
      for (const [key, part] of this.extract(own, ownership, reader)) parts.set(key, part);
      const t2 = Date.now();
      checked += this.typecheck(own, ctx, reader, parts);
      readMs += t2 - t1;
      checkMs += Date.now() - t2;
      if (groups.length >= 20 && (n + 1) % 10 === 0 && n + 1 < groups.length) this.progress(`read ${n + 1} of ${groups.length} programs`);
    });
    this.progress(`extracted facts in ${readMs} ms`);
    this.sayTypechecked(checked, checkMs);
    this.partitions = new Map(keys.flatMap((key) => (parts.has(key) ? [[key, parts.get(key)!]] : [])));
    this.programs = ctx.programs;
    this.programs.settle();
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
    const first = await this.updateOnce(changedAbsPaths);
    if (this.disposed || !this.programs?.moved.size) return first;
    // Whose files are whose was decided with what those programs loaded before.
    const then = await this.updateOnce(changedAbsPaths);
    return { model: then.model, changedFiles: Array.from(new Set([...first.changedFiles, ...then.changedFiles])).sort(compareStrings) };
  }

  private async updateOnce(changedAbsPaths: string[]): Promise<{ model: Model; changedFiles: string[] }> {
    if (this.disposed) throw new Error('IncrementalAnalyzer disposed');
    if (!this.model || !this.discovery) {
      const model = await this.init();
      return { model, changedFiles: model.entities.filter((e) => e.kind === 'file').map((e) => e.file as string) };
    }
    const relevant = Array.from(new Set(changedAbsPaths.map((p) => absPosix(p)).filter((p) => this.isRelevant(p))));
    if (!relevant.length) return { model: this.model, changedFiles: [] };
    const relevantKeys = new Set(relevant.map((p) => relKey(relativeTo(this.rootAbs, p) as string)));
    for (const p of relevant) this.cache.invalidate(p);

    const oldPrograms = this.programs;
    const oldSpecs = oldPrograms?.specs ?? [];
    const oldPartitions = this.partitions;
    const prevTypecheck = this.decision?.enabled ?? false;
    let [created, gone] = [false, false];
    const there: Array<{ key: string; file: string }> = [];
    for (const p of relevant) {
      const key = relKey(relativeTo(this.rootAbs, p) as string);
      if (!fs.existsSync(p)) {
        gone = true;
        this.outside.delete(key);
        continue;
      }
      there.push({ key, file: p });
      if (!oldPartitions.has(key) && !this.outside.has(key)) created = true;
    }
    const unsettled: ReadonlySet<string> = oldPrograms?.unsettled ?? new Set();
    for (const key of unsettled) this.cache.invalidate(key);
    const ctx = this.prepare({
      ...(oldPrograms ? { old: oldPrograms } : {}),
      changed: new Set([...relevant.map(pathKey), ...unsettled]),
      created,
      // A program that builds on an earlier one keeps its answers to where a file is.
      afresh: created || gone,
    });
    const { discovery, programs, ownership } = ctx;
    // One that went away while the programs were read is not outside: it is new when it comes back.
    for (const { key, file } of there) if (!ownership.owned.has(key) && !programs.missed(file) && fs.existsSync(file)) this.outside.add(key);
    // Files whose facts may come from two texts of one file: they are read again whatever the file is like now.
    const torn = new Set([...(unsettled.size ? [...oldPrograms!.reading(unsettled), ...programs.reading(unsettled)] : []), ...(oldPrograms?.moved ?? [])]);
    // What a file's program is configured with, and for loose files which declarations they can see.
    const settings = (s: ProgramSpec) => JSON.stringify([s.key, s.options, s.kind === 'inferred' ? s.rootNames.filter(isDeclarationFile) : []]);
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
      if (old.programIndex !== o.programIndex || old.rel !== o.rel || settings(oldSpecs[old.programIndex]) !== settings(programs.specs[o.programIndex])) {
        modified.add(key);
        continue;
      }
      if (relevantKeys.has(key) && o.file.hash !== old.file.hash) modified.add(key);
    }

    this.programs = programs;
    this.discovery = discovery;
    this.decision = ctx.decision;
    if (!added.size && !deleted.size && !modified.size && !torn.size && typecheckOn === prevTypecheck) {
      programs.settle();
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
    if (torn.size) for (const [key, o] of ownership.owned) if (torn.has(programs.specs[o.programIndex].key)) wave.add(key);
    for (const c of changedSet) {
      for (const k of importers.get(c) ?? []) wave.add(k);
      for (const k of referrers.get(c) ?? []) wave.add(k);
    }
    if (added.size || deleted.size) for (const [key, p] of oldPartitions) if (p.hasUnresolved) wave.add(key);
    // A global (non-module) script can be referenced from anywhere without an import.
    let global = false;
    for (const k of [...modified, ...deleted]) if (oldPartitions.get(k) && !oldPartitions.get(k)!.isModule) global = true;
    for (const k of added) if (ownership.owned.get(k)!.file.isScript) global = true;
    if (typecheckOn) {
      // Augmentations (`declare global`, `declare module 'x'`) change other files' types without import edges.
      for (const k of [...modified, ...deleted]) if (oldPartitions.get(k)?.affectsGlobal) global = true;
      for (const k of [...modified, ...added]) if (ownership.owned.get(k)!.file.affectsGlobal) global = true;
      // Typecheck just turned on: every file needs its diagnostics.
      if (!prevTypecheck) global = true;
    }
    if (global) wave = new Set(ownership.owned.keys());

    const newPartitions = new Map<string, FilePartition>();
    for (const [key, p] of oldPartitions) {
      // What is known of a file's earlier text says nothing of where its declarations are now.
      if (deleted.has(key) || modified.has(key) || unsettled.has(pathKey(p.absPath))) continue;
      // Typecheck turned off: drop the kept partitions' typecheck issues.
      newPartitions.set(key, typecheckOn || !p.typechecked ? p : { ...p, typecheckIssues: [], typechecked: false });
    }
    const known = (key: string) => newPartitions.get(key)?.declMap;

    const done = new Set<string>();
    const reextracted: string[] = [];
    const waiting = new Set(Array.from(wave).filter((k) => ownership.owned.has(k)));
    let rounds = 0;
    let checked = 0;
    let checkMs = 0;
    const check = (keys: string[], reader: Reader) => {
      const from = Date.now();
      checked += this.typecheck(keys, ctx, reader, newPartitions);
      checkMs += Date.now() - from;
    };
    const unchecked: string[] = [];
    while (waiting.size) {
      // Everything one program can do before the next: it may have to be built for this.
      const groups = byProgram(waiting, ownership);
      const [i] = groups.find(([n]) => programs.holding(n)) ?? groups[0];
      const reader = this.open(ctx, i, known);
      const read: string[] = [];
      for (;;) {
        const queue = Array.from(waiting)
          .filter((k) => ownership.owned.get(k)!.programIndex === i)
          .sort(compareStrings);
        if (!queue.length) break;
        rounds++;
        for (const key of queue) {
          waiting.delete(key);
          done.add(key);
        }
        const parts = this.extract(queue, ownership, reader);
        for (const key of queue) {
          const part = parts.get(key);
          if (!part) continue; // gone since the programs were built (Programs.unsettled)
          const old = oldPartitions.get(key);
          newPartitions.set(key, part);
          reextracted.push(key);
          read.push(key);
          for (const imp of part.imports) addImporter(relKey(imp), key);
          // With typecheck on, every importer is re-checked (transitive reverse-import closure): a removed member
          // surfaces in files that reach it through barrels even when no public fact of the barrel changed.
          let propagate = typecheckOn || changedSet.has(key);
          if (!propagate && old) {
            propagate = publicFacts(old) !== publicFacts(part) || this.typeFingerprintChanged(oldPrograms?.holding(old.programIndex), reader.program, old, part);
          }
          // Deleted files: their importers were already in the first wave.
          if (propagate) for (const k of importers.get(key) ?? []) if (!done.has(k) && ownership.owned.has(k)) waiting.add(k);
        }
      }
      if (!typecheckOn || !this.checksTypesOf(reader.spec)) continue;
      // Checked at the end, so that the checker does not influence what is still to be printed; but not at the price of
      // building the program again.
      if (programs.letGo) check(read, reader);
      else unchecked.push(...read);
    }
    for (const [i, keys] of byProgram(unchecked, ownership)) check(keys, this.open(ctx, i, known));
    this.sayTypechecked(checked, checkMs);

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

    programs.settle();
    this.partitions = newPartitions;
    this.model = this.assemble(ctx);
    this.progress(`update: ${changedSet.size} changed, ${reextracted.length} re-extracted in ${rounds} ${rounds === 1 ? 'round' : 'rounds'}`);
    return { model: this.model, changedFiles: Array.from(changedFiles).sort(compareStrings) };
  }

  /** Compare the printed types of a module's value exports in the old vs new program. */
  private typeFingerprintChanged(oldProgram: ts.Program | undefined, program: ts.Program, old: FilePartition, now: FilePartition): boolean {
    const fp = (p: ts.Program | undefined, absPath: string): string | undefined => {
      if (!p) return undefined;
      const sf = p.getSourceFile(absPath) ?? p.getSourceFile(path.resolve(absPath));
      if (!sf) return undefined;
      const checker = p.getTypeChecker();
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
    const a = fp(oldProgram, old.absPath);
    const b = fp(program, now.absPath);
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
