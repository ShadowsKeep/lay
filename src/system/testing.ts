/**
 * Helpers for pack authors: a light code Model (parser only, no checker, no Program) and a one-call
 * fixture run.
 *
 *   const system = await runPackOnFixture(path.join(here, 'fixtures/my-app'), [myPack]);
 */
import * as fs from 'node:fs';
import ts from 'typescript';
import { collectSymbols } from '../analyze/extract.js';
import { dependenciesInstalled } from '../analyze/issues.js';
import { expandIncludeDirs, scopedPackageDirs, walkSourceFiles, discoverWorkspacePackages } from '../analyze/program.js';
import { PackageIndex } from '../analyze/routes.js';
import { createScope } from '../analyze/scope.js';
import { type FilePartition, assembleModel } from '../analyze/structure.js';
import { absPosix, basename, isIgnoredRel, normalizeExcludes } from '../analyze/util.js';
import type { Model } from '../model/types.js';
import { VERSION } from '../version.js';
import { loadConfig } from './runtime/config.js';
import { discoverBuiltins } from './runtime/load.js';
import { runSystem } from './runtime/run.js';
import type { LayConfig, LayPack, SystemModel } from './types.js';

export interface LightModelOptions {
  /** Defaults to <root>/lay.config.json. */
  config?: LayConfig;
  include?: string[];
  exclude?: string[];
}

/** Symbol signatures that would need the checker print as "unknown". */
const NO_CHECKER = {
  getTypeAtLocation() {
    throw new Error('light model has no type checker');
  },
} as unknown as ts.TypeChecker;

function scriptKind(rel: string): ts.ScriptKind {
  const lower = rel.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('js')) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/**
 * The code Model without the analyzer: one file entity per TS/JS file, the same structure entities
 * and symbol ids/ranges as a real scan, no relations. Honors include/exclude. Parser only, so it is
 * safe on large folders.
 */
export async function lightModel(root: string, options: LightModelOptions = {}): Promise<Model> {
  const rootAbs = absPosix(root);
  const config = options.config ?? loadConfig(rootAbs);
  const excludes = normalizeExcludes([...(config.exclude ?? []), ...(options.exclude ?? [])]);
  const include = options.include ?? config.include;
  const scope = createScope(include);

  const dirs = scope ? expandIncludeDirs(rootAbs, scope, excludes) : [''];
  const abs = new Set<string>();
  for (const dir of dirs) for (const f of walkSourceFiles(rootAbs, excludes, dir)) abs.add(f);
  const packageDirs = scope ? scopedPackageDirs(rootAbs, dirs, excludes) : discoverWorkspacePackages(rootAbs, excludes);

  const partitions: FilePartition[] = [];
  for (const fileName of Array.from(abs).sort()) {
    const rel = fileName.slice(rootAbs.endsWith('/') ? rootAbs.length : rootAbs.length + 1);
    if (isIgnoredRel(rel, excludes, rootAbs) || (scope && !scope.file(rel))) continue;
    let text: string;
    try {
      text = fs.readFileSync(fileName, 'utf8');
    } catch {
      continue;
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind(rel));
    const pass = collectSymbols(sf, rel, NO_CHECKER);
    partitions.push({
      rel,
      absPath: fileName,
      file: pass.file,
      symbols: pass.symbols,
      relations: [],
      diagnostics: [],
      issues: [],
      typecheckIssues: [],
      typechecked: false,
      affectsGlobal: false,
      declMap: new Map(),
      imports: [],
      hasUnresolved: false,
      isModule: pass.isModule,
      programIndex: 0,
    });
  }

  return assembleModel({
    rootAbs,
    rootName: basename(rootAbs) || rootAbs,
    source: 'light',
    toolVersion: VERSION,
    tsconfigs: [],
    packageDirs,
    partitions,
    globalDiagnostics: [],
    typecheck: { enabled: false, reason: 'light model' },
    dependenciesInstalled: dependenciesInstalled(rootAbs, packageDirs, new PackageIndex(rootAbs)),
  });
}

export interface FixtureOptions {
  /** Defaults to the fixture's lay.config.json. */
  config?: LayConfig;
  /** Defaults to lightModel(root). */
  model?: Model;
  onProgress?: (message: string) => void;
  /** Also run the builtin packs named in the given packs' "after" (default true). */
  dependencies?: boolean;
}

/** Run only the given packs (plus builtin "after" dependencies) on a folder. No lay-packs are loaded. */
export async function runPackOnFixture(fixtureAbsRoot: string, packs: LayPack[], opts: FixtureOptions = {}): Promise<SystemModel> {
  const selected = new Map(packs.map((p) => [p.name, p]));
  if (opts.dependencies !== false) {
    const wanted = () => Array.from(selected.values()).flatMap((p) => p.after ?? []).filter((n) => !selected.has(n));
    let missing = wanted();
    if (missing.length) {
      const builtins = new Map((await discoverBuiltins()).packs.map((p) => [p.pack.name, p.pack]));
      while (missing.some((n) => builtins.has(n))) {
        for (const n of missing) if (builtins.has(n)) selected.set(n, builtins.get(n)!);
        missing = wanted();
      }
    }
  }
  const config = opts.config ?? loadConfig(fixtureAbsRoot);
  const model = opts.model ?? (await lightModel(fixtureAbsRoot, { config }));
  return runSystem({
    root: fixtureAbsRoot,
    model,
    config,
    builtins: false,
    localPacks: false,
    extraPacks: Array.from(selected.values()),
    onProgress: opts.onProgress,
  });
}
