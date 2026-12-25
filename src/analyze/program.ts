/**
 * tsconfig / workspace discovery and Program building.
 *
 * - Root tsconfig (or an explicit one) plus its project references, each as its own Program
 *   (references are NOT passed to createProgram, so cross-project imports resolve to sources).
 * - tsconfig.json of workspace packages (package.json workspaces / pnpm-workspace.yaml) not already used.
 * - No tsconfig at the root: every other tsconfig.json below it is its own project (apps side by
 *   side in one folder), and an inferred Program takes the source files none of them lists: one for
 *   each repository in the folder.
 * All Programs share one SourceFile cache so overlapping programs parse each file once and
 * incremental updates can reuse unchanged SourceFile objects.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { readJsonFile } from '../text.js';
import { type Scope, literalPrefix, scopeGlob } from './scope.js';
import { compareStrings } from '../model/types.js';
import {
  absPosix,
  hasSourceExtension,
  isDeclarationFile,
  isIgnoredDirRel,
  isIgnoredRel,
  pathKey,
  relativeTo,
  toPosix,
} from './util.js';

export interface ProgramSpec {
  /** Stable key: config rel path, "(inferred)", or "(inferred) <folder>" for a repository or an included folder of its own. */
  key: string;
  kind: 'tsconfig' | 'inferred';
  /** Absolute POSIX path of the tsconfig (tsconfig specs only). */
  configPath?: string;
  /** Root-relative POSIX path of the tsconfig (tsconfig specs only). */
  configRel?: string;
  rootNames: string[];
  options: ts.CompilerOptions;
  /** Problems parsing the config (messages without absolute paths). */
  errors: string[];
  /** The config's own `allowJs` / `checkJs` before forcing (JS files are only typechecked when the project asks for it). */
  originalAllowJs: boolean;
  checkJs: boolean;
  /** Set for a tsconfig found in a sub folder of a root that has none: that folder, root-relative. */
  nestedDir?: string;
  /** Read for links only, so another app's install of the same global types will do. */
  shareGlobalTypes?: boolean;
}

export interface Discovery {
  specs: ProgramSpec[];
  /** Root-relative dirs of workspace packages (sorted). */
  packageDirs: string[];
  /** Scoped scans only: include entries that match nothing. */
  warnings?: string[];
}

/** Options forced on every Program. */
export function forceOptions(options: ts.CompilerOptions): ts.CompilerOptions {
  const out: ts.CompilerOptions = {
    ...options,
    noEmit: true,
    skipLibCheck: true,
    allowJs: true,
    ignoreDeprecations: '6.0',
    composite: false,
    declaration: false,
    declarationMap: false,
    emitDeclarationOnly: false,
    incremental: false,
    sourceMap: false,
    inlineSourceMap: false,
    noEmitOnError: false,
    // a debugging option of the project's that prints every module lookup to stdout, into --json output
    traceResolution: false,
  };
  delete out.tsBuildInfoFile;
  delete out.build;
  // Deterministic union/intersection ordering independent of check order (TS 6 option, not in the d.ts).
  (out as Record<string, unknown>).stableTypeOrdering = true;
  return out;
}

export function inferredOptions(): ts.CompilerOptions {
  return forceOptions({
    allowJs: true,
    checkJs: false,
    jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext,
    resolveJsonModule: true,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
  });
}

/** A program for files no tsconfig lists. */
function inferredSpec(key: string, rootNames: string[], types: ts.CompilerOptions = {}): ProgramSpec {
  return { key, kind: 'inferred', rootNames, options: { ...inferredOptions(), ...types }, errors: [], originalAllowJs: true, checkJs: false };
}

/**
 * Node's types for the loose files of a repository inside the folder: its own copy, else one from elsewhere
 * (`lenders`: the folders that have one). They are the same for everybody, and in a folder full of repositories
 * most are not installed.
 */
function nodeTypes(rootAbs: string, dir: string, lenders: string[]): ts.CompilerOptions {
  const lender = lenders.find((at) => at === dir) ?? lenders.find((at) => at.startsWith(`${dir}/`)) ?? lenders[0];
  if (lender === undefined) return {};
  const typesOf = (at: string) => `${rootAbs}/${at ? `${at}/` : ''}node_modules/@types`;
  return { typeRoots: Array.from(new Set([typesOf(dir), typesOf(lender)])), types: ['node'] };
}

function stripAbs(message: string, rootAbs: string): string {
  // Never leak absolute paths into diagnostics.
  const r = rootAbs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return message.replace(new RegExp(r + '/?', 'gi'), '').replace(/\r?\n/g, ' ');
}

function flatten(d: ts.Diagnostic): string {
  return ts.flattenDiagnosticMessageText(d.messageText, ' ');
}

/** A `paths` key with no targets (`null`, `[]`) crashes module resolution: leave it out and say so. */
function dropEmptyPaths(options: ts.CompilerOptions, errors: string[]): void {
  if (!options.paths) return;
  const dropped: string[] = [];
  const kept: Record<string, string[]> = {};
  for (const [key, targets] of Object.entries(options.paths as Record<string, unknown>)) {
    const usable = Array.isArray(targets) ? targets.filter((t): t is string => typeof t === 'string') : [];
    if (usable.length) kept[key] = usable;
    else dropped.push(key);
  }
  options.paths = kept;
  if (dropped.length) errors.push(`ignored "paths" entries without a target: ${dropped.join(', ')}`);
}

/** `abs` spelt as it is on disk below the root: "../Shared" reaches "shared" on Windows and macOS. */
function asOnDisk(abs: string, rootAbs: string): string {
  const rel = relativeTo(rootAbs, abs);
  if (!rel) return abs;
  try {
    // Compared below the root only: the root itself may be given through a link or a short name.
    const real = relativeTo(toPosix(fs.realpathSync.native(rootAbs)), toPosix(fs.realpathSync.native(abs)));
    return real !== undefined && real.toLowerCase() === rel.toLowerCase() ? `${rootAbs}/${real}` : abs;
  } catch {
    return abs;
  }
}

/** Parse a tsconfig into a ProgramSpec (forced options applied). */
export function parseTsconfig(configAbs: string, rootAbs: string): { spec: ProgramSpec; references: string[] } | undefined {
  const errors: string[] = [];
  const host: ts.ParseConfigFileHost = {
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    readDirectory: ts.sys.readDirectory,
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    getCurrentDirectory: () => rootAbs,
    onUnRecoverableConfigFileDiagnostic: (d) => errors.push(stripAbs(flatten(d), rootAbs)),
  };
  let parsed: ts.ParsedCommandLine | undefined;
  try {
    parsed = ts.getParsedCommandLineOfConfigFile(configAbs, undefined, host);
  } catch (e) {
    errors.push(String((e as Error)?.message ?? e));
  }
  const configRel = relativeTo(rootAbs, configAbs) ?? path.basename(configAbs);
  if (!parsed) {
    return {
      spec: {
        key: configRel,
        kind: 'tsconfig',
        configPath: configAbs,
        configRel,
        rootNames: [],
        options: inferredOptions(),
        errors,
        originalAllowJs: true,
        checkJs: false,
      },
      references: [],
    };
  }
  for (const d of parsed.errors) {
    // "No inputs were found" etc. are informative only.
    errors.push(stripAbs(flatten(d), rootAbs));
  }
  dropEmptyPaths(parsed.options, errors);
  const references: string[] = [];
  for (const ref of parsed.projectReferences ?? []) {
    references.push(absPosix(ts.resolveProjectReferencePath(ref)));
  }
  return {
    spec: {
      key: configRel,
      kind: 'tsconfig',
      configPath: configAbs,
      configRel,
      rootNames: parsed.fileNames.map(toPosix),
      options: forceOptions(parsed.options),
      errors,
      originalAllowJs: !!parsed.options.allowJs,
      checkJs: !!parsed.options.checkJs,
    },
    references,
  };
}

function readJson(file: string): any {
  try {
    return readJsonFile(file);
  } catch {
    return undefined;
  }
}

/** Minimal parse of the `packages:` list in pnpm-workspace.yaml. */
export function parsePnpmWorkspacePackages(text: string): string[] {
  const out: string[] = [];
  const lines = text.split(/\r?\n/);
  let inPackages = false;
  for (const line of lines) {
    if (/^packages\s*:/.test(line)) {
      inPackages = true;
      const inline = /^packages\s*:\s*\[(.*)\]/.exec(line);
      if (inline) {
        for (const part of inline[1].split(',')) {
          const v = part.trim().replace(/^['"]|['"]$/g, '');
          if (v) out.push(v);
        }
        inPackages = false;
      }
      continue;
    }
    if (!inPackages) continue;
    if (/^\S/.test(line)) {
      inPackages = false;
      continue;
    }
    const m = /^\s*-\s*(.+?)\s*$/.exec(line.replace(/\s#.*$/, ''));
    if (m) {
      const v = m[1].replace(/^['"]|['"]$/g, '');
      if (v) out.push(v);
    }
  }
  return out;
}

function globSegmentRegex(seg: string): RegExp {
  const re = seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
  return new RegExp('^' + re + '$', 'i');
}

function listDirs(abs: string): string[] {
  try {
    return fs
      .readdirSync(abs, { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.isSymbolicLink())
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

/** Expand workspace globs to root-relative dirs containing a package.json. */
export function expandWorkspaceGlobs(rootAbs: string, patterns: string[], excludes: string[]): string[] {
  const include = new Set<string>();
  const exclude = new Set<string>();
  for (const raw of patterns) {
    const neg = raw.startsWith('!');
    let pat = toPosix(neg ? raw.slice(1) : raw).replace(/^\.\//, '');
    if (pat.endsWith('/')) pat = pat.slice(0, -1);
    if (!pat) continue;
    const segs = pat.split('/');
    const found: string[] = [];
    const walk = (relDir: string, i: number, depth: number) => {
      if (depth > 8) return;
      if (i === segs.length) {
        if (relDir && fs.existsSync(path.join(rootAbs, relDir, 'package.json'))) found.push(relDir);
        return;
      }
      const seg = segs[i];
      const absDir = relDir ? path.join(rootAbs, relDir) : rootAbs;
      if (seg === '**') {
        walk(relDir, i + 1, depth);
        for (const name of listDirs(absDir)) {
          const child = relDir ? `${relDir}/${name}` : name;
          if (name.startsWith('.') || isIgnoredDirRel(child, excludes, rootAbs)) continue;
          walk(child, i, depth + 1);
        }
        return;
      }
      if (seg.includes('*') || seg.includes('?')) {
        const re = globSegmentRegex(seg);
        for (const name of listDirs(absDir)) {
          const child = relDir ? `${relDir}/${name}` : name;
          if (name.startsWith('.') || isIgnoredDirRel(child, excludes, rootAbs)) continue;
          if (re.test(name)) walk(child, i + 1, depth + 1);
        }
        return;
      }
      const child = relDir ? `${relDir}/${seg}` : seg;
      if (fs.existsSync(path.join(rootAbs, child))) walk(child, i + 1, depth + 1);
    };
    walk('', 0, 0);
    for (const f of found) (neg ? exclude : include).add(f);
  }
  return Array.from(include)
    .filter((d) => !exclude.has(d) && !isIgnoredDirRel(d, excludes, rootAbs))
    .sort();
}

export function discoverWorkspacePackages(rootAbs: string, excludes: string[]): string[] {
  const patterns: string[] = [];
  const pkg = readJson(path.join(rootAbs, 'package.json'));
  if (pkg) {
    const ws = pkg.workspaces;
    if (Array.isArray(ws)) patterns.push(...ws.filter((x: unknown) => typeof x === 'string'));
    else if (ws && Array.isArray(ws.packages)) patterns.push(...ws.packages.filter((x: unknown) => typeof x === 'string'));
  }
  const pnpm = path.join(rootAbs, 'pnpm-workspace.yaml');
  if (fs.existsSync(pnpm)) {
    try {
      patterns.push(...parsePnpmWorkspacePackages(fs.readFileSync(pnpm, 'utf8')));
    } catch {
      /* ignore */
    }
  }
  if (!patterns.length) return [];
  return expandWorkspaceGlobs(rootAbs, patterns, excludes);
}

/** Every source file under root (ignored dirs skipped), sorted, absolute POSIX. */
export function walkSourceFiles(rootAbs: string, excludes: string[], start = ''): string[] {
  const out: string[] = [];
  const walk = (relDir: string) => {
    const absDir = relDir ? `${rootAbs}/${relDir}` : rootAbs;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (isIgnoredDirRel(rel, excludes, rootAbs)) continue;
        walk(rel);
      } else if (e.isFile()) {
        if (!hasSourceExtension(e.name)) continue;
        if (isIgnoredRel(rel, excludes, rootAbs)) continue;
        out.push(`${rootAbs}/${rel}`);
      }
    }
  };
  if (start === '' || !isIgnoredDirRel(start, excludes, rootAbs)) walk(start);
  return out;
}

function isDirectory(abs: string): boolean {
  try {
    return fs.statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

const GLOB = /[*?{[]/;

/** Deepest first (so a nested project owns its files before an enclosing one), then by name. */
function deepestFirst(a: string, b: string): number {
  const depth = (d: string) => (d === '' ? 0 : d.split('/').length);
  return depth(b) - depth(a) || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * Folders below the root with their own tsconfig.json, and those that are a repository of their own (a worktree
 * and a submodule have ".git" as a file). Walks what walkSourceFiles walks. Both deepest first.
 */
function nestedProjects(rootAbs: string, excludes: string[]): { configs: string[]; repositories: string[] } {
  const configs: string[] = [];
  const repositories: string[] = [];
  const walk = (relDir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(relDir ? `${rootAbs}/${relDir}` : rootAbs, { withFileTypes: true });
    } catch {
      return;
    }
    if (relDir && entries.some((e) => e.name === '.git')) repositories.push(relDir);
    for (const e of entries) {
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (!e.isDirectory() || isIgnoredDirRel(rel, excludes, rootAbs)) continue;
      if (fs.existsSync(`${rootAbs}/${rel}/tsconfig.json`)) configs.push(rel);
      walk(rel);
    }
  };
  walk('');
  return { configs: configs.sort(deepestFirst), repositories: repositories.sort(deepestFirst) };
}

/**
 * The directories an include list names, deepest first (so a nested project owns its files before an
 * enclosing one). Globs match directories ("apps/*"); a file or file glob yields its literal folder.
 */
export function expandIncludeDirs(rootAbs: string, scope: Scope, excludes: string[], warnings?: string[]): string[] {
  const out = new Set<string>();
  const abs = (rel: string) => (rel ? `${rootAbs}/${rel}` : rootAbs);
  for (const pattern of scope.patterns) {
    if (!GLOB.test(pattern) || isDirectory(abs(pattern))) {
      if (isDirectory(abs(pattern))) out.add(pattern);
      else if (fs.existsSync(abs(pattern))) out.add(pattern.includes('/') ? pattern.slice(0, pattern.lastIndexOf('/')) : '');
      else warnings?.push(`include "${pattern}" matches nothing`);
      continue;
    }
    const re = scopeGlob(pattern);
    const prefix = literalPrefix(pattern);
    let matched = false;
    const walk = (relDir: string, depth: number) => {
      if (depth > 10) return;
      for (const name of listDirs(abs(relDir))) {
        const child = relDir ? `${relDir}/${name}` : name;
        if (isIgnoredDirRel(child, excludes, rootAbs)) continue;
        if (re.test(child)) {
          out.add(child);
          matched = true;
        } else if (scope.dir(child)) walk(child, depth + 1);
      }
    };
    walk(prefix, 0);
    if (matched) continue;
    if (isDirectory(abs(prefix))) out.add(prefix);
    else warnings?.push(`include "${pattern}" matches nothing`);
  }
  return Array.from(out).sort(deepestFirst);
}

/** Packages of a scoped scan: each included dir that has a package.json, plus its workspace packages. */
export function scopedPackageDirs(rootAbs: string, dirs: string[], excludes: string[]): string[] {
  const out = new Set<string>();
  for (const dir of dirs) {
    const abs = dir ? `${rootAbs}/${dir}` : rootAbs;
    if (dir && fs.existsSync(`${abs}/package.json`)) out.add(dir);
    for (const ws of discoverWorkspacePackages(abs, [])) {
      const full = dir ? `${dir}/${ws}` : ws;
      if (!isIgnoredDirRel(full, excludes, rootAbs)) out.add(full);
    }
  }
  return Array.from(out).sort();
}

/**
 * Multi-root discovery for "include": every included directory is its own project (tsconfig,
 * references, workspaces). A plain sub folder without a tsconfig belongs to the nearest tsconfig
 * above it (so include: ["src"] keeps the project's path aliases). Folders no tsconfig covers get
 * their own inferred program, so two repos never share module resolution settings.
 */
function discoverScoped(rootAbs: string, explicitTsconfig: string | undefined, excludes: string[], scope: Scope): Discovery {
  const warnings: string[] = [];
  const dirs = expandIncludeDirs(rootAbs, scope, excludes, warnings);
  const specs: ProgramSpec[] = [];
  const added = new Map<string, ProgramSpec[]>();
  const inScope = (abs: string): boolean => {
    const rel = relativeTo(rootAbs, abs);
    return rel !== undefined && scope.file(rel) && !isIgnoredRel(rel, excludes, rootAbs);
  };
  /** Specs a config contributes (itself and its references), each added once. */
  const addConfig = (configAbs: string): ProgramSpec[] => {
    const k = pathKey(configAbs);
    const hit = added.get(k);
    if (hit) return hit;
    const own: ProgramSpec[] = [];
    added.set(k, own);
    if (!fs.existsSync(configAbs)) return own;
    const r = parseTsconfig(configAbs, rootAbs);
    if (!r) return own;
    // A project with nothing in scope is not built (a monorepo's root config can reference hundreds).
    // Otherwise keep .d.ts roots from anywhere: they declare globals the included files check against.
    if (r.spec.rootNames.some(inScope)) {
      r.spec.rootNames = r.spec.rootNames.filter((f) => inScope(f) || isDeclarationFile(f));
      specs.push(r.spec);
      own.push(r.spec);
    }
    for (const ref of r.references) {
      let refAbs = ref;
      try {
        if (fs.statSync(refAbs).isDirectory()) refAbs = `${refAbs}/tsconfig.json`;
      } catch {
        /* missing */
      }
      own.push(...addConfig(absPosix(refAbs)));
    }
    return own;
  };
  const under = (dir: string, abs: string) => {
    const rel = relativeTo(rootAbs, abs);
    return rel !== undefined && inScope(abs) && (dir === '' || pathKey(rel).startsWith(pathKey(dir) + '/'));
  };
  const at = (dir: string, name: string) => (dir ? `${rootAbs}/${dir}/${name}` : `${rootAbs}/${name}`);

  const explicit = explicitTsconfig
    ? addConfig(absPosix(path.isAbsolute(explicitTsconfig) ? explicitTsconfig : path.join(rootAbs, explicitTsconfig)))
    : undefined;
  const needsInferred: string[] = [];
  for (const dir of dirs) {
    let projectSpecs: ProgramSpec[] | undefined = explicit;
    let ownConfig = false;
    if (fs.existsSync(at(dir, 'tsconfig.json'))) {
      addConfig(at(dir, 'tsconfig.json'));
      ownConfig = true;
    } else if (!explicit) {
      for (let up = dir; up !== ''; ) {
        up = up.includes('/') ? up.slice(0, up.lastIndexOf('/')) : '';
        if (fs.existsSync(at(up, 'tsconfig.json'))) {
          projectSpecs = addConfig(at(up, 'tsconfig.json'));
          break;
        }
      }
    }
    for (const ws of discoverWorkspacePackages(dir ? `${rootAbs}/${dir}` : rootAbs, [])) {
      const full = dir ? `${dir}/${ws}` : ws;
      if (!isIgnoredDirRel(full, excludes, rootAbs) && fs.existsSync(at(full, 'tsconfig.json'))) addConfig(at(full, 'tsconfig.json'));
    }
    const coveredByProject = !!projectSpecs?.some((s) => s.rootNames.some((f) => under(dir, f)));
    if (!ownConfig && !coveredByProject && !explicit) needsInferred.push(dir);
  }

  const covered = new Set<string>();
  for (const s of specs) for (const f of s.rootNames) covered.add(pathKey(f));
  const inferred = (dir: string, files: string[]): ProgramSpec => inferredSpec(`(inferred) ${dir || '.'}`, files);
  for (const dir of needsInferred) {
    const files = walkSourceFiles(rootAbs, excludes, dir).filter((f) => inScope(f) && !covered.has(pathKey(f)));
    if (!files.length) continue;
    for (const f of files) covered.add(pathKey(f));
    specs.push(inferred(dir, files));
  }
  if (!specs.length) specs.push(inferred('', []));
  return { specs, packageDirs: scopedPackageDirs(rootAbs, dirs, excludes), warnings };
}

export function discoverPrograms(rootAbs: string, explicitTsconfig: string | undefined, excludes: string[], scope?: Scope): Discovery {
  if (scope) return discoverScoped(rootAbs, explicitTsconfig, excludes, scope);
  const specs: ProgramSpec[] = [];
  const used = new Set<string>();
  /** `within`: the app folder of the config that references this one. */
  const addConfig = (configAbs: string, nested = false, within?: string) => {
    const k = pathKey(configAbs);
    if (used.has(k)) return;
    used.add(k);
    if (!fs.existsSync(configAbs)) return;
    const r = parseTsconfig(configAbs, rootAbs);
    if (!r) return;
    if (nested) {
      const rel = r.spec.configRel as string;
      const own = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      // A config referenced from inside an app's folder is that app's, wherever in it the file sits.
      r.spec.nestedDir = within !== undefined && (within === '' || own === within || own.startsWith(`${within}/`)) ? within : own;
    }
    specs.push(r.spec);
    for (const ref of r.references) {
      let refAbs = ref;
      try {
        if (fs.statSync(refAbs).isDirectory()) refAbs = `${refAbs}/tsconfig.json`;
      } catch {
        /* missing */
      }
      let next = absPosix(refAbs);
      // Another folder's apps stay out of a scan that found its apps by itself.
      if (nested && relativeTo(rootAbs, next) === undefined) continue;
      addConfig(asOnDisk(next, rootAbs), nested, r.spec.nestedDir);
    }
  };

  let rootConfig: string | undefined;
  if (explicitTsconfig) {
    rootConfig = absPosix(path.isAbsolute(explicitTsconfig) ? explicitTsconfig : path.join(rootAbs, explicitTsconfig));
  } else if (fs.existsSync(path.join(rootAbs, 'tsconfig.json'))) {
    rootConfig = `${rootAbs}/tsconfig.json`;
  }
  if (rootConfig) addConfig(rootConfig);

  const packageDirs = discoverWorkspacePackages(rootAbs, excludes);
  for (const dir of packageDirs) {
    const cfg = `${rootAbs}/${dir}/tsconfig.json`;
    if (fs.existsSync(cfg)) addConfig(cfg);
  }

  if (!rootConfig) {
    const { configs, repositories } = nestedProjects(rootAbs, excludes);
    for (const dir of configs) addConfig(`${rootAbs}/${dir}/tsconfig.json`, true);
    // Then infer a program over the source files no config lists: one for each repository, or a global type of
    // one would answer for the same name in another.
    const covered = new Set<string>();
    for (const s of specs) for (const f of s.rootNames) covered.add(pathKey(f));
    const repositoryOf = (file: string): string => {
      const rel = pathKey(relativeTo(rootAbs, file) ?? '');
      return repositories.find((dir) => rel.startsWith(`${pathKey(dir)}/`)) ?? '';
    };
    const loose = new Map<string, string[]>();
    for (const f of walkSourceFiles(rootAbs, excludes)) {
      if (covered.has(pathKey(f))) continue;
      const dir = repositoryOf(f);
      const files = loose.get(dir);
      if (files) files.push(f);
      else loose.set(dir, [f]);
    }
    if (!loose.size && !specs.length) loose.set('', []);
    // Files no config lists still see what the apps beside them declare (`declare module`, globals).
    const ambient = specs.filter((s) => s.nestedDir !== undefined).flatMap((s) => s.rootNames.filter(isDeclarationFile));
    const lenders = repositories.length
      ? Array.from(new Set(['', ...configs, ...repositories])).filter((dir) => isDirectory(`${rootAbs}/${dir}/node_modules/@types/node`)).sort(compareStrings)
      : [];
    for (const dir of [...loose.keys()].sort(compareStrings)) {
      const files = [...loose.get(dir)!, ...ambient.filter((f) => repositoryOf(f) === dir)];
      specs.push(inferredSpec(dir ? `(inferred) ${dir}` : '(inferred)', Array.from(new Set(files)), nodeTypes(rootAbs, dir, lenders)));
    }
  }
  return { specs, packageDirs };
}

/** Shared SourceFile cache keyed by canonical path + parse settings. */
export class SourceFileCache {
  private readonly files = new Map<string, ts.SourceFile>();
  private readonly byPath = new Map<string, Set<string>>();

  get(fileName: string, settingsKey: string, create: () => ts.SourceFile | undefined): ts.SourceFile | undefined {
    const pk = pathKey(fileName);
    const key = `${pk}|${settingsKey}`;
    const hit = this.files.get(key);
    if (hit) return hit;
    const sf = create();
    if (sf) {
      this.files.set(key, sf);
      let set = this.byPath.get(pk);
      if (!set) this.byPath.set(pk, (set = new Set()));
      set.add(key);
    }
    return sf;
  }

  invalidate(absPath: string): void {
    const pk = pathKey(absPath);
    const set = this.byPath.get(pk);
    if (!set) return;
    for (const k of set) this.files.delete(k);
    this.byPath.delete(pk);
  }

  clear(): void {
    this.files.clear();
    this.byPath.clear();
  }
}

function settingsKeyOf(languageVersionOrOptions: ts.ScriptTarget | ts.CreateSourceFileOptions, options: ts.CompilerOptions): string {
  if (typeof languageVersionOrOptions === 'number') return `${languageVersionOrOptions}|-|${options.moduleDetection ?? '-'}|${options.jsx ?? '-'}`;
  const o = languageVersionOrOptions;
  return `${o.languageVersion}|${o.impliedNodeFormat ?? '-'}|${options.moduleDetection ?? '-'}|${options.jsx ?? '-'}|${o.jsDocParsingMode ?? '-'}`;
}

/**
 * What the programs of one build can reuse: apps side by side ask the disk the same questions, and
 * each brings its own copy of global types such as `@types/node`. It lasts one build, so a watcher
 * still sees new files and installs.
 */
function buildLookups() {
  return {
    files: new Map<string, boolean>(),
    directories: new Map<string, boolean>(),
    realpaths: new Map<string, string>(),
    /** The first copy found of each `@types` package and version. */
    globalTypes: new Map<string, ts.ResolvedTypeReferenceDirective>(),
  };
}

function remember<T>(known: Map<string, T>, ask: (name: string) => T): (name: string) => T {
  return (name) => {
    let answer = known.get(name);
    if (answer === undefined) known.set(name, (answer = ask(name)));
    return answer;
  };
}

/**
 * Answer `types` and `/// <reference types>` with the copy already loaded for that version. TypeScript
 * does the same with two installs of a version inside one program.
 */
function useFirstCopy(host: ts.CompilerHost, known: Map<string, ts.ResolvedTypeReferenceDirective>): void {
  host.resolveTypeReferenceDirectiveReferences = (refs, containingFile, redirected, options, containingSourceFile) =>
    refs.map((ref) => {
      const name = typeof ref === 'string' ? ref : ref.fileName;
      const mode = typeof ref === 'string' ? undefined : ts.getModeForFileReference(ref, containingSourceFile?.impliedNodeFormat);
      const result = ts.resolveTypeReferenceDirective(name, containingFile, options, host, redirected, undefined, mode);
      const found = result.resolvedTypeReferenceDirective;
      const id = found?.packageId;
      if (!found || !id?.name.startsWith('@types/')) return result;
      // peerDependencies is not in the public type: TypeScript keeps installs with other peers apart
      const peers = (id as { peerDependencies?: string }).peerDependencies ?? '';
      const key = `${id.name}/${id.subModuleName}@${id.version}${peers}|${mode ?? '-'}`;
      const first = known.get(key);
      if (first) return { ...result, resolvedTypeReferenceDirective: first };
      known.set(key, found);
      return result;
    });
}

export function createHost(options: ts.CompilerOptions, cache: SourceFileCache, lookups = buildLookups()): ts.CompilerHost {
  const host = ts.createCompilerHost(options, true);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile) => {
    if (shouldCreateNewSourceFile) cache.invalidate(fileName);
    return cache.get(fileName, settingsKeyOf(languageVersionOrOptions, options), () =>
      original(fileName, languageVersionOrOptions, onError, false),
    );
  };
  // Module resolution asks these over and over, mostly about files that are not there.
  host.fileExists = remember(lookups.files, host.fileExists.bind(host));
  if (host.directoryExists) host.directoryExists = remember(lookups.directories, host.directoryExists.bind(host));
  if (host.realpath) host.realpath = remember(lookups.realpaths, host.realpath.bind(host));
  // Never write anything.
  host.writeFile = () => {};
  // stdout belongs to lay's own output
  host.trace = () => {};
  return host;
}

export interface BuiltProgram {
  spec: ProgramSpec;
  program: ts.Program;
}

/** `built`: called after each one, with how many there are now. */
export function buildPrograms(specs: ProgramSpec[], cache: SourceFileCache, old?: BuiltProgram[], built?: (count: number) => void): BuiltProgram[] {
  const oldByKey = new Map<string, ts.Program>();
  for (const b of old ?? []) oldByKey.set(b.spec.key, b.program);
  const out: BuiltProgram[] = [];
  const lookups = buildLookups();
  for (const spec of specs) {
    const host = createHost(spec.options, cache, lookups);
    if (spec.shareGlobalTypes) useFirstCopy(host, lookups.globalTypes);
    const program = ts.createProgram({
      rootNames: spec.rootNames,
      options: spec.options,
      host,
      oldProgram: oldByKey.get(spec.key),
    });
    out.push({ spec, program });
    built?.(out.length);
  }
  return out;
}

/** True if a program SourceFile may become a model file (path filters applied by the caller). */
export function isCandidateSourceFile(program: ts.Program, sf: ts.SourceFile): boolean {
  if (program.isSourceFileDefaultLibrary(sf)) return false;
  const fn = toPosix(sf.fileName);
  if (fn.includes('/node_modules/')) return false;
  if (!hasSourceExtension(fn)) return false;
  if (isDeclarationFile(fn) && program.isSourceFileFromExternalLibrary(sf)) return false;
  return true;
}
