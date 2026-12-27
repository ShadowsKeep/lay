/**
 * The `lay` command (docs/DESIGN.md "CLI"). src/cli.ts is the entry: it checks the Node version, then loads this.
 *
 *   lay scan [dir]      analyze and write model.ndjson
 *   lay check [dir]     scan and report broken links (exit 1 at/above --fail-on)
 *   lay serve [dir]     serve the workbench (optionally --watch / --diff <ref>)
 *   lay watch [dir]     = serve --watch
 *   lay diff <ref>      compare the working tree with a git ref
 *   lay system [dir]    how the code runs and connects (src/system); also packs, test
 *   lay security [dir]  installed packages with known vulnerabilities, asked online after a yes (src/security)
 *   lay live [dir]      receive runtime traffic and show it in the workbench; also lay ingest (src/live)
 *   lay query <cmd>     dense text (or --json) answers from the saved model
 *
 * Large repos need a large V8 heap: when run as a program, the CLI re-executes itself once with
 * --max-old-space-size (see heapRespawnPlan) unless LAY_NO_RESPAWN=1.
 *
 * `main(argv, io)` is exported so tests can run commands in-process; only `runProgram` acts on the process.
 * The analyzer (and with it the TypeScript compiler) is imported lazily, so `--version`, `help` and `query`
 * stay fast.
 */
import { spawn } from 'node:child_process';
import { type Dirent, type FSWatcher, existsSync, readdirSync, realpathSync, statSync, watch as fsWatch } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { getHeapStatistics } from 'node:v8';
import { readArgs } from './args.js';
import { manyAtOnce } from './analyze/ahead.js';
import { isVendorDir } from './analyze/util.js';
import type { Entity, EntityKind, Evidence, Issue, IssueKind, IssueSeverity, Model, RelationKind, TypecheckInfo } from './model/types.js';
import { ISSUE_KINDS, RELATION_KINDS, STRUCTURE_KINDS, SYMBOL_KINDS, compareIssues, compareStrings, isStructureKind } from './model/types.js';
import type {
  Cycle,
  EntityDetail,
  EntitySummary,
  FlowNode,
  IssueCounts,
  IssueView,
  IssuesResponse,
  ModelDiff,
  OpenRequest,
  PathResult,
  RelationGroup,
  SearchHit,
  Summary,
  TableResult,
  TableSortKey,
} from './model/api.js';
import type { AnalyzeOptions } from './analyze/index.js';
import { ThreadedAnalyzer } from './analyze/threaded.js';
import { lowerPriority, memoryCeilingMb, memorySettingProblem } from './guards.js';
import { type GitAnalyzeOptions, diffModels } from './diff/index.js';
import type { LiveCliDeps, LiveCliIO, LiveHandler, LiveListener } from './live/types.js';
import { LIVE_USAGE } from './live/usage.js';
import {
  KIND_ORDER,
  ModelIndex,
  RULES_FILE,
  type RulesConfig,
  cycles,
  entityDetail,
  findPaths,
  flow,
  type IssuesQueryOptions,
  issueView,
  issues as issuesProjection,
  search,
  summarize,
  table,
} from './query/index.js';
import { openSecurity } from './security/service.js';
import { type RunningServer, DEFAULT_HOST, DEFAULT_PORT, isLoopbackBind, startServer } from './server/index.js';
import { defaultOutDir, loadModel, loadRules, modelPath, saveModel } from './store/index.js';
import { assertOutDir, prepareOutDir, resolveOutDir } from './store/outdir.js';
import { SECURITY_USAGE } from './security/usage.js';
import { loadSystem, saveSystem } from './system/persist.js';
import { type Project, type ProjectOptions, loadProject, scanSystem } from './system/project.js';
import { CONFIG_FILE } from './system/runtime/config.js';
import { type ScanScope, sameFolder, scanAge, scanLimits, scanMismatch, scanScopeOf, withScanScope } from './system/scan-scope.js';
import { type InputWatcher, SystemSession, watchPackInputs } from './system/session.js';
import { type SystemScanner, ThreadedScanner } from './system/threaded.js';
import type { SystemModel } from './system/types.js';
import { SYSTEM_USAGE } from './system/usage.js';
import { VERSION } from './version.js';
import { findProgram } from './which.js';
import { asItWas, writes } from './written.js';

const IS_WIN = process.platform === 'win32';

// ---------------------------------------------------------------------------------------------
// IO and errors
// ---------------------------------------------------------------------------------------------

export interface CliIO {
  stdout(text: string): void;
  stderr(text: string): void;
  /** Directory relative paths are resolved against. */
  cwd: string;
  /** Aborting stops long-running commands (serve / watch). */
  signal?: AbortSignal;
  /** Install SIGINT/SIGTERM handlers for serve/watch. Default: true when no `signal` is given. */
  handleSignals?: boolean;
  /** Called once serve/watch is listening (tests use it to reach the server). */
  onServe?: (session: ServeSession) => void;
  /** Built UI directory override (default: <dir of cli.js>/ui, or LAY_UI_DIR). */
  uiDir?: string;
  /** Browser opener override for --open. */
  openUrl?: (url: string) => void;
  /** The input LAY_EXIT_WITH_PARENT=1 watches in serve / watch. Default: process.stdin. */
  stdin?: Readable;
  /** Asks the person in the terminal. Undefined when there is none. */
  ask?: (question: string) => Promise<string | undefined>;
  /** How `lay security` reaches a server. Default: the global fetch. */
  fetch?: typeof globalThis.fetch;
}

/** A user-facing error: printed as one line, exit code 1. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliError';
  }
}

function defaultIO(): CliIO {
  return {
    stdout: (t) => void process.stdout.write(t),
    stderr: (t) => void process.stderr.write(t),
    cwd: process.cwd(),
  };
}

type AnalyzerModule = typeof import('./analyze/index.js');

/** v0.2 typecheck mode (AnalyzeOptions.typecheck, CLI --typecheck). */
export type TypecheckMode = 'auto' | 'on' | 'off';
const TYPECHECK_MODES: readonly TypecheckMode[] = ['auto', 'on', 'off'];
/**
 * AnalyzeOptions plus the typecheck mode. Widened locally so the CLI passes `typecheck` through
 * whether or not the analyzer's AnalyzeOptions declares it yet.
 */
export type AnalyzeOptionsV2 = AnalyzeOptions & { typecheck?: TypecheckMode };

function parseTypecheck(v: string | undefined): TypecheckMode | undefined {
  if (v === undefined) return undefined;
  if (!(TYPECHECK_MODES as readonly string[]).includes(v)) throw new CliError(`--typecheck must be auto, on or off (got "${v}")`);
  return v as TypecheckMode;
}

/**
 * The incremental analyzer for `serve --watch`. The real one runs on its own thread, so the server keeps
 * answering while the code is read (it shows the saved scan meanwhile). Where the thread's file is not
 * there (running from source, tests) or a test supplies its own analyzer, it runs in this thread.
 */
function openIncremental(mod: AnalyzerLike, options: AnalyzeOptionsV2, real: boolean): IncrementalLike {
  const here = new mod.IncrementalAnalyzer(options);
  const entry = new URL('./analyze/worker.js', import.meta.url);
  if (!real || !existsSync(fileURLToPath(entry))) return here;
  return new ThreadedAnalyzer(options, here, { entry, memoryLimitMb: memoryLimitMb() });
}

/** The most memory, in MB, lay may use while it reads the code (src/guards.ts). */
function memoryLimitMb(): number {
  const constrained = (process as { constrainedMemory?: () => number }).constrainedMemory?.();
  return memoryCeilingMb({ env: process.env, totalMemBytes: os.totalmem(), ...(constrained ? { constrainedMemBytes: constrained } : {}) });
}

/**
 * The System scan for `serve`: on its own thread, so the server keeps answering while thousands of files are
 * read (a scan in the server's thread held the first page back for tens of seconds). Undefined where the thread's
 * file is not there (running from source, tests): the scan then runs in this thread.
 */
function openSystemScanner(): SystemScanner | undefined {
  const entry = new URL('./system/worker.js', import.meta.url);
  if (!existsSync(fileURLToPath(entry))) return undefined;
  return new ThreadedScanner({ entry, memoryLimitMb: memoryLimitMb() });
}

async function loadAnalyzer(): Promise<AnalyzerModule> {
  const mod = (await import('./analyze/index.js')) as AnalyzerModule;
  if (typeof mod.analyze !== 'function' || typeof mod.IncrementalAnalyzer !== 'function') {
    throw new CliError('analyzer module is incomplete (src/analyze/index.ts must export analyze and IncrementalAnalyzer)');
  }
  return mod;
}

// ---------------------------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------------------------

export const USAGE = `lay ${VERSION} - an evidence-backed model of a TypeScript codebase

usage:
  lay scan [dir] [--out <dir>] [--tsconfig <path>] [--exclude <x>]... [--typecheck auto|on|off] [--json]
      analyze dir (default .) and write <out>/model.ndjson; print stats
  lay check [dir] [--since <git-ref>] [--severity error|warn|info] [--format text|md|json]
            [--json] [--fail-on error|warn|info|none] [--typecheck auto|on|off] [--out <dir>]
      scan fresh and print broken links grouped by file as file:line:col  severity  kind  message
      (shown: --severity and worse, default info = all) and a summary line; exit 1 when any issue
      at/above --fail-on (default error) exists or a rule could not be checked; --since: only issues
      added relative to <git-ref>; --json is short for --format json
  lay serve [dir] [--port N] [--host H] [--watch] [--open] [--out <dir>] [--diff <git-ref>] [--rescan]
            [--tsconfig <path>] [--exclude <x>]... [--config <file>] [--typecheck auto|on|off]
      serve the workbench from the saved scan; scans first if there is none, if it was made with another
      include / exclude / tsconfig, or with --rescan
      --port: default 4777; when it is in use, the next free one
      --watch: re-analyze changed files incrementally and push updates live
      --host: default 127.0.0.1; another address serves the source to your network, with no password
  lay watch [dir] ...                  same as serve --watch
  lay diff <git-ref> [dir] [--format text|md|json] [--json] [--out <dir>] [--typecheck auto|on|off]
      compare the working tree with <git-ref> (the fresh working-tree model is saved to <out>)
  --typecheck: semantic checks for broken links; auto = on when node_modules exist and <= 2500 files
  --tsconfig (scan, check, serve, diff): read the project with this file instead of its own tsconfig.json
  lay never writes into the project it reads. <out> is by default
  <LAY_HOME or ~/.lay>/projects/<folder name>-<hash of its path>; LAY_HOME must be absolute and outside git
  repositories. --out names another folder; it must be outside the project and any git repository, and new,
  empty or made by lay (else exit 2).
  --local-packs (scan, serve, watch, system, packs, test, live, ingest): also run code from the project
  (lay-packs/*.mjs, code packs and source modules named by the config). Off by default.
  <dir>/lay.config.json (optional; scan, check, serve, diff, system, packs and test also take
  --config <file>): include / packInclude / exclude / packs / disable, see docs/PACKS.md
  <dir>/lay.rules.json (optional): forbid rules {"rules":[{"name","from","to","kinds"?,"severity"?}]}
${SYSTEM_USAGE}${SECURITY_USAGE}  lay query <cmd> [dir] [--json] [--out <dir>]
      search <q> [--kinds k,..] [--limit N]    find entities by name / path
      show <x>                                 entity detail with relations and evidence
      deps <x> [--kinds k,..]                  what x depends on (outgoing, with evidence)
      callers <x> [--kinds k,..]               what depends on x (incoming, with evidence)
      flow <x> [--in] [--depth N] [--kinds k]  call/render tree (callees, or callers with --in)
      path <a> <b> [--kinds k,..] [--max N]    shortest dependency paths from a to b
      summary <x>                              summary of a chunk/file/symbol
      cycles                                   file-level import cycles
      table [--kind K] [--sort S] [--dir asc|desc] [--limit N] [--offset N] [--parent <x>] [--filter text]
      broken [--severity error|warn|info] [--kind k,..] [--scope <x>] [--filter text] [--limit N] [--offset N]
                                               broken links (issues) of the saved model, worst first
    <x> is an exact entity id (e.g. sym:src/api.ts#fetchUser) or a name (best search hit is used)
  lay mcp [--root <dir>] [--config <file>] [--no-local-packs]
      Model Context Protocol server over stdio for AI tools; read-only but for its scan tool (docs/AI.md)
  lay projects <dir>... [--json]       what the last saved scan of each folder says; scans nothing
  lay --version | lay help
  Exit codes: 0 done, 1 something was found (check, test, security --fail-on), 2 lay could not do it.

${LIVE_USAGE}`;

// ---------------------------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------------------------

/** Run the CLI. Resolves to the process exit code; calls process.exit only as watchParent says. */
export async function main(argv: string[], ioIn: Partial<CliIO> = {}): Promise<number> {
  const io: CliIO = { ...defaultIO(), ...ioIn };
  const [cmd, ...rest] = argv;
  if (cmd !== undefined && READS_CODE.has(cmd)) {
    const problem = memorySettingProblem(process.env);
    if (problem) io.stderr(`lay: warning: ${problem}\n`);
  }
  try {
    switch (cmd) {
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        io.stdout(USAGE);
        return 0;
      case '--version':
      case '-v':
      case '-V':
      case 'version':
        io.stdout(`${VERSION}\n`);
        return 0;
      case 'scan':
        return await cmdScan(rest, io);
      case 'check':
        return await cmdCheck(rest, io);
      case 'system':
      case 'packs':
      case 'test': {
        if (wantsHelp(rest)) {
          io.stdout(USAGE);
          return 0;
        }
        const { runSystemCommand } = await import('./system/cli.js');
        return await runSystemCommand(cmd, rest, io);
      }
      case 'security': {
        const { runSecurityCommand } = await import('./security/cli.js');
        return await runSecurityCommand(rest, io);
      }
      case 'live':
      case 'ingest':
        return await cmdLive(cmd, rest, io);
      case 'serve':
        return await cmdServe(rest, io, false);
      case 'watch':
        return await cmdServe(rest, io, true);
      case 'diff':
        return await cmdDiff(rest, io);
      case 'query':
        return await cmdQuery(rest, io);
      case 'kit': {
        const { runKitCommand } = await import('./system/kit/cli.js');
        return await runKitCommand(rest, io);
      }
      case 'mcp': {
        if (wantsHelp(rest)) {
          io.stdout(USAGE);
          return 0;
        }
        const { runMcp } = await import('./mcp/index.js');
        return await runMcp({ argv: rest, cwd: io.cwd, env: process.env, input: process.stdin, output: process.stdout, ...(io.signal ? { signal: io.signal } : {}) });
      }
      case 'projects':
        return await cmdProjects(rest, io);
      default:
        throw new CliError(`unknown command: ${cmd} (run "lay help")`);
    }
  } catch (err) {
    // "could not do it" (2) must not look like "found something" (1), whatever the command
    io.stderr(`lay: ${errorMessage(err)}\n`);
    if (process.env.LAY_DEBUG && err instanceof Error && err.stack) io.stderr(err.stack + '\n');
    return 2;
  }
}

/** The commands that read the project's code, which LAY_MAX_MEMORY_MB is about. */
const READS_CODE: ReadonlySet<string> = new Set(['scan', 'check', 'serve', 'watch', 'diff', 'system', 'packs', 'test', 'live']);

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message.split(/\r?\n/)[0] || err.name;
  return String(err);
}

function wantsHelp(args: string[]): boolean {
  const dd = args.indexOf('--');
  const head = dd >= 0 ? args.slice(0, dd) : args;
  return head.includes('--help') || head.includes('-h');
}

function resolveRoot(io: CliIO, dir: string | undefined): string {
  const root = path.resolve(io.cwd, dir ?? '.');
  let ok = false;
  try {
    ok = statSync(root).isDirectory();
  } catch {
    ok = false;
  }
  if (!ok) throw new CliError(`not a directory: ${root}`);
  return root;
}

/** --tsconfig: a file, or a folder with a tsconfig.json. A wrong name must not quietly read other files. */
function resolveTsconfig(io: CliIO, value: string | undefined): string | undefined {
  if (!value) return undefined;
  const given = path.resolve(io.cwd, value);
  const file = statSync(given, { throwIfNoEntry: false })?.isDirectory() ? path.join(given, 'tsconfig.json') : given;
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new CliError(`--tsconfig: there is no file ${file}`);
  return file;
}

/** The folder a command writes into: outside the project, or it throws. */
function resolveOut(io: CliIO, root: string, out: string | undefined): string {
  return resolveOutDir({ root, out, cwd: io.cwd });
}

type PackChoice = Pick<ProjectOptions, 'localPacks' | 'localCode' | 'installedPacks'>;

/** What --local-packs, --no-local-packs and --no-installed-packs ask for. */
function packFlags(values: { 'local-packs'?: boolean; 'no-local-packs'?: boolean; 'no-installed-packs'?: boolean }): PackChoice {
  const localPacks = !values['no-local-packs'];
  return { localPacks, localCode: localPacks && !!values['local-packs'], installedPacks: !values['no-installed-packs'] };
}

/** lay.config.json / --config: include and exclude scope the analyzer, the rest drives the System layer. */
function openProject(io: CliIO, root: string, config: string | undefined, exclude: string[] | undefined, packs: PackChoice = {}): Project {
  const options: ProjectOptions = { root, ...packs };
  if (config !== undefined) options.configPath = path.resolve(io.cwd, config);
  if (exclude?.length) options.exclude = exclude;
  const project = loadProject(options);
  for (const w of project.warnings) io.stderr(`lay: warning: ${w}\n`);
  return project;
}

interface SystemStats {
  file: string;
  nodes: number;
  links: number;
  issues: number;
}

/** saveModel, with what the scan covered, for the commands that use it again. */
function saveScan(outDir: string, model: Model, scope: ScanScope): Promise<string> {
  return saveModel(outDir, withScanScope(model, scope));
}

/** The System layer of `lay scan`. A failure here never fails the scan. */
async function scanAndSaveSystem(io: CliIO, project: Project, model: Model, outDir: string): Promise<SystemStats | undefined> {
  try {
    const system = await scanSystem(project, model, { onProgress: (m) => io.stderr(`  ${m}\n`) });
    const file = (await saveSystem(outDir, system)).replace(/\\/g, '/');
    return { file, nodes: system.nodes.length, links: system.links.length, issues: system.issues.length };
  } catch (err) {
    io.stderr(`lay: warning: the System scan failed: ${errorMessage(err)}\n`);
    return undefined;
  }
}

function parseIntOption(name: string, v: string | undefined, min: number, max: number): number | undefined {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v.trim())) throw new CliError(`--${name} must be an integer, got "${v}"`);
  const n = Number(v);
  if (n < min || n > max) throw new CliError(`--${name} must be between ${min} and ${max}`);
  return n;
}

function parseRelationKinds(v: string | undefined): RelationKind[] | undefined {
  if (v === undefined) return undefined;
  const list = v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const k of list) {
    if (!(RELATION_KINDS as readonly string[]).includes(k)) throw new CliError(`unknown relation kind "${k}" (one of ${RELATION_KINDS.join(', ')})`);
  }
  return list.length ? (list as RelationKind[]) : undefined;
}

const ENTITY_KINDS: readonly EntityKind[] = [...STRUCTURE_KINDS, ...SYMBOL_KINDS, 'external'];

function parseEntityKinds(v: string | undefined): EntityKind[] | undefined {
  if (v === undefined) return undefined;
  const out = new Set<EntityKind>();
  for (const k of v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    if (k === 'symbol') SYMBOL_KINDS.forEach((s) => out.add(s));
    else if (k === 'structure') STRUCTURE_KINDS.forEach((s) => out.add(s));
    else if ((ENTITY_KINDS as readonly string[]).includes(k)) out.add(k as EntityKind);
    else throw new CliError(`unknown entity kind "${k}" (one of ${ENTITY_KINDS.join(', ')}, symbol, structure)`);
  }
  return out.size ? ENTITY_KINDS.filter((k) => out.has(k)) : undefined;
}

// ---------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------

/** Pad every column but the last to its widest cell. `right` = indexes of right-aligned columns. */
export function alignRows(rows: string[][], opts: { indent?: string; right?: number[]; gap?: string } = {}): string[] {
  const indent = opts.indent ?? '';
  const gap = opts.gap ?? '  ';
  const right = new Set(opts.right ?? []);
  const widths: number[] = [];
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, c.length)));
  return rows.map((r) => {
    const cells = r.map((c, i) => {
      if (right.has(i)) return c.padStart(widths[i]);
      return i === r.length - 1 ? c : c.padEnd(widths[i]);
    });
    return (indent + cells.join(gap)).replace(/\s+$/, '');
  });
}

/** Display label: qualified symbol name, file path, chunk dir, package name, external name. */
export function labelOf(s: EntitySummary): string {
  if (s.id.startsWith('sym:')) {
    const hash = s.id.indexOf('#');
    return hash >= 0 ? s.id.slice(hash + 1) : s.name;
  }
  if (s.kind === 'file') return s.file ?? s.name;
  if (s.kind === 'chunk') return s.file || s.name;
  if (s.kind === 'external') return s.id.startsWith('ext:') ? s.id.slice(4) : s.name;
  return s.name;
}

/** `file:line` for symbols; '' for files (their label already is the path), structure and externals. */
export function whereOf(s: EntitySummary): string {
  if (s.file === undefined || isStructureKind(s.kind) || s.kind === 'external') return '';
  return s.line !== undefined ? `${s.file}:${s.line}` : s.file;
}

/** whereOf, else a context label when it adds information beyond the entity label. */
function whereOrContext(s: EntitySummary, context: string): string {
  const w = whereOf(s);
  if (w) return w;
  if (s.kind === 'file' || s.kind === 'external' || !context || context === labelOf(s)) return '';
  return context;
}

function evidenceText(ev: Evidence): string {
  return `${ev.file}:${ev.line}  ${ev.text}`;
}

function plural(n: number, word: string, pluralWord = word + 's'): string {
  return `${n} ${n === 1 ? word : pluralWord}`;
}

function countsLine(counts: Partial<Record<string, number>>, order: readonly string[]): string {
  return order
    .filter((k) => counts[k])
    .map((k) => `${k} ${counts[k]}`)
    .join(' · ');
}

function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
}

function clock(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// ---------------------------------------------------------------------------------------------
// scan
// ---------------------------------------------------------------------------------------------

export interface ScanStats {
  root: string;
  rootName: string;
  model: string;
  generatedAt: string;
  durationMs: number;
  tsconfigs: string[];
  files: number;
  symbols: number;
  externals: number;
  relations: number;
  counts: Partial<Record<EntityKind, number>>;
  relationCounts: Partial<Record<RelationKind, number>>;
  diagnostics: { info: number; warn: number; error: number };
  /** Broken links: analyzer + structure + rules issues (all severities). */
  issues: IssueCounts;
  typecheck: TypecheckInfo;
  dependenciesInstalled: boolean;
}

export function scanStats(model: Model, file: string, durationMs: number, ix?: ModelIndex): ScanStats {
  const kindCounts = new Map<string, number>();
  for (const e of model.entities) kindCounts.set(e.kind, (kindCounts.get(e.kind) ?? 0) + 1);
  const relCounts = new Map<string, number>();
  for (const r of model.relations) relCounts.set(r.kind, (relCounts.get(r.kind) ?? 0) + 1);
  const counts: Partial<Record<EntityKind, number>> = {};
  for (const k of KIND_ORDER) if (kindCounts.get(k)) counts[k] = kindCounts.get(k);
  const relationCounts: Partial<Record<RelationKind, number>> = {};
  for (const k of RELATION_KINDS) if (relCounts.get(k)) relationCounts[k] = relCounts.get(k);
  const diag = { info: 0, warn: 0, error: 0 };
  for (const d of model.diagnostics ?? []) diag[d.level] = (diag[d.level] ?? 0) + 1;
  return {
    root: model.root,
    rootName: model.rootName,
    model: file.replace(/\\/g, '/'),
    generatedAt: model.generatedAt,
    durationMs: Math.round(durationMs),
    tsconfigs: model.tsconfigs ?? [],
    files: kindCounts.get('file') ?? 0,
    symbols: SYMBOL_KINDS.reduce((n, k) => n + (kindCounts.get(k) ?? 0), 0),
    externals: kindCounts.get('external') ?? 0,
    relations: model.relations.length,
    counts,
    relationCounts,
    diagnostics: diag,
    issues: (ix ?? new ModelIndex(model)).totalIssueCounts(),
    typecheck: typecheckInfo(model),
    dependenciesInstalled: model.dependenciesInstalled ?? true,
  };
}

function typecheckInfo(m: Model): TypecheckInfo {
  const t = (m as Partial<Model>).typecheck;
  return t && typeof t === 'object' ? { ...t } : { enabled: false };
}

/** "on (120 files, 1.20 s)" / "off (node_modules missing)". */
function typecheckText(t: TypecheckInfo): string {
  const details: string[] = [];
  if (t.enabled) {
    if (t.files !== undefined) details.push(plural(t.files, 'file'));
    if (t.ms !== undefined) details.push(formatMs(t.ms));
  }
  if (t.reason) details.push(t.reason);
  return `${t.enabled ? 'on' : 'off'}${details.length ? ` (${details.join(', ')})` : ''}`;
}

function issueCountsText(c: IssueCounts): string {
  return `${c.error} error · ${c.warn} warn · ${c.info} info`;
}

export function formatScanStats(model: Model, s: ScanStats, extra: readonly string[] = []): string {
  const lines: string[] = [];
  lines.push(`scanned ${s.rootName} in ${formatMs(s.durationMs)}`);
  lines.push(`  files ${s.files} · symbols ${s.symbols} · externals ${s.externals} · relations ${s.relations}`);
  const symLine = countsLine(s.counts, SYMBOL_KINDS);
  if (symLine) lines.push(`  symbols    ${symLine}`);
  const relLine = countsLine(s.relationCounts, RELATION_KINDS);
  if (relLine) lines.push(`  relations  ${relLine}`);
  lines.push(`  tsconfig   ${s.tsconfigs.length ? s.tsconfigs.join(', ') : '(inferred)'}`);
  const d = s.diagnostics;
  lines.push(`  diagnostics ${d.info} info · ${d.warn} warn · ${d.error} error`);
  lines.push(`  issues     ${issueCountsText(s.issues)} · typecheck ${typecheckText(s.typecheck)}${s.dependenciesInstalled ? '' : ' · dependencies not installed'}`);
  // what "ignorePackages" left out is said too: it is no problem, but nobody should have to guess it
  const problems = (model.diagnostics ?? []).filter((x) => x.level !== 'info' || x.message.includes('"ignorePackages"'));
  const rows = problems.slice(0, 20).map((x) => [x.level, x.file ? (x.line ? `${x.file}:${x.line}` : x.file) : '', x.message]);
  lines.push(...alignRows(rows, { indent: '    ' }));
  if (problems.length > 20) lines.push(`    ... ${problems.length - 20} more`);
  lines.push(...extra, `wrote ${s.model}`);
  return lines.join('\n') + '\n';
}

async function cmdScan(args: string[], io: CliIO): Promise<number> {
  if (wantsHelp(args)) {
    io.stdout(USAGE);
    return 0;
  }
  const { values, positionals } = readArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      out: { type: 'string', short: 'o' },
      tsconfig: { type: 'string' },
      exclude: { type: 'string', multiple: true },
      typecheck: { type: 'string' },
      json: { type: 'boolean' },
      config: { type: 'string' },
      'local-packs': { type: 'boolean' },
      'no-local-packs': { type: 'boolean' },
      'no-installed-packs': { type: 'boolean' },
    },
  });
  if (positionals.length > 1) throw new CliError(`scan takes at most one directory (got ${positionals.length})`);
  const typecheck = parseTypecheck(values.typecheck);
  const root = resolveRoot(io, positionals[0]);
  const outDir = resolveOut(io, root, values.out);
  const tsconfig = resolveTsconfig(io, values.tsconfig);
  const project = openProject(io, root, values.config, values.exclude, packFlags(values));
  const { analyze } = await loadAnalyzer();
  const opts: AnalyzeOptionsV2 = { root, onProgress: (m) => io.stderr(`  ${m}\n`), ...project.analyzeScope };
  if (tsconfig) opts.tsconfig = tsconfig;
  if (typecheck) opts.typecheck = typecheck;
  const t0 = performance.now();
  const model = await analyze(opts);
  const ms = performance.now() - t0;
  await prepareOutDir(outDir);
  const file = await saveScan(outDir, model, scanScopeOf(project.analyzeScope, opts.tsconfig));
  const rules = await loadRules(root);
  const stats = scanStats(model, file, ms, new ModelIndex(model, { rules }));
  const system = await scanAndSaveSystem(io, project, model, outDir);
  if (values.json) io.stdout(JSON.stringify(system ? { ...stats, system } : stats, null, 2) + '\n');
  else {
    const extra = system ? [`  system     ${plural(system.nodes, 'node')} · ${plural(system.links, 'link')} · ${plural(system.issues, 'issue')} (details: lay system) · ${system.file}`] : [];
    io.stdout(formatScanStats(model, stats, extra));
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------
// watch (debounced incremental re-analysis)
// ---------------------------------------------------------------------------------------------

/** The part of IncrementalAnalyzer the watcher needs (injectable for tests). */
export interface WatchTarget {
  isRelevant(absPath: string): boolean;
  update(changedAbsPaths: string[]): Promise<{ model: Model; changedFiles: string[] }>;
}

export interface ModelWatcherOptions {
  root: string;
  analyzer: WatchTarget;
  /** Default 250 ms. */
  debounceMs?: number;
  /** Extra ignore predicate (e.g. a custom --out dir inside root). */
  ignore?: (absPath: string) => boolean;
  /** Root-relative POSIX paths of the files in the current model (to expand directory events). */
  knownFiles?: () => readonly string[];
  /** Updates wait for this first (background initial analysis). */
  ready?: Promise<unknown>;
  /** How a file was when lay began (src/written.ts). */
  before?: (file: string) => string | undefined;
  onUpdate: (r: { model: Model; changedFiles: string[]; paths: string[]; ms: number }) => void | Promise<void>;
  onNoChange?: (paths: string[], ms: number) => void;
  onError?: (err: unknown) => void;
  /** Start fs.watch on root (default true; tests can feed paths with push()). */
  watchFs?: boolean;
}

export interface ModelWatcher {
  /** Feed one changed absolute path (what the fs.watch callback does). */
  push(absPath: string): void;
  /** Resolves when no update is pending or running. */
  idle(): Promise<void>;
  close(): Promise<void>;
}

/** Directory names whose contents never trigger updates (mirrors the analyzer's ignore list). */
const WATCH_IGNORED_DIRS = new Set(['node_modules', '.git', '.lay', 'dist', 'build', 'out', 'coverage', '.next', '.expo', '.turbo', '.vercel']);

function relSegments(root: string, abs: string): string[] | undefined {
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  return rel.split(/[\\/]+/).filter(Boolean);
}

/** True if a path is inside an ignored directory (node_modules, .git, .lay, dist, ...) or outside root. */
export function isIgnoredWatchPath(root: string, abs: string): boolean {
  const segs = relSegments(root, abs);
  if (!segs) return true;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const isLast = i === segs.length - 1;
    if (WATCH_IGNORED_DIRS.has(s)) return true;
    if (!isLast && isVendorDir(path.resolve(root), segs, i)) return true;
    if (!isLast && ((s === 'ios' && segs[i + 1] === 'Pods') || (s === 'android' && segs[i + 1] === 'build'))) return true;
  }
  return false;
}

/**
 * The spelling of a directory that fs.watch can take: Node 24 aborts the whole process when it is given
 * a Windows 8.3 short path (C:\Users\LONGNA~1\...). A missing path is returned as is, so watch reports it.
 */
function watchablePath(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}

export function watchModel(o: ModelWatcherOptions): ModelWatcher {
  const root = path.resolve(o.root);
  const debounceMs = o.debounceMs ?? 250;
  const pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let closed = false;
  let fsWatcher: FSWatcher | undefined;

  /**
   * A directory event (folder renamed/moved/deleted) does not list the files inside it, but
   * Windows also reports a plain `change` on the parent directory of every saved file. So:
   * - path gone                          -> the model's files under it (folder deleted or moved away)
   * - directory the model has files in   -> nothing (those files report their own edits)
   * - directory the model has no files in -> walk it (new or moved-in folder)
   */
  const expandDirectory = (abs: string): string[] => {
    const segs = relSegments(root, abs);
    if (!segs) return [];
    const prefix = segs.join('/') + '/';
    const prefixKey = IS_WIN ? prefix.toLowerCase() : prefix;
    const known: string[] = [];
    for (const f of o.knownFiles?.() ?? []) {
      const k = IS_WIN ? f.toLowerCase() : f;
      if (k.startsWith(prefixKey)) known.push(path.join(root, ...f.split('/')));
    }
    let isDir: boolean;
    try {
      isDir = statSync(abs).isDirectory();
    } catch {
      return known; // gone
    }
    if (!isDir || known.length > 0) return [];
    const out: string[] = [];
    let n = 0;
    const walk = (dir: string): void => {
      for (const d of readDirents(dir)) {
        if (++n > 20000) return;
        const child = path.join(dir, d.name);
        if (d.isDirectory()) {
          if (!WATCH_IGNORED_DIRS.has(d.name)) walk(child);
        } else if (o.analyzer.isRelevant(child)) out.push(child);
      }
    };
    walk(abs);
    return out;
  };

  const add = (abs: string): boolean => {
    if (isIgnoredWatchPath(root, abs) || o.ignore?.(abs)) return false;
    if (o.analyzer.isRelevant(abs)) {
      pending.add(abs);
      return true;
    }
    let added = false;
    for (const f of expandDirectory(abs)) {
      if (!isIgnoredWatchPath(root, f) && !o.ignore?.(f) && o.analyzer.isRelevant(f)) {
        pending.add(f);
        added = true;
      }
    }
    return added;
  };

  const schedule = (): void => {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  };

  const flush = (): void => {
    timer = undefined;
    if (closed || running || pending.size === 0) return;
    const paths = [...pending].sort(compareStrings);
    pending.clear();
    running = (async () => {
      try {
        await o.ready;
      } catch {
        /* reported by whoever owns the ready promise */
      }
      if (closed) return;
      const t0 = performance.now();
      try {
        const res = await o.analyzer.update(paths);
        const ms = performance.now() - t0;
        if (closed) return;
        if (res.changedFiles.length > 0) await o.onUpdate({ model: res.model, changedFiles: res.changedFiles, paths, ms });
        else o.onNoChange?.(paths, ms);
      } catch (err) {
        o.onError?.(err);
      }
    })().finally(() => {
      running = undefined;
      if (!closed && pending.size > 0 && !timer) flush();
    });
  };

  const push = (abs: string): void => {
    if (closed) return;
    if (add(path.resolve(root, abs))) schedule();
  };

  if (o.watchFs !== false) {
    try {
      const wrote = writes({ before: o.before });
      // Event names are relative, so they resolve against `root` as the analyzer spells it.
      fsWatcher = fsWatch(watchablePath(root), { recursive: true, persistent: true }, (event, filename) => {
        if (filename === null || filename === undefined) return;
        const abs = path.resolve(root, String(filename));
        if (!isIgnoredWatchPath(root, abs) && wrote(event, abs)) push(abs);
      });
      fsWatcher.on('error', (err) => o.onError?.(err));
    } catch (err) {
      // e.g. ENOSPC on Linux, where watching a tree takes an inotify watch for each folder and file in it
      o.onError?.(new Error(`file watching could not start, so restart lay to see changes: ${errorMessage(err)}`));
    }
  }

  return {
    push,
    async idle(): Promise<void> {
      for (let i = 0; i < 10000; i++) {
        if (running) {
          await running;
          continue;
        }
        if (timer || pending.size > 0) {
          await new Promise((r) => setTimeout(r, Math.max(10, debounceMs / 2)));
          continue;
        }
        return;
      }
    },
    async close(): Promise<void> {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      pending.clear();
      fsWatcher?.close();
      fsWatcher = undefined;
      if (running) await running.catch(() => undefined);
    },
  };
}

/** What changes in a folder while it is read for the first time, which can take minutes. The watcher starts after that. */
function changesMeanwhile(root: string, before?: (file: string) => string | undefined): { names: ReadonlySet<string>; close(): void } {
  const names = new Set<string>();
  const wrote = writes({ before });
  let watching: FSWatcher | undefined;
  try {
    watching = fsWatch(watchablePath(root), { recursive: true, persistent: false }, (event, filename) => {
      const abs = filename && path.resolve(root, String(filename));
      if (abs && !isIgnoredWatchPath(root, abs) && wrote(event, abs)) names.add(abs);
    });
    watching.on('error', () => undefined);
  } catch {
    /* the watcher will say why it cannot start */
  }
  return { names, close: () => watching?.close() };
}

function readDirents(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Files whose content hash differs between two models (added, removed or changed), sorted. */
export function changedFilesBetween(before: Model, after: Model): string[] {
  const hashes = (m: Model): Map<string, string> => {
    const out = new Map<string, string>();
    for (const e of m.entities) if (e.kind === 'file' && e.file !== undefined) out.set(e.file, e.hash ?? '');
    return out;
  };
  const a = hashes(before);
  const b = hashes(after);
  const changed = new Set<string>();
  for (const [f, h] of b) if (a.get(f) !== h) changed.add(f);
  for (const f of a.keys()) if (!b.has(f)) changed.add(f);
  return [...changed].sort(compareStrings);
}

/** Do two scans say the same? One item after the other: the text of a whole large map is longer than a string can be. */
export function sameFacts(a: Model, b: Model): boolean {
  const facts = (m: Partial<Model>): unknown[][] => [
    [m.typecheck?.enabled ?? false, m.dependenciesInstalled ?? true],
    m.tsconfigs ?? [],
    m.diagnostics ?? [],
    m.issues ?? [],
    m.entities ?? [],
    m.relations ?? [],
  ];
  const others = facts(b);
  return facts(a).every((list, i) => list.length === others[i].length && list.every((item, n) => JSON.stringify(item) === JSON.stringify(others[i][n])));
}

// ---------------------------------------------------------------------------------------------
// serve
// ---------------------------------------------------------------------------------------------

export interface ServeOptions {
  root: string;
  outDir: string;
  uiDir: string;
  port?: number;
  host?: string;
  watch?: boolean;
  rescan?: boolean;
  diffRef?: string;
  tsconfig?: string;
  exclude?: string[];
  /** Absolute path of a --config file (default: <root>/lay.config.json). */
  configPath?: string;
  /** false = run no lay-packs/ code from the repo. */
  localPacks?: boolean;
  /** --local-packs: also run the code packs the project brings. */
  localCode?: boolean;
  /** false = leave the installed kits out (--no-installed-packs). */
  installedPacks?: boolean;
  /** AnalyzeOptions.typecheck passthrough. */
  typecheck?: TypecheckMode;
  /** A live traffic handler the caller owns (`lay live`). Default: one over <outDir>/live, closed on stop. */
  live?: LiveHandler<IncomingMessage, ServerResponse>;
  /** Progress and per-update log lines. */
  log: (line: string) => void;
  debounceMs?: number;
  /** Asks the editor that started lay to open a file. */
  openFile?: (at: OpenRequest) => void;
  /** How the security check reaches a server. Default: the global fetch. */
  fetch?: typeof globalThis.fetch;
  /** Test hook: analyzer module override (structurally what src/analyze/index.ts exports). */
  analyzer?: AnalyzerLike;
  /** Test hook: what runs the System scans (default: a thread of their own, or this one where there is none). */
  systemScanner?: SystemScanner;
}

/** The incremental analyzer surface serve/watch uses. */
export interface IncrementalLike extends WatchTarget {
  init(): Promise<Model>;
  dispose(): void;
}

/** The analyzer module surface serve/watch uses. */
export interface AnalyzerLike {
  analyze(options: AnalyzeOptions): Promise<Model>;
  IncrementalAnalyzer: new (options: AnalyzeOptions) => IncrementalLike;
}

export interface ServeSession {
  server: RunningServer;
  url: string;
  /** Current revision of the served model. */
  revision(): number;
  /** Current served model. */
  model(): Model;
  /** The System model the workbench serves, after any scan already asked for. */
  system(): Promise<SystemModel | undefined>;
  /** Resolves when the background initial analysis (watch with an existing model) has finished. */
  ready: Promise<void>;
  /** Resolves when no watch update is pending or running. */
  idle(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Load (or scan) the model, start the server, and in watch mode keep the model current.
 * `<root>/lay.rules.json` is read at start and again on every model update; in watch mode an
 * edit of the rules file alone also re-applies the rules (no re-analysis needed).
 */
export async function runServe(o: ServeOptions): Promise<ServeSession> {
  const open: Array<() => void> = [];
  try {
    return await startServe(o, open);
  } catch (err) {
    // the thread that reads the code would keep lay alive, and who started lay waits for its end
    for (const close of open) close();
    throw err;
  }
}

/** `open`: what has to be closed when it cannot be started after all. */
async function startServe(o: ServeOptions, open: Array<() => void>): Promise<ServeSession> {
  const log = o.log;
  const projectOptions: ProjectOptions = { root: o.root };
  if (o.configPath !== undefined) projectOptions.configPath = o.configPath;
  if (o.exclude?.length) projectOptions.exclude = o.exclude;
  if (o.localPacks !== undefined) projectOptions.localPacks = o.localPacks;
  if (o.localCode !== undefined) projectOptions.localCode = o.localCode;
  if (o.installedPacks !== undefined) projectOptions.installedPacks = o.installedPacks;
  // whoever called: nothing is written inside the project or through a link
  assertOutDir(o.outDir, o.root);
  await prepareOutDir(o.outDir);
  const project = loadProject(projectOptions);
  for (const w of project.warnings) log(`warning: ${w}`);
  const analyzeOpts: AnalyzeOptionsV2 = { root: o.root, onProgress: (m) => log(`  ${m}`), ...project.analyzeScope };
  if (o.tsconfig) analyzeOpts.tsconfig = o.tsconfig;
  if (o.typecheck) analyzeOpts.typecheck = o.typecheck;
  const readRules = async (): Promise<RulesConfig | undefined> => {
    const r = await loadRules(o.root);
    for (const e of r?.errors ?? []) log(`warning: ${e}`);
    return r;
  };
  let rules = await readRules();
  const getAnalyzer = async (): Promise<AnalyzerLike> => o.analyzer ?? (await loadAnalyzer());

  const wanted = scanScopeOf(project.analyzeScope, o.tsconfig);
  let model: Model | undefined;
  /** A saved scan of something else was found (and said so). */
  let mismatched = false;
  if (!o.rescan) {
    try {
      model = await loadModel(o.outDir);
    } catch (err) {
      log(`ignoring unreadable model (${errorMessage(err)}); rescanning`);
      model = undefined;
    }
    const why = model && scanMismatch(model, o.root, wanted);
    if (why) {
      log(`${why}; scanning ${o.root} again`);
      model = undefined;
      mismatched = true;
    }
  }
  // the parts saved with that scan are shown, like the scan itself, until they are read again
  const partsOnDisk = model && (await loadSystem(o.outDir).catch((err: unknown) => void log(`ignoring unreadable parts (${errorMessage(err)})`)));
  // an --out that two projects share can hold the code of one and the parts of the other
  const savedSystem = partsOnDisk && typeof partsOnDisk.root === 'string' && sameFolder(partsOnDisk.root, o.root) ? partsOnDisk : undefined;

  let incremental: IncrementalLike | undefined;
  let backgroundInit = false;
  let meanwhile: ReturnType<typeof changesMeanwhile> | undefined;
  const was = o.watch ? asItWas(o.root, (dir) => isIgnoredWatchPath(path.resolve(o.root), dir)) : undefined;
  if (was) open.push(was.stop);
  if (o.watch) {
    const mod = await getAnalyzer();
    const reader = openIncremental(mod, analyzeOpts, o.analyzer === undefined);
    open.push(() => reader.dispose());
    incremental = reader;
    if (!model) {
      if (!mismatched) log(o.rescan ? `scanning ${o.root}` : `no model at ${modelPath(o.outDir)}; scanning ${o.root}`);
      const t0 = performance.now();
      meanwhile = changesMeanwhile(o.root, was?.get);
      open.push(meanwhile.close);
      model = await reader.init();
      await saveScan(o.outDir, model, wanted);
      log(`scanned in ${formatMs(performance.now() - t0)}`);
    } else backgroundInit = true;
  } else if (!model) {
    if (!mismatched) log(o.rescan ? `scanning ${o.root}` : `no model at ${modelPath(o.outDir)}; scanning ${o.root}`);
    const mod = await getAnalyzer();
    const t0 = performance.now();
    model = await mod.analyze(analyzeOpts);
    await saveScan(o.outDir, model, wanted);
    log(`scanned in ${formatMs(performance.now() - t0)}`);
  } else log(`using the scan saved ${scanAge(model)}; --rescan refreshes it`);

  let current: Model = model;
  let index = new ModelIndex(current, { rules });
  let revision = 0;
  let base: Model | undefined;
  let diff: ModelDiff | undefined;
  // Both sides use the working tree's rules, so adding a rule never shows old violations as new.
  const rediff = (): void => {
    if (base) diff = diffModels(base, current, { rules, headIndex: index });
  };
  if (o.diffRef) {
    log(`analyzing git ref ${o.diffRef}`);
    const { analyzeGitRef } = await import('./diff/index.js');
    const gitOpts: GitAnalyzeOptions = { onProgress: (m) => log(`  ${m}`), ...project.analyzeScope };
    if (o.tsconfig) gitOpts.tsconfig = o.tsconfig;
    if (o.typecheck) gitOpts.typecheck = o.typecheck;
    base = await analyzeGitRef(o.root, o.diffRef, gitOpts);
    rediff();
    log(`diff vs ${o.diffRef}: ${diffStatsLine(diff!)}`);
  }

  // The System model: recomputed after model changes; /api/system waits for a scan in progress.
  // a test's own analyzer means the thread's file is not wanted either
  const scanner = o.systemScanner ?? (o.analyzer === undefined ? openSystemScanner() : undefined);
  const system = new SystemSession({
    ...projectOptions,
    outDir: o.outDir,
    ...(scanner ? { scanner } : {}),
    log: (line) => log(`  ${line}`),
    onChange: (files) => {
      revision++;
      server.notify({ revision, changedFiles: files, generatedAt: current.generatedAt });
      log(`[${clock()}] r${revision} · system updated: ${changeSummary(files)}`);
    },
    onSettled: (event) => server.notifyParts(event),
    ...(savedSystem ? { saved: savedSystem } : {}),
  });

  // Live traffic: what `lay live`, `lay ingest` and the capture preload stored under <out>/live, shown in
  // the workbench, plus ingest on this server's own port.
  const ownLive = o.live ? undefined : await openWorkbenchLive(o, () => system.get());
  const live = o.live ?? ownLive?.handler;

  /** A scan saved earlier is being served while the files are read again (watch mode only). */
  let refreshing = backgroundInit;
  /** Why the background read failed; the page says so next to the saved scan it keeps showing. */
  let refreshFailed: string | undefined;

  const security = openSecurity({
    place: { root: o.root, outDir: o.outDir, ...(o.configPath !== undefined && { config: o.configPath }), ...(o.exclude?.length && { exclude: o.exclude }) },
    canChange: isLoopbackBind(o.host ?? DEFAULT_HOST),
    fetch: (url, init) => (o.fetch ?? globalThis.fetch)(url, init),
    pages: () => server.pages(),
    changed: () => server.notifySecurity(security.brief().revision),
    log,
  });

  const server: RunningServer = await startServer({
    ...(live ? { live } : {}),
    security,
    refreshing: () => refreshing,
    refreshFailed: () => refreshFailed,
    getSystem: () => system.get(),
    peekSystem: () => system.peek(),
    port: o.port ?? DEFAULT_PORT,
    host: o.host ?? DEFAULT_HOST,
    root: o.root,
    uiDir: o.uiDir,
    getIndex: () => index,
    getDiff: () => diff,
    watching: !!o.watch,
    ...(o.openFile ? { openFile: o.openFile } : {}),
    log,
  }).catch(async (err: unknown) => {
    await security.close();
    await ownLive?.handler.close();
    await ownLive?.store.close();
    throw err;
  });
  if (ownLive) ownLive.listener.port = server.port;

  const swap = async (next: Model, changedFiles: string[]): Promise<void> => {
    rules = await readRules();
    current = next;
    index = new ModelIndex(next, { rules });
    revision++;
    rediff();
    void system.refresh(next);
    server.notify({ revision, changedFiles, generatedAt: next.generatedAt });
  };
  void system.refresh(current);

  let stopped = false;
  let ready: Promise<void> = Promise.resolve();
  if (backgroundInit && incremental) {
    const inc = incremental;
    const stale = current;
    log(`serving the scan saved ${scanAge(stale)} and re-analyzing in the background (--rescan refreshes it before serving)`);
    ready = (async () => {
      const t0 = performance.now();
      try {
        const fresh = await inc.init();
        refreshing = false;
        if (stopped) return;
        const changed = changedFilesBetween(stale, fresh);
        if (changed.length > 0 || !sameFacts(stale, fresh)) {
          await swap(fresh, changed);
          log(`[${clock()}] r${revision} · initial analysis: ${changeSummary(changed)} · ${formatMs(performance.now() - t0)}`);
        } else {
          current = fresh;
          index = new ModelIndex(fresh, { rules });
          rediff();
          server.notify({ revision, changedFiles: [], generatedAt: fresh.generatedAt }); // the page drops its "updating" note
          log(`[${clock()}] initial analysis: saved model is current · ${formatMs(performance.now() - t0)}`);
        }
        await saveScan(o.outDir, fresh, wanted).catch((err: unknown) => log(`could not save ${modelPath(o.outDir)}: ${errorMessage(err)}`));
      } catch (err) {
        refreshing = false;
        refreshFailed = errorMessage(err);
        if (!stopped) server.notify({ revision, changedFiles: [], generatedAt: current.generatedAt });
        log(`initial analysis failed: ${errorMessage(err)} (serving the saved model; live updates may not work)`);
        throw err;
      }
    })();
    ready.catch(() => undefined);
  }

  let watcher: ModelWatcher | undefined;
  if (o.watch && incremental) {
    const outDir = o.outDir;
    watcher = watchModel({
      root: o.root,
      analyzer: incremental,
      debounceMs: o.debounceMs,
      ready,
      before: was?.get,
      ignore: (abs) => isInsideDir(outDir, abs),
      knownFiles: () => index.ofKind('file').map((e) => e.file ?? '').filter(Boolean),
      onUpdate: async ({ model: next, changedFiles, ms }) => {
        // Serve first, then persist: a failed save must not leave the server behind the analyzer.
        await swap(next, changedFiles);
        log(`[${clock()}] r${revision} · ${changeSummary(changedFiles)} · ${formatMs(ms)}`);
        await saveScan(outDir, next, wanted).catch((err: unknown) => log(`[${clock()}] could not save ${modelPath(outDir)}: ${errorMessage(err)}`));
      },
      onNoChange: (paths, ms) => {
        // no new code facts, but packs also read comments and other text
        void system.refresh(undefined, paths.map((p) => relPosix(o.root, p)));
        log(`[${clock()}] no fact changes (${paths.length === 1 ? relPosix(o.root, paths[0]) : plural(paths.length, 'file')} touched) · ${formatMs(ms)}`);
      },
      onError: (err) => log(`[${clock()}] update failed: ${errorMessage(err)}`),
    });
    for (const name of meanwhile?.names ?? []) watcher.push(name);
    meanwhile?.close();
  }

  // Compose files, env examples, manifests, lay.config.json...: only packs read these.
  let inputs: InputWatcher | undefined;
  if (o.watch && incremental) {
    const inc = incremental;
    const scope = JSON.stringify(project.analyzeScope);
    inputs = watchPackInputs({
      root: o.root,
      outDir: o.outDir,
      before: was?.get,
      ...(o.configPath !== undefined ? { configPath: o.configPath } : {}),
      ...(o.debounceMs !== undefined ? { debounceMs: o.debounceMs } : {}),
      handledByAnalyzer: (abs) => inc.isRelevant(abs),
      onChange: (files) => {
        if (files.some((f) => f === CONFIG_FILE || (o.configPath !== undefined && f === path.basename(o.configPath)))) {
          try {
            if (JSON.stringify(loadProject(projectOptions).analyzeScope) !== scope) log(`[${clock()}] include / exclude changed: restart lay to re-scan the code model`);
          } catch (err) {
            log(`[${clock()}] ${errorMessage(err)}`);
          }
        }
        void system.refresh(undefined, files);
      },
      onInstalled: () => security.filesChanged(),
    });
  }

  // The rules file is not source: the analyzer's watcher ignores it, so watch it here.
  let rulesWatcher: FSWatcher | undefined;
  let rulesTimer: NodeJS.Timeout | undefined;
  let rulesReload: Promise<void> = Promise.resolve();
  if (o.watch) {
    const reloadRules = async (): Promise<void> => {
      const next = await readRules();
      if (stopped || JSON.stringify(next ?? null) === JSON.stringify(rules ?? null)) return;
      rules = next;
      index = new ModelIndex(current, { rules });
      revision++;
      rediff();
      server.notify({ revision, changedFiles: [RULES_FILE], generatedAt: current.generatedAt });
      log(`[${clock()}] r${revision} · ${RULES_FILE} ${next ? `applied (${plural(next.rules.length, 'rule')})` : 'removed'}`);
    };
    try {
      rulesWatcher = fsWatch(watchablePath(o.root), { persistent: false }, (_event, filename) => {
        if (filename === null || filename === undefined || String(filename) !== RULES_FILE) return;
        if (rulesTimer) clearTimeout(rulesTimer);
        rulesTimer = setTimeout(() => {
          rulesTimer = undefined;
          rulesReload = rulesReload.then(reloadRules).catch((err: unknown) => log(`[${clock()}] could not reload ${RULES_FILE}: ${errorMessage(err)}`));
        }, o.debounceMs ?? 250);
      });
      rulesWatcher.on('error', () => undefined);
    } catch {
      rulesWatcher = undefined; // watching is best effort
    }
  }

  let stopping: Promise<void> | undefined;
  return {
    server,
    url: server.url,
    revision: () => revision,
    model: () => current,
    system: () => system.get(),
    ready: ready.catch(() => undefined),
    idle: async () => {
      await ready.catch(() => undefined);
      await watcher?.idle();
      await rulesReload;
      await system.idle();
      await security.idle();
    },
    stop(): Promise<void> {
      if (stopping) return stopping;
      stopped = true;
      stopping = (async () => {
        if (rulesTimer) clearTimeout(rulesTimer);
        rulesWatcher?.close();
        inputs?.close();
        was?.stop();
        await watcher?.close();
        await security.close();
        await ownLive?.handler.close();
        await server.close();
        await ownLive?.store.close().catch((err: unknown) => log(`could not save live traffic: ${errorMessage(err)}`));
        await ready.catch(() => undefined);
        await system.close();
        incremental?.dispose();
      })();
      return stopping;
    },
  };
}

/** The workbench's own live layer: the store under <outDir>/live and the HTTP handler over it. */
async function openWorkbenchLive(o: ServeOptions, getSystem: () => Promise<SystemModel | undefined>) {
  try {
    const [{ loadLiveConfigDetailed }, { openLiveStore }, { createLiveHandler, isLoopbackName }] = await Promise.all([
      import('./live/config.js'),
      import('./live/store.js'),
      import('./live/http.js'),
    ]);
    // warnings about the file itself are already printed by loadProject
    const { config } = loadLiveConfigDetailed(o.root, o.configPath);
    const store = await openLiveStore({ dir: path.join(o.outDir, 'live'), ...(config.retentionDays ? { retentionDays: config.retentionDays } : {}) });
    const host = o.host ?? DEFAULT_HOST;
    // beyond loopback the handler only takes data in, and only with the token
    const listener: LiveListener = { host, port: o.port ?? DEFAULT_PORT, ingestOnly: !isLoopbackName(host) };
    const token = process.env[config.tokenEnv ?? 'LAY_TOKEN'] || undefined;
    const log = (line: string): void => o.log(`  ${line}`);
    const handler = createLiveHandler({ store, getSystem, listener, config, log, ...(token ? { token } : {}) });
    return { handler, store, listener };
  } catch (err) {
    o.log(`warning: live traffic is off: ${errorMessage(err)}`);
    return undefined;
  }
}

function isInsideDir(dir: string, abs: string): boolean {
  const rel = path.relative(dir, abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function relPosix(root: string, abs: string): string {
  return path.relative(root, abs).replace(/\\/g, '/');
}

function changeSummary(files: string[]): string {
  if (files.length === 0) return 'facts changed';
  const shown = files.slice(0, 3).join(', ');
  return `${plural(files.length, 'file')} changed (${shown}${files.length > 3 ? `, +${files.length - 3}` : ''})`;
}

/** Default built-UI directory: next to the compiled cli.js (dist/ui); dist/ui when running from src. */
export function defaultUiDir(): string {
  if (process.env.LAY_UI_DIR) return path.resolve(process.env.LAY_UI_DIR);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const beside = path.join(here, 'ui');
  if (existsSync(path.join(beside, 'index.html'))) return beside;
  const dev = path.join(here, '..', 'dist', 'ui');
  if (existsSync(path.join(dev, 'index.html'))) return dev;
  return beside;
}

/**
 * The program that opens a URL, always as an absolute path: a bare "cmd" or "xdg-open" would be looked
 * for in the current folder first (Windows) or through a relative PATH entry, and that is the project.
 */
export function browserCommand(url: string, env: NodeJS.ProcessEnv = process.env): { file: string; args: string[]; options: { cwd: string; windowsVerbatimArguments?: boolean } } {
  if (process.platform === 'win32') {
    const system32 = path.join(env.SystemRoot ?? env.windir ?? 'C:\\Windows', 'System32');
    return { file: path.join(system32, 'cmd.exe'), args: ['/d', '/c', 'start', '""', url], options: { cwd: system32, windowsVerbatimArguments: true } };
  }
  // The system's own opener first; a package can install an "xdg-open" into node_modules/.bin.
  const PATH = (env.PATH ?? '')
    .split(path.delimiter)
    .filter((dir) => !/(^|[\\/])node_modules([\\/]|$)/.test(dir))
    .join(path.delimiter);
  const names = process.platform === 'darwin' ? ['/usr/bin/open'] : ['/usr/bin/xdg-open', 'xdg-open'];
  let file: string | undefined;
  for (const name of names) file ??= findProgram(name, os.homedir(), { ...env, PATH });
  return { file: file ?? '', args: [url], options: { cwd: os.homedir() } };
}

/** Open a URL in the default browser (start "" <url> / open / xdg-open). */
export function openInBrowser(url: string): void {
  try {
    const { file, args, options } = browserCommand(url);
    if (!file) return;
    const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true, ...options });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    /* best effort */
  }
}

function waitForStop(signal: AbortSignal | undefined, handleSignals: boolean): Promise<void> {
  return new Promise((resolve) => {
    const cleanups: Array<() => void> = [];
    const done = (): void => {
      for (const c of cleanups) c();
      resolve();
    };
    if (signal) {
      if (signal.aborted) return done();
      const onAbort = (): void => done();
      signal.addEventListener('abort', onAbort, { once: true });
      cleanups.push(() => signal.removeEventListener('abort', onAbort));
    }
    if (handleSignals) {
      const onSig = (): void => done();
      process.once('SIGINT', onSig);
      process.once('SIGTERM', onSig);
      cleanups.push(() => {
        process.off('SIGINT', onSig);
        process.off('SIGTERM', onSig);
      });
    }
  });
}

/**
 * LAY_EXIT_WITH_PARENT=1 (the desktop app sets it and pipes stdin): serve stops when the input ends. The
 * pipe closes however the parent ends, so a crash or a forced quit leaves no server holding the port.
 */
function watchParent(input: Readable) {
  const gone = new AbortController();
  let serving = false;
  let released = false;
  const end = (): void => {
    if (released) return;
    // Still scanning for the first time: there is nothing to save, and the scan can take many minutes.
    if (!serving && input === process.stdin) process.exit(0);
    gone.abort();
  };
  input.on('end', end).on('close', end).on('error', end).resume();
  return {
    signal: gone.signal,
    serving: (): void => {
      serving = true;
    },
    release: (): void => {
      released = true;
      input.destroy(); // an open input would keep the process running
    },
  };
}

async function cmdServe(args: string[], io: CliIO, forceWatch: boolean): Promise<number> {
  if (wantsHelp(args)) {
    io.stdout(USAGE);
    return 0;
  }
  const { values, positionals } = readArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      port: { type: 'string', short: 'p' },
      host: { type: 'string' },
      watch: { type: 'boolean', short: 'w' },
      open: { type: 'boolean' },
      out: { type: 'string', short: 'o' },
      diff: { type: 'string' },
      rescan: { type: 'boolean' },
      tsconfig: { type: 'string' },
      exclude: { type: 'string', multiple: true },
      typecheck: { type: 'string' },
      config: { type: 'string' },
      'local-packs': { type: 'boolean' },
      'no-local-packs': { type: 'boolean' },
      'no-installed-packs': { type: 'boolean' },
    },
  });
  if (positionals.length > 1) throw new CliError(`${forceWatch ? 'watch' : 'serve'} takes at most one directory (got ${positionals.length})`);
  const typecheck = parseTypecheck(values.typecheck);
  const root = resolveRoot(io, positionals[0]);
  const outDir = resolveOut(io, root, values.out);
  const port = parseIntOption('port', values.port, 0, 65535) ?? DEFAULT_PORT;
  const watch = forceWatch || !!values.watch;
  const host = values.host ?? DEFAULT_HOST;
  const serveOpts: ServeOptions = {
    root,
    outDir,
    uiDir: io.uiDir ?? defaultUiDir(),
    port,
    host,
    watch,
    rescan: !!values.rescan,
    log: (line) => io.stderr(line + '\n'),
  };
  if (values.config !== undefined) serveOpts.configPath = path.resolve(io.cwd, values.config);
  Object.assign(serveOpts, packFlags(values));
  if (values.diff) serveOpts.diffRef = values.diff;
  const tsconfig = resolveTsconfig(io, values.tsconfig);
  if (tsconfig) serveOpts.tsconfig = tsconfig;
  if (values.exclude?.length) serveOpts.exclude = values.exclude;
  if (typecheck) serveOpts.typecheck = typecheck;
  if (io.fetch) serveOpts.fetch = io.fetch;
  if (!existsSync(path.join(serveOpts.uiDir, 'index.html'))) io.stderr(`note: UI not built (${serveOpts.uiDir}); run npm run build\n`);
  // said before anything is served, so it can still be stopped
  if (!isLoopbackBind(host)) {
    io.stderr(
      `lay: warning: --host ${host || '""'} is not a loopback address: anyone who can reach this computer over the network can read the project's source and its list of known vulnerabilities here, with no password\n`,
    );
  }

  // lay's VS Code extension reads this line and opens the file: `openAsked` in vscode/src/server.ts
  if (process.env.LAY_HOST === 'vscode') serveOpts.openFile = (at) => io.stdout(`open in the editor: ${JSON.stringify(at)}\n`);
  const parent = process.env.LAY_EXIT_WITH_PARENT === '1' ? watchParent(io.stdin ?? process.stdin) : undefined;
  try {
    const session = await runServe(serveOpts);
    parent?.serving();
    const m = session.model();
    if (port !== 0 && Number(new URL(session.url).port || 80) !== port) io.stderr(`lay: port ${port} is in use, so lay took the next free one\n`);
    io.stdout(`lay ${VERSION} · serving ${m.rootName} at ${session.url}${watch ? ' · watching for changes' : ''}\n`);
    if (!io.signal) io.stdout('press Ctrl+C to stop\n');
    if (values.open) (io.openUrl ?? openInBrowser)(session.url);
    io.onServe?.(session);
    const stop = parent ? AbortSignal.any(io.signal ? [io.signal, parent.signal] : [parent.signal]) : io.signal;
    await waitForStop(stop, io.handleSignals ?? !io.signal);
    await session.stop();
    return 0;
  } finally {
    parent?.release();
  }
}

// ---------------------------------------------------------------------------------------------
// live, ingest (src/live)
// ---------------------------------------------------------------------------------------------

/**
 * What src/live needs from the rest of lay. One System model per process: a running workbench's own, so
 * `lay live` never scans the same repo twice, otherwise one scan that every caller shares.
 */
export function liveDeps(io: CliIO): LiveCliDeps {
  let workbench: Promise<ServeSession> | undefined;
  const scans = new Map<string, Promise<SystemModel>>();
  const scan = async (root: string, configPath: string | undefined, packs: PackChoice): Promise<SystemModel> => {
    const project = loadProject({ root, ...(configPath ? { configPath } : {}), ...packs });
    for (const w of project.warnings) io.stderr(`lay: warning: ${w}\n`);
    io.stderr(`analyzing ${root}\n`);
    const { analyze } = await loadAnalyzer();
    const options: AnalyzeOptionsV2 = { root, ...project.analyzeScope, typecheck: 'off', onProgress: (m) => io.stderr(`  ${m}\n`) };
    return scanSystem(project, await analyze(options), { onProgress: (m) => io.stderr(`  ${m}\n`) });
  };
  return {
    async loadSystem(root, { configPath, localPacks, localCode, installedPacks }) {
      if (workbench) {
        const system = await (await workbench).system();
        if (!system) throw new CliError('the System scan failed (see the log above)');
        return system;
      }
      const key = `${root}\0${configPath ?? ''}\0${localPacks}\0${localCode}\0${installedPacks}`;
      let pending = scans.get(key);
      if (!pending) {
        scans.set(key, (pending = scan(root, configPath, { localPacks, localCode, installedPacks })));
        pending.catch(() => scans.delete(key));
      }
      return pending;
    },
    async serveWorkbench({ root, outDir, handler, configPath, localPacks, localCode, installedPacks }) {
      const uiDir = io.uiDir ?? defaultUiDir();
      if (!existsSync(path.join(uiDir, 'index.html'))) io.stderr(`note: UI not built (${uiDir}); run npm run build\n`);
      const options: ServeOptions = { root, outDir, uiDir, watch: true, live: handler, log: (line) => io.stderr(line + '\n') };
      if (localPacks !== undefined) options.localPacks = localPacks;
      if (localCode !== undefined) options.localCode = localCode;
      if (installedPacks !== undefined) options.installedPacks = installedPacks;
      if (configPath) options.configPath = configPath;
      workbench = runServe(options);
      const session = await workbench;
      return { url: session.url, close: () => session.stop() };
    },
  };
}

async function cmdLive(cmd: 'live' | 'ingest', args: string[], io: CliIO): Promise<number> {
  if (wantsHelp(args)) {
    io.stdout(LIVE_USAGE);
    return 0;
  }
  const { runIngest, runLive } = await import('./live/cli.js');
  const liveIo: LiveCliIO = { stdout: io.stdout, stderr: io.stderr, cwd: io.cwd, ...(io.signal ? { signal: io.signal } : {}) };
  return (cmd === 'live' ? runLive : runIngest)(args, liveIo, liveDeps(io));
}

// ---------------------------------------------------------------------------------------------
// check (broken links)
// ---------------------------------------------------------------------------------------------

export type CheckFormat = 'text' | 'md' | 'json';
export type FailOn = IssueSeverity | 'none';
const SEVERITIES: readonly IssueSeverity[] = ['error', 'warn', 'info'];
const SEVERITY_LEVEL: Record<IssueSeverity, number> = { error: 0, warn: 1, info: 2 };

/** True if `s` is `min` or worse (error is worst). */
export function atOrAbove(s: IssueSeverity, min: IssueSeverity): boolean {
  return (SEVERITY_LEVEL[s] ?? 3) <= SEVERITY_LEVEL[min];
}

/** The machine-readable result of `lay check` (also what --format json prints). */
export interface CheckReport {
  rootName: string;
  /** --since ref: `issues` are then the issues added relative to it. */
  since?: string;
  /** Minimum severity shown (--severity). */
  severity: IssueSeverity;
  failOn: FailOn;
  /** Every considered issue (with --since: every added issue), all severities. */
  counts: IssueCounts;
  /** With --since: issues present at the ref and gone now. */
  fixed?: number;
  /** Considered issues at/above --fail-on (shown or not); > 0 means exit code 1. */
  failing: number;
  /** A rule (or the whole rules file) could not be read, so it was not checked: exit code 1 unless failOn is 'none'. */
  rulesIncomplete?: true;
  typecheck: TypecheckInfo;
  dependenciesInstalled: boolean;
  hasRules: boolean;
  rulesErrors?: string[];
  /** Shown issues (at/above --severity), sorted by file, line, column. */
  issues: IssueView[];
}

/** Build the report from the considered issues (already views). Pure. */
export function buildCheckReport(
  considered: readonly IssueView[],
  o: {
    rootName: string;
    severity: IssueSeverity;
    failOn: FailOn;
    typecheck: TypecheckInfo;
    dependenciesInstalled: boolean;
    hasRules: boolean;
    rulesErrors?: readonly string[];
    rulesIncomplete?: boolean;
    since?: string;
    fixed?: number;
  },
): CheckReport {
  const counts: IssueCounts = { error: 0, warn: 0, info: 0 };
  let failing = 0;
  for (const i of considered) {
    if (counts[i.severity] !== undefined) counts[i.severity]++;
    if (o.failOn !== 'none' && atOrAbove(i.severity, o.failOn)) failing++;
  }
  const report: CheckReport = { rootName: o.rootName, severity: o.severity, failOn: o.failOn, counts, failing, typecheck: o.typecheck, dependenciesInstalled: o.dependenciesInstalled, hasRules: o.hasRules, issues: [] };
  if (o.since !== undefined) {
    report.since = o.since;
    report.fixed = o.fixed ?? 0;
  }
  if (o.rulesErrors?.length) report.rulesErrors = [...o.rulesErrors];
  if (o.rulesIncomplete) report.rulesIncomplete = true;
  report.issues = considered.filter((i) => atOrAbove(i.severity, o.severity)).sort(compareIssues);
  // Key order: keep `issues` last so the JSON reads summary-first.
  const { issues, ...head } = report;
  return { ...head, issues };
}

/** `file:line:col  severity  kind  message` (one line; newlines in messages are flattened). */
export function formatIssueLine(i: Issue): string {
  return `${i.file || '.'}:${i.line}:${i.col}  ${i.severity}  ${i.kind}  ${i.message.replace(/\s*\r?\n\s*/g, ' ')}`;
}

function checkSummary(r: CheckReport): string {
  const c = r.counts;
  const total = c.error + c.warn + c.info;
  const files = new Set(r.issues.map((i) => i.file)).size;
  const parts: string[] = [];
  const what = r.since !== undefined ? `${total} new since ${r.since}` : plural(total, 'issue');
  if (total === 0) parts.push(r.since !== undefined ? `no new issues since ${r.since}` : 'no issues');
  else {
    parts.push(`${what}: ${issueCountsText(c)}`);
    const hidden = total - r.issues.length;
    if (hidden > 0) parts.push(`${r.issues.length} shown in ${plural(files, 'file')} (${hidden} below --severity ${r.severity})`);
    else parts.push(`in ${plural(files, 'file')}`);
  }
  if (r.fixed !== undefined) parts.push(`${r.fixed} fixed`);
  parts.push(`typecheck ${typecheckText(r.typecheck)}`);
  if (!r.dependenciesInstalled) parts.push('dependencies not installed');
  if (r.hasRules) parts.push(`rules${r.rulesErrors?.length ? ` (${plural(r.rulesErrors.length, 'error')})` : ''}`);
  const failures = [...(r.failing > 0 ? [`${r.failing} at/above ${r.failOn}`] : []), ...(r.rulesIncomplete ? ['not every rule was checked'] : [])];
  parts.push(r.failOn === 'none' ? 'fail-on none' : failures.length ? `FAIL: ${failures.join(', ')}` : `ok: nothing at/above ${r.failOn}`);
  return parts.join(' · ');
}

/** A problem with the rules file, on one line. The text names the file itself. */
const rulesProblem = (e: string): string => e.replace(/\r?\n/g, ' ');

/** Render a check report: text (grouped by file), markdown, or JSON. */
export function formatCheck(r: CheckReport, format: CheckFormat = 'text'): string {
  if (format === 'json') return JSON.stringify(r, null, 2) + '\n';
  const groups: Array<{ file: string; issues: IssueView[] }> = [];
  for (const i of r.issues) {
    const last = groups[groups.length - 1];
    if (last && last.file === i.file) last.issues.push(i);
    else groups.push({ file: i.file, issues: [i] });
  }
  const out: string[] = [];
  if (format === 'md') {
    out.push(`# lay check: ${mdCode(r.rootName)}${r.since !== undefined ? ` (new since ${mdCode(r.since)})` : ''}`, '');
    out.push(checkSummary(r), '');
    for (const e of r.rulesErrors ?? []) out.push(`> ${rulesProblem(e)}`, '');
    for (const g of groups) {
      out.push(`## ${mdCode(g.file || '.')} (${g.issues.length})`, '');
      for (const i of g.issues) {
        out.push(`- ${mdCode(`${i.file || '.'}:${i.line}:${i.col}`)} **${i.severity}** ${i.kind}: ${i.message.replace(/\r?\n/g, ' ')}`);
        if (i.text) out.push(`  - ${mdCode(i.text)}`);
      }
      out.push('');
    }
    return out.join('\n');
  }
  for (const e of r.rulesErrors ?? []) out.push(rulesProblem(e));
  for (const g of groups) {
    if (out.length) out.push('');
    for (const i of g.issues) out.push(formatIssueLine(i));
  }
  if (out.length) out.push('');
  out.push(checkSummary(r));
  return out.join('\n') + '\n';
}

function parseSeverity(name: string, v: string | undefined, dflt: IssueSeverity): IssueSeverity {
  if (v === undefined) return dflt;
  if (!(SEVERITIES as readonly string[]).includes(v)) throw new CliError(`--${name} must be error, warn or info (got "${v}")`);
  return v as IssueSeverity;
}

function parseFormat(values: { format?: string; json?: boolean }): CheckFormat {
  const f = values.json ? 'json' : (values.format ?? 'text');
  if (f === 'text' || f === 'md' || f === 'json') return f;
  if (f === 'markdown') return 'md';
  throw new CliError(`--format must be text, md or json (got "${f}")`);
}

async function cmdCheck(args: string[], io: CliIO): Promise<number> {
  if (wantsHelp(args)) {
    io.stdout(USAGE);
    return 0;
  }
  const { values, positionals } = readArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      since: { type: 'string' },
      severity: { type: 'string' },
      format: { type: 'string', short: 'f' },
      json: { type: 'boolean' },
      'fail-on': { type: 'string' },
      typecheck: { type: 'string' },
      out: { type: 'string', short: 'o' },
      tsconfig: { type: 'string' },
      exclude: { type: 'string', multiple: true },
      config: { type: 'string' },
    },
  });
  if (positionals.length > 1) throw new CliError(`check takes at most one directory (got ${positionals.length})`);
  const severity = parseSeverity('severity', values.severity, 'info');
  const failOnRaw = values['fail-on'] ?? 'error';
  if (failOnRaw !== 'none' && !(SEVERITIES as readonly string[]).includes(failOnRaw)) throw new CliError(`--fail-on must be error, warn, info or none (got "${failOnRaw}")`);
  const failOn = failOnRaw as FailOn;
  const format = parseFormat(values);
  const typecheck = parseTypecheck(values.typecheck);
  const root = resolveRoot(io, positionals[0]);
  const outDir = resolveOut(io, root, values.out);
  const progress = (m: string): void => io.stderr(`  ${m}\n`);
  const project = openProject(io, root, values.config, values.exclude);
  const opts: AnalyzeOptionsV2 = { root, onProgress: progress, ...project.analyzeScope };
  const tsconfig = resolveTsconfig(io, values.tsconfig);
  if (tsconfig) opts.tsconfig = tsconfig;
  if (typecheck) opts.typecheck = typecheck;

  let base: Model | undefined;
  if (values.since !== undefined) {
    // The git ref goes first: a mistyped ref fails fast, before a full scan.
    io.stderr(`analyzing git ref ${values.since}\n`);
    const { analyzeGitRef } = await import('./diff/index.js');
    const gitOpts: GitAnalyzeOptions = { onProgress: progress, ...project.analyzeScope };
    if (opts.tsconfig) gitOpts.tsconfig = opts.tsconfig;
    if (typecheck) gitOpts.typecheck = typecheck;
    base = await analyzeGitRef(root, values.since, gitOpts);
  }
  const { analyze } = await loadAnalyzer();
  io.stderr(`analyzing ${root}\n`);
  const head = await analyze(opts);
  await prepareOutDir(outDir);
  const saved = await saveScan(outDir, head, scanScopeOf(project.analyzeScope, opts.tsconfig));
  io.stderr(`saved ${saved.replace(/\\/g, '/')}\n`);
  const rules = await loadRules(root);
  const ix = new ModelIndex(head, { rules });

  let considered: IssueView[];
  let fixed: number | undefined;
  if (base) {
    const { diffIssues } = await import('./diff/index.js');
    // Both sides use the working tree's rules: a newly added rule does not make old violations "new".
    const d = diffIssues(base, head, { rules, headIndex: ix });
    considered = d.added;
    fixed = d.removed.length;
  } else considered = ix.allIssues().map((i) => issueView(ix, i));

  const reportOpts: Parameters<typeof buildCheckReport>[1] = {
    rootName: head.rootName,
    severity,
    failOn,
    typecheck: typecheckInfo(head),
    dependenciesInstalled: head.dependenciesInstalled ?? true,
    hasRules: ix.hasRules,
    rulesErrors: ix.rulesErrors(),
    rulesIncomplete: rules?.incomplete === true,
  };
  if (values.since !== undefined) {
    reportOpts.since = values.since;
    reportOpts.fixed = fixed ?? 0;
  }
  const report = buildCheckReport(considered, reportOpts);
  io.stdout(formatCheck(report, format));
  return report.failOn !== 'none' && (report.failing > 0 || report.rulesIncomplete) ? 1 : 0;
}

/** `lay query broken`: --severity X = X and worse; a comma list = exactly those. */
function parseSeverityFilter(v: string | undefined): IssueSeverity[] | undefined {
  if (v === undefined) return undefined;
  const parts = v.split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) if (!(SEVERITIES as readonly string[]).includes(p)) throw new CliError(`--severity must be error, warn or info (got "${p}")`);
  if (parts.length === 1) return SEVERITIES.filter((s) => atOrAbove(s, parts[0] as IssueSeverity));
  return SEVERITIES.filter((s) => parts.includes(s));
}

function parseIssueKinds(v: string | undefined): IssueKind[] | undefined {
  if (v === undefined) return undefined;
  const parts = v.split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) if (!(ISSUE_KINDS as readonly string[]).includes(p)) throw new CliError(`unknown issue kind "${p}" (one of ${ISSUE_KINDS.join(', ')})`);
  return ISSUE_KINDS.filter((k) => parts.includes(k));
}

/** Text for `lay query broken`: summary, then one issue per line (worst first). `asked`: the severities it was asked for. */
export function formatIssues(r: IssuesResponse, offset = 0, asked: readonly IssueSeverity[] = SEVERITIES): string {
  const out: string[] = [];
  const kinds = ISSUE_KINDS.filter((k) => (r.byKind[k] ?? 0) > 0).map((k) => `${k} ${r.byKind[k]}`);
  out.push(`${plural(r.total, 'issue')} · ${SEVERITIES.filter((s) => asked.includes(s)).map((s) => `${r.counts[s]} ${s}`).join(' · ')}${kinds.length ? ` · ${kinds.join(', ')}` : ''} · typecheck ${typecheckText(r.typecheck)}${r.dependenciesInstalled ? '' : ' · dependencies not installed'}`);
  for (const e of r.rulesErrors ?? []) out.push(rulesProblem(e));
  for (const i of r.issues) out.push(formatIssueLine(i));
  const rest = r.total - offset - r.issues.length;
  if (rest > 0) out.push(`... ${rest} more (--offset ${offset + r.issues.length})`);
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------
// diff
// ---------------------------------------------------------------------------------------------

export type DiffFormat = 'text' | 'md' | 'json';

function diffStatsLine(d: ModelDiff): string {
  const s = d.stats;
  return `entities +${s.entitiesAdded} -${s.entitiesRemoved} ~${s.entitiesChanged} · relations +${s.relationsAdded} -${s.relationsRemoved} · ${plural(s.filesTouched, 'file')} touched`;
}

interface EntityChangeRow {
  mark: '+' | '-' | '~';
  entity: EntitySummary;
  fields?: string[];
  before?: string;
  after?: string;
}

function groupEntityChanges(d: ModelDiff): Array<{ group: string; rows: EntityChangeRow[] }> {
  const rows: EntityChangeRow[] = [
    ...d.entities.added.map((entity): EntityChangeRow => ({ mark: '+', entity })),
    ...d.entities.removed.map((entity): EntityChangeRow => ({ mark: '-', entity })),
    ...d.entities.changed.map((c): EntityChangeRow => {
      const row: EntityChangeRow = { mark: '~', entity: c.entity, fields: c.fields };
      if (c.before !== undefined) row.before = c.before;
      if (c.after !== undefined) row.after = c.after;
      return row;
    }),
  ];
  const groups = new Map<string, EntityChangeRow[]>();
  for (const r of rows) {
    const k = r.entity.kind;
    const group = k === 'external' ? '(externals)' : k === 'project' || k === 'package' || k === 'chunk' ? '(structure)' : (r.entity.file ?? '(no file)');
    let list = groups.get(group);
    if (!list) groups.set(group, (list = []));
    list.push(r);
  }
  const markRank = { '-': 0, '+': 1, '~': 2 } as const;
  return [...groups.keys()].sort(compareStrings).map((group) => ({
    group,
    rows: groups
      .get(group)!
      .sort(
        (a, b) =>
          (a.entity.kind === 'file' ? 0 : 1) - (b.entity.kind === 'file' ? 0 : 1) ||
          (a.entity.line ?? 0) - (b.entity.line ?? 0) ||
          markRank[a.mark] - markRank[b.mark] ||
          compareStrings(a.entity.id, b.entity.id),
      ),
  }));
}

function mdCode(s: string): string {
  const t = s.replace(/\r?\n/g, ' ');
  if (!t.includes('`')) return '`' + t + '`';
  return '`` ' + t + ' ``';
}

function mdCell(s: string): string {
  return s.replace(/\|/g, '\\|');
}

/** Render a ModelDiff as dense text, markdown, or JSON. */
export function formatDiff(d: ModelDiff, format: DiffFormat = 'text'): string {
  if (format === 'json') return JSON.stringify(d, null, 2) + '\n';
  const baseLabel = d.base.source ?? 'base';
  const headLabel = d.head.source ?? 'head';
  const groups = groupEntityChanges(d);
  const relChanges = [
    ...d.relations.added.map((r) => ({ mark: '+' as const, r })),
    ...d.relations.removed.map((r) => ({ mark: '-' as const, r })),
  ].sort((a, b) => RELATION_KINDS.indexOf(a.r.kind) - RELATION_KINDS.indexOf(b.r.kind) || compareStrings(a.r.relationId, b.r.relationId) || (a.mark === '-' ? -1 : 1));
  const MAX_EV = 3;
  const out: string[] = [];
  // Worst first, as diffModels orders them.
  const added = d.issues?.added ?? [];
  const removed = d.issues?.removed ?? [];
  const hasIssues = added.length > 0 || removed.length > 0;

  if (format === 'md') {
    const s = d.stats;
    out.push(`# lay diff: ${mdCode(baseLabel)} → ${mdCode(headLabel)}`, '');
    out.push(`base ${d.base.generatedAt} · head ${d.head.generatedAt}`, '');
    out.push('| | added | removed | changed |', '|---|---:|---:|---:|');
    out.push(`| entities | ${s.entitiesAdded} | ${s.entitiesRemoved} | ${s.entitiesChanged} |`);
    out.push(`| relations | ${s.relationsAdded} | ${s.relationsRemoved} | |`);
    out.push(`| issues | ${s.issuesAdded ?? added.length} | ${s.issuesRemoved ?? removed.length} | |`, '');
    out.push(`Files touched: ${s.filesTouched}`, '');
    const mdIssues = (title: string, list: IssueView[]): void => {
      if (!list.length) return;
      out.push(`## ${title} (${list.length})`, '');
      for (const i of list) out.push(`- ${mdCode(`${i.file || '.'}:${i.line}:${i.col}`)} **${i.severity}** ${i.kind}: ${i.message.replace(/\r?\n/g, ' ')}`);
      out.push('');
    };
    mdIssues('Newly broken', added);
    mdIssues('Fixed', removed);
    if (d.structureEdges.length) {
      out.push(`## Structure edges (${d.structureEdges.length})`, '', '| from | to | before | after | delta |', '|---|---|---:|---:|---:|');
      for (const e of d.structureEdges) {
        const delta = e.after - e.before;
        out.push(`| ${mdCell(mdCode(labelOf(e.from)))} | ${mdCell(mdCode(labelOf(e.to)))} | ${e.before} | ${e.after} | ${delta > 0 ? '+' : ''}${delta} |`);
      }
      out.push('');
    }
    if (groups.length) {
      out.push(`## Entities (${s.entitiesAdded + s.entitiesRemoved + s.entitiesChanged})`, '');
      const word = { '+': 'added', '-': 'removed', '~': 'changed' } as const;
      for (const g of groups) {
        out.push(`### ${mdCode(g.group)}`, '');
        for (const r of g.rows) {
          const line = r.entity.line !== undefined ? ` (line ${r.entity.line})` : '';
          const fields = r.fields ? ` — ${r.fields.join(', ')}` : '';
          out.push(`- **${word[r.mark]}** ${r.entity.kind} ${mdCode(labelOf(r.entity))}${line}${fields}`);
          if (r.before !== undefined) out.push(`  - before: ${mdCode(r.before)}`);
          if (r.after !== undefined) out.push(`  - after: ${mdCode(r.after)}`);
        }
        out.push('');
      }
    }
    if (relChanges.length) {
      out.push(`## Relations (+${s.relationsAdded} −${s.relationsRemoved})`, '');
      for (const { mark, r } of relChanges) {
        out.push(`- ${mark === '+' ? '**added**' : '**removed**'} ${r.kind} ${mdCode(labelOf(r.from))} → ${mdCode(labelOf(r.to))}`);
        for (const ev of r.evidence.slice(0, MAX_EV)) out.push(`  - ${mdCode(`${ev.file}:${ev.line}`)} ${mdCode(ev.text)}`);
        if (r.evidence.length > MAX_EV) out.push(`  - … ${r.evidence.length - MAX_EV} more sites`);
      }
      out.push('');
    }
    if (!groups.length && !relChanges.length && !d.structureEdges.length && !hasIssues) out.push('No changes.', '');
    return out.join('\n');
  }

  // text
  out.push(`diff ${baseLabel} -> ${headLabel}`);
  out.push(`  base ${d.base.generatedAt} · head ${d.head.generatedAt}`);
  out.push(diffStatsLine(d));
  out.push(`issues +${d.stats.issuesAdded ?? added.length} -${d.stats.issuesRemoved ?? removed.length}`);
  if (added.length) {
    out.push('', `newly broken (${added.length})`);
    for (const i of added) out.push(`  ${formatIssueLine(i)}`);
  }
  if (removed.length) {
    out.push('', `fixed (${removed.length})`);
    for (const i of removed) out.push(`  ${formatIssueLine(i)}`);
  }
  if (d.structureEdges.length) {
    out.push('', `structure edges (${d.structureEdges.length})`);
    out.push(
      ...alignRows(
        d.structureEdges.map((e) => {
          const delta = e.after - e.before;
          return [labelOf(e.from), '->', labelOf(e.to), String(e.before), '->', String(e.after), `${delta > 0 ? '+' : ''}${delta}`];
        }),
        { indent: '  ', right: [3, 5, 6] },
      ),
    );
  }
  if (groups.length) {
    out.push('', 'entities');
    for (const g of groups) {
      out.push(`  ${g.group}`);
      const rows = g.rows.map((r) => [r.mark, r.entity.kind, labelOf(r.entity), r.entity.line !== undefined ? `:${r.entity.line}` : '', r.fields ? r.fields.join(',') : '']);
      const aligned = alignRows(rows, { indent: '    ' });
      g.rows.forEach((r, i) => {
        out.push(aligned[i]);
        if (r.before !== undefined) out.push(`        - ${r.before}`);
        if (r.after !== undefined) out.push(`        + ${r.after}`);
      });
    }
  }
  if (relChanges.length) {
    out.push('', 'relations');
    const aligned = alignRows(relChanges.map(({ mark, r }) => [mark, r.kind, labelOf(r.from), '->', labelOf(r.to)]), { indent: '  ' });
    relChanges.forEach(({ r }, i) => {
      out.push(aligned[i]);
      for (const ev of r.evidence.slice(0, MAX_EV)) out.push(`      ${evidenceText(ev)}`);
      if (r.evidence.length > MAX_EV) out.push(`      ... ${r.evidence.length - MAX_EV} more sites`);
    });
  }
  if (!groups.length && !relChanges.length && !d.structureEdges.length && !hasIssues) out.push('', 'no changes');
  return out.join('\n') + '\n';
}

async function cmdDiff(args: string[], io: CliIO): Promise<number> {
  if (wantsHelp(args)) {
    io.stdout(USAGE);
    return 0;
  }
  const { values, positionals } = readArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      format: { type: 'string', short: 'f' },
      json: { type: 'boolean' },
      out: { type: 'string', short: 'o' },
      tsconfig: { type: 'string' },
      exclude: { type: 'string', multiple: true },
      typecheck: { type: 'string' },
      config: { type: 'string' },
    },
  });
  const ref = positionals[0];
  if (!ref) throw new CliError('usage: lay diff <git-ref> [dir] [--format text|md|json]');
  if (positionals.length > 2) throw new CliError(`diff takes a git ref and at most one directory (got ${positionals.length} arguments)`);
  let format: DiffFormat;
  const f = values.json ? 'json' : (values.format ?? 'text');
  if (f === 'text' || f === 'md' || f === 'json') format = f;
  else if (f === 'markdown') format = 'md';
  else throw new CliError(`--format must be text, md or json (got "${f}")`);
  const typecheck = parseTypecheck(values.typecheck);
  const root = resolveRoot(io, positionals[1]);
  const outDir = resolveOut(io, root, values.out);
  const progress = (m: string): void => io.stderr(`  ${m}\n`);
  const project = openProject(io, root, values.config, values.exclude);
  const opts: AnalyzeOptionsV2 = { root, onProgress: progress, ...project.analyzeScope };
  const tsconfig = resolveTsconfig(io, values.tsconfig);
  if (tsconfig) opts.tsconfig = tsconfig;
  if (typecheck) opts.typecheck = typecheck;

  // The git ref goes first: a mistyped ref fails fast, before a full scan rewrites the saved model.
  io.stderr(`analyzing git ref ${ref}\n`);
  const { analyzeGitRef } = await import('./diff/index.js');
  const gitOpts: GitAnalyzeOptions = { onProgress: progress, ...project.analyzeScope };
  if (opts.tsconfig) gitOpts.tsconfig = opts.tsconfig;
  if (typecheck) gitOpts.typecheck = typecheck;
  const base = await analyzeGitRef(root, ref, gitOpts);
  const { analyze } = await loadAnalyzer();
  io.stderr(`analyzing working tree ${root}\n`);
  const head = await analyze(opts);
  await prepareOutDir(outDir);
  const saved = await saveScan(outDir, head, scanScopeOf(project.analyzeScope, opts.tsconfig));
  io.stderr(`saved ${saved.replace(/\\/g, '/')}\n`);
  const rules = await loadRules(root);
  io.stdout(formatDiff(diffModels(base, head, { rules }), format));
  return 0;
}

// ---------------------------------------------------------------------------------------------
// query
// ---------------------------------------------------------------------------------------------

const QUERY_ARITY: Record<string, number> = { search: 1, show: 1, deps: 1, callers: 1, flow: 1, path: 2, summary: 1, cycles: 0, table: 0, broken: 0 };
const QUERY_USAGE: Record<string, string> = {
  search: 'search <q> [dir]',
  show: 'show <id-or-name> [dir]',
  deps: 'deps <id-or-name> [dir]',
  callers: 'callers <id-or-name> [dir]',
  flow: 'flow <id-or-name> [dir] [--in] [--depth N]',
  path: 'path <a> <b> [dir]',
  summary: 'summary <id-or-name> [dir]',
  cycles: 'cycles [dir]',
  table: 'table [dir] [--kind K] [--sort S]',
  broken: 'broken [dir] [--severity S] [--kind k,..] [--scope <x>] [--filter text] [--limit N] [--offset N]',
};
/** What each query takes besides --json and --out. */
const QUERY_TAKES: Record<string, readonly string[]> = {
  search: ['kinds', 'limit'],
  show: ['limit'],
  deps: ['kinds', 'limit'],
  callers: ['kinds', 'limit'],
  flow: ['in', 'depth', 'kinds'],
  path: ['kinds', 'max'],
  summary: [],
  cycles: [],
  table: ['kind', 'sort', 'dir', 'limit', 'offset', 'parent', 'filter'],
  broken: ['severity', 'kind', 'scope', 'filter', 'limit', 'offset'],
};

/** Exact id, else the best search hit (the choice is reported through `note`). */
export function resolveEntity(ix: ModelIndex, q: string, note: (line: string) => void): Entity {
  const exact = ix.get(q);
  if (exact) return exact;
  const hits = search(ix, q, { limit: 10 });
  if (hits.length === 0) throw new CliError(`no entity matches "${q}"`);
  const best = hits[0];
  const ties = hits.filter((h) => h.score === best.score).length;
  note(`# "${q}" -> ${best.entity.id}${ties > 1 ? ` (best of ${ties} equally good matches; pass an exact id to choose)` : ''}`);
  return ix.get(best.entity.id)!;
}

function entityHeader(s: EntitySummary): string {
  return `${s.kind} ${labelOf(s)}`;
}

function relationGroupLines(groups: RelationGroup[], maxItems: number, maxEvidence: number): string[] {
  const out: string[] = [];
  for (const g of groups) {
    const head = g.direction === 'out' ? `${g.kind} ->` : `<- ${g.kind}`;
    out.push('', `${head} (${g.total})`);
    const items = g.items.slice(0, maxItems);
    const rows = items.map((it) => [it.other.kind, labelOf(it.other), whereOf(it.other), plural(it.evidenceCount, 'site'), attrsText(it.attrs)]);
    const aligned = alignRows(rows, { indent: '  ' });
    items.forEach((it, i) => {
      out.push(aligned[i]);
      for (const ev of it.evidence.slice(0, maxEvidence)) out.push(`      ${evidenceText(ev)}`);
      if (it.evidenceCount > Math.min(maxEvidence, it.evidence.length)) out.push(`      ... ${it.evidenceCount - Math.min(maxEvidence, it.evidence.length)} more sites`);
    });
    if (g.total > items.length) out.push(`  ... ${g.total - items.length} more`);
  }
  return out;
}

function attrsText(a: RelationGroup['items'][number]['attrs']): string {
  if (!a) return '';
  const parts: string[] = [];
  if (a.typeOnly) parts.push('type-only');
  if (a.dynamic) parts.push('dynamic');
  if (a.reexport) parts.push('re-export');
  return parts.join(',');
}

export function formatEntityDetail(d: EntityDetail, opts: { maxItems?: number; maxEvidence?: number } = {}): string {
  const e = d.entity;
  const out: string[] = [];
  const flags: string[] = [];
  if (e.exported) flags.push('exported');
  out.push(`${e.kind} ${labelOf({ id: e.id, kind: e.kind, name: e.name, file: e.file })}${flags.length ? '  ' + flags.join(' ') : ''}`);
  const rows: string[][] = [['id', e.id]];
  if (e.file !== undefined && !(isStructureKind(e.kind) && e.kind !== 'file')) {
    const range = e.range ? `:${e.range.start.line}${e.range.end.line !== e.range.start.line ? `-${e.range.end.line}` : ''}` : '';
    rows.push(['at', `${e.file}${range}`]);
  } else if (e.file) rows.push(['dir', e.file]);
  if (e.signature) rows.push(['signature', e.signature]);
  if (e.doc) rows.push(['doc', e.doc]);
  if (e.route) rows.push(['route', e.route]);
  if (e.tags?.length) rows.push(['tags', e.tags.join(', ')]);
  if (e.loc !== undefined) rows.push(['loc', String(e.loc)]);
  if (d.ancestors.length) rows.push(['in', d.ancestors.map(labelOf).join(' < ')]);
  rows.push(['fan', `in ${d.fanIn} · out ${d.fanOut}`]);
  if (e.hash) rows.push(['hash', e.hash]);
  out.push(...alignRows(rows, { indent: '  ' }));
  if (d.children.length) {
    out.push('', `children (${d.children.length})`);
    const max = opts.maxItems ?? 50;
    out.push(...alignRows(d.children.slice(0, max).map((c) => [c.kind, labelOf(c), c.line !== undefined ? `:${c.line}` : '']), { indent: '  ' }));
    if (d.children.length > max) out.push(`  ... ${d.children.length - max} more`);
  }
  out.push(...relationGroupLines(d.relations, opts.maxItems ?? 50, opts.maxEvidence ?? 3));
  return out.join('\n') + '\n';
}

export function formatSearch(hits: SearchHit[]): string {
  if (!hits.length) return 'no matches\n';
  return alignRows(
    hits.map((h) => [String(h.score), h.entity.kind, labelOf(h.entity), whereOrContext(h.entity, h.context)]),
    { right: [0] },
  ).join('\n') + '\n';
}

export function formatFlow(root: FlowNode, direction: 'out' | 'in'): string {
  const arrow = direction === 'out' ? '->' : '<-';
  const out: string[] = [];
  const head = whereOf(root.entity);
  out.push(`${entityHeader(root.entity)}${head ? '  ' + head : ''}`);
  const walk = (n: FlowNode, depth: number): void => {
    for (const c of n.children) {
      const ev = c.via?.evidence[0];
      const where = whereOf(c.entity);
      const flags = [c.cycle ? '(cycle)' : '', c.truncated ? '(more: depth limit)' : ''].filter(Boolean).join(' ');
      const parts = [`${'  '.repeat(depth)}${arrow} ${c.via?.kind ?? ''}`, entityHeader(c.entity)];
      if (where) parts.push(where);
      if (ev) parts.push(`@ ${ev.file}:${ev.line}`);
      if (flags) parts.push(flags);
      out.push(parts.join('  '));
      walk(c, depth + 1);
    }
  };
  walk(root, 1);
  if (root.truncated) out.push('  (more: depth limit)');
  if (root.children.length === 0 && !root.truncated) out.push(`  (no ${direction === 'out' ? 'outgoing' : 'incoming'} relations of these kinds)`);
  return out.join('\n') + '\n';
}

export function formatPaths(p: PathResult): string {
  if (!p.paths.length) return `no path from ${labelOf(p.from)} to ${labelOf(p.to)}\n`;
  const out: string[] = [];
  p.paths.forEach((steps, i) => {
    out.push(`path ${i + 1}/${p.paths.length} (${plural(steps.length - 1, 'step')})`);
    const rows = steps.map((s) => {
      const ev = s.via?.evidence[0];
      return [s.via ? `-${s.via.kind}->` : '', s.entity.kind, labelOf(s.entity), whereOf(s.entity), ev ? `@ ${evidenceText(ev)}` : ''];
    });
    out.push(...alignRows(rows, { indent: '  ' }));
  });
  return out.join('\n') + '\n';
}

export function formatSummary(s: Summary): string {
  const out: string[] = [];
  out.push(`${entityHeader(s.entity)}  (${plural(s.files, 'file')}, ${s.loc} loc)`);
  const contents = countsLine(s.contents, SYMBOL_KINDS);
  if (contents) out.push(`  contents  ${contents}`);
  const section = (title: string, rows: string[][], right: number[] = []): void => {
    if (!rows.length) return;
    out.push('', `${title} (${rows.length})`);
    out.push(...alignRows(rows, { indent: '  ', right }));
  };
  const kindsText = (k: Partial<Record<RelationKind, number>>): string => countsLine(k, RELATION_KINDS);
  section('entry points', s.entryPoints.map((e) => [e.kind, labelOf(e)]));
  section('public surface', s.publicSurface.map((p) => [p.entity.kind, labelOf(p.entity), whereOf(p.entity), `${plural(p.outsideUsers, 'outside user')}`]));
  section('depends on', s.dependsOn.map((d) => [d.entity.kind, labelOf(d.entity), String(d.weight), kindsText(d.kinds)]), [2]);
  section('depended on by', s.dependedOnBy.map((d) => [d.entity.kind, labelOf(d.entity), String(d.weight), kindsText(d.kinds)]), [2]);
  section('hotspots', s.hotspots.map((h) => [h.entity.kind, labelOf(h.entity), whereOf(h.entity), `fan-in ${h.fanIn}`]));
  section('unused exports', s.unusedExports.map((u) => [u.kind, labelOf(u), whereOf(u)]));
  section('externals', s.externals.map((x) => [labelOf(x.entity), String(x.weight)]), [1]);
  if (s.cycles.length) {
    out.push('', `import cycles (${s.cycles.length})`);
    for (const c of s.cycles) out.push(`  ${c.files.map(labelOf).join(' <-> ')}`);
  }
  return out.join('\n') + '\n';
}

export function formatCycles(list: Cycle[], ix: ModelIndex): string {
  if (!list.length) return 'no import cycles\n';
  const out: string[] = [];
  list.forEach((c, i) => {
    out.push(`cycle ${i + 1}/${list.length} (${plural(c.files.length, 'file')}): ${c.files.map(labelOf).join(', ')}`);
    const rows: string[][] = [];
    for (const id of c.loop) {
      const r = ix.relation(id);
      if (!r) continue;
      const ev = r.evidence[0];
      const from = ix.get(r.from);
      const to = ix.get(r.to);
      rows.push([from?.file ?? r.from, '->', to?.file ?? r.to, ev ? `@ ${evidenceText(ev)}` : '']);
    }
    out.push(...alignRows(rows, { indent: '  ' }));
  });
  return out.join('\n') + '\n';
}

export function formatTable(t: TableResult, info: { offset: number; sort: string; dir: string }): string {
  if (!t.rows.length) return `no rows (total ${t.total})\n`;
  const rows = [['kind', 'name', 'loc', 'fanIn', 'fanOut', 'where'], ...t.rows.map((r) => [r.entity.kind, labelOf(r.entity), String(r.loc), String(r.fanIn), String(r.fanOut), whereOrContext(r.entity, r.context)])];
  const out = alignRows(rows, { right: [2, 3, 4] });
  out.push(`rows ${info.offset + 1}-${info.offset + t.rows.length} of ${t.total} (sort ${info.sort} ${info.dir})`);
  return out.join('\n') + '\n';
}

/** A word for the command line, in quotes when it has a space. */
const inQuotes = (word: string): string => (/\s/.test(word) ? `'${word}'` : word);

async function cmdProjects(args: string[], io: CliIO): Promise<number> {
  if (wantsHelp(args)) {
    io.stdout(USAGE);
    return 0;
  }
  const { values, positionals } = readArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  if (!positionals.length) throw new CliError('usage: lay projects <dir>... [--json]');
  const { summarizeProject } = await import('./projects.js');
  const list = await Promise.all(positionals.map((folder) => summarizeProject(path.resolve(io.cwd, folder))));
  const projects = list.map((p, i) => ({ ...p, folder: positionals[i]! }));
  if (values.json) {
    io.stdout(JSON.stringify({ projects }) + '\n');
    return 0;
  }
  const rows = projects.map((p): string[] => {
    if (p.missing) return [p.folder, 'there is no such folder'];
    if (!p.counts || p.scannedAt === undefined) return [p.folder, `no saved scan (lay scan ${inQuotes(p.folder)})`];
    const { nodes, links, errors, warnings } = p.counts;
    return [p.folder, `scanned ${p.scannedAt.slice(0, 16).replace('T', ' ')} UTC`, `${plural(nodes, 'part')} · ${plural(links, 'connection')} · ${plural(errors, 'error')} · ${plural(warnings, 'warning')}`];
  });
  io.stdout(alignRows(rows).join('\n') + '\n');
  return 0;
}

async function cmdQuery(args: string[], io: CliIO): Promise<number> {
  const sub = args[0];
  if (sub === undefined || sub === '--help' || sub === '-h' || sub === 'help') {
    io.stdout(USAGE);
    return 0;
  }
  if (!Object.prototype.hasOwnProperty.call(QUERY_ARITY, sub)) {
    throw new CliError(`unknown query command: ${sub} (one of ${Object.keys(QUERY_ARITY).join(', ')})`);
  }
  if (wantsHelp(args.slice(1))) {
    io.stdout(USAGE);
    return 0;
  }
  const { values, positionals } = readArgs({
    args: args.slice(1),
    allowPositionals: true,
    strict: true,
    options: {
      json: { type: 'boolean' },
      out: { type: 'string', short: 'o' },
      in: { type: 'boolean' },
      depth: { type: 'string' },
      kinds: { type: 'string' },
      kind: { type: 'string' },
      sort: { type: 'string' },
      dir: { type: 'string' },
      limit: { type: 'string' },
      offset: { type: 'string' },
      parent: { type: 'string' },
      filter: { type: 'string' },
      max: { type: 'string' },
      severity: { type: 'string' },
      scope: { type: 'string' },
    },
  });
  const other = Object.keys(values).find((name) => name !== 'json' && name !== 'out' && !QUERY_TAKES[sub].includes(name));
  if (other !== undefined) throw new CliError(`lay query ${sub} does not take --${other} (usage: lay query ${QUERY_USAGE[sub]})`);
  const arity = QUERY_ARITY[sub];
  if (positionals.length < arity) throw new CliError(`usage: lay query ${QUERY_USAGE[sub]}`);
  if (positionals.length > arity + 1) throw new CliError(`too many arguments for "query ${sub}" (usage: lay query ${QUERY_USAGE[sub]})`);
  const root = resolveRoot(io, positionals[arity]);
  // query only reads, so any folder with a saved model will do
  const outDir = values.out ? path.resolve(io.cwd, values.out) : defaultOutDir(root);
  const model = await loadModel(outDir);
  // the command that makes this very scan: with the folder and the --out that were asked for
  const again = ['lay scan', ...(positionals[arity] ? [inQuotes(positionals[arity])] : []), ...(values.out ? ['--out', inQuotes(values.out)] : [])].join(' ');
  if (!model) throw new CliError(`no model at ${modelPath(outDir)}: run "${again}" first`);
  // query never scans: say which scan the answer comes from (stderr, so --json stays clean)
  const limits = scanLimits(model);
  if (limits !== undefined) io.stderr(`lay: from the scan saved ${scanAge(model)}${limits && ` (${limits})`}; "${again}" refreshes it\n`);
  const ix = new ModelIndex(model, sub === 'broken' ? { rules: await loadRules(root) } : {});
  const json = !!values.json;
  const note = (line: string): void => (json ? io.stderr(line + '\n') : io.stdout(line + '\n'));
  const emit = (value: unknown, text: () => string): void => io.stdout(json ? JSON.stringify(value, null, 2) + '\n' : text());
  // `search --kinds` takes entity kinds; every other subcommand takes relation kinds.
  const kinds = sub === 'search' ? undefined : parseRelationKinds(values.kinds);
  const limit = parseIntOption('limit', values.limit, 1, 100000);

  switch (sub) {
    case 'search': {
      const opts: { kinds?: EntityKind[]; limit?: number } = { limit: limit ?? 20 };
      const ek = parseEntityKinds(values.kinds);
      if (ek) opts.kinds = ek;
      const hits = search(ix, positionals[0], opts);
      emit(hits, () => formatSearch(hits));
      return 0;
    }
    case 'show': {
      const e = resolveEntity(ix, positionals[0], note);
      const d = entityDetail(ix, e.id);
      emit(d, () => formatEntityDetail(d, { maxItems: limit ?? 50 }));
      return 0;
    }
    case 'deps':
    case 'callers': {
      const e = resolveEntity(ix, positionals[0], note);
      const direction = sub === 'deps' ? 'out' : 'in';
      if (isStructureKind(e.kind) && e.kind !== 'file') {
        // Chunks/packages/project carry no relations themselves: lift their contents' relations.
        const s = summarize(ix, e.id);
        const list = (direction === 'out' ? s.dependsOn : s.dependedOnBy).filter((x) => !kinds || kinds.some((k) => (x.kinds[k] ?? 0) > 0));
        emit(list, () => {
          const head = `${entityHeader(toEntitySummary(e))}  ${direction === 'out' ? 'depends on' : 'is depended on by'} (${list.length}, lifted to sibling level)`;
          const rows = list.map((x) => [x.entity.kind, labelOf(x.entity), String(x.weight), countsLine(x.kinds, RELATION_KINDS)]);
          return [head, ...alignRows(rows, { indent: '  ', right: [2] })].join('\n') + '\n';
        });
        return 0;
      }
      const d = entityDetail(ix, e.id);
      const groups = d.relations.filter((g) => g.direction === direction && g.kind !== 'exports' && (!kinds || kinds.includes(g.kind)));
      emit(groups, () => {
        const head = `${entityHeader(toEntitySummary(e))}${whereOf(toEntitySummary(e)) ? '  ' + whereOf(toEntitySummary(e)) : ''}`;
        const lines = relationGroupLines(groups, limit ?? 50, 3);
        return [head, ...(lines.length ? lines : [`  (no ${direction === 'out' ? 'dependencies' : 'dependents'})`])].join('\n') + '\n';
      });
      return 0;
    }
    case 'flow': {
      const e = resolveEntity(ix, positionals[0], note);
      const direction = values.in ? 'in' : 'out';
      const opts: { id: string; direction: 'out' | 'in'; kinds?: RelationKind[]; depth?: number } = { id: e.id, direction };
      if (kinds) opts.kinds = kinds;
      const depth = parseIntOption('depth', values.depth, 0, 25);
      if (depth !== undefined) opts.depth = depth;
      const f = flow(ix, opts);
      emit(f, () => formatFlow(f, direction));
      return 0;
    }
    case 'path': {
      const a = resolveEntity(ix, positionals[0], note);
      const b = resolveEntity(ix, positionals[1], note);
      const opts: { kinds?: RelationKind[]; max?: number } = {};
      if (kinds) opts.kinds = kinds;
      const max = parseIntOption('max', values.max, 1, 100);
      if (max !== undefined) opts.max = max;
      const p = findPaths(ix, a.id, b.id, opts);
      emit(p, () => formatPaths(p));
      return 0;
    }
    case 'summary': {
      const e = resolveEntity(ix, positionals[0], note);
      const s = summarize(ix, e.id);
      emit(s, () => formatSummary(s));
      return 0;
    }
    case 'cycles': {
      const c = cycles(ix);
      emit(c, () => formatCycles(c, ix));
      return 0;
    }
    case 'table': {
      const opts: Parameters<typeof table>[1] = {};
      if (values.kind !== undefined) {
        const allowed = [...ENTITY_KINDS, 'symbol', 'structure'];
        if (!allowed.includes(values.kind)) throw new CliError(`--kind must be one of ${allowed.join(', ')}`);
        opts.kind = values.kind as EntityKind | 'symbol' | 'structure';
      }
      const sorts: TableSortKey[] = ['name', 'kind', 'file', 'loc', 'fanIn', 'fanOut', 'exported'];
      if (values.sort !== undefined) {
        if (!(sorts as string[]).includes(values.sort)) throw new CliError(`--sort must be one of ${sorts.join(', ')}`);
        opts.sort = values.sort as TableSortKey;
      }
      if (values.dir !== undefined) {
        if (values.dir !== 'asc' && values.dir !== 'desc') throw new CliError('--dir must be asc or desc');
        opts.dir = values.dir;
      }
      if (values.parent !== undefined) opts.parent = resolveEntity(ix, values.parent, note).id;
      if (values.filter !== undefined) opts.q = values.filter;
      opts.limit = limit ?? 50;
      const offset = parseIntOption('offset', values.offset, 0, Number.MAX_SAFE_INTEGER) ?? 0;
      opts.offset = offset;
      const t = table(ix, opts);
      const sort = opts.sort ?? 'name';
      const numeric = sort === 'loc' || sort === 'fanIn' || sort === 'fanOut' || sort === 'exported';
      emit(t, () => formatTable(t, { offset, sort, dir: opts.dir ?? (numeric ? 'desc' : 'asc') }));
      return 0;
    }
    case 'broken': {
      const opts: IssuesQueryOptions = { limit: limit ?? 200 };
      const sev = parseSeverityFilter(values.severity);
      if (sev) opts.severity = sev;
      const issueKinds = parseIssueKinds(values.kind);
      if (issueKinds) opts.kind = issueKinds;
      if (values.scope !== undefined) opts.scope = resolveEntity(ix, values.scope, note).id;
      if (values.filter !== undefined) opts.q = values.filter;
      const offset = parseIntOption('offset', values.offset, 0, Number.MAX_SAFE_INTEGER) ?? 0;
      opts.offset = offset;
      const r = issuesProjection(ix, opts);
      emit(r, () => formatIssues(r, offset, sev));
      return 0;
    }
  }
  return 0;
}

function toEntitySummary(e: Entity): EntitySummary {
  const s: EntitySummary = { id: e.id, kind: e.kind, name: e.name };
  if (e.file !== undefined) s.file = e.file;
  if (e.range) s.line = e.range.start.line;
  if (e.exported !== undefined) s.exported = e.exported;
  return s;
}

// ---------------------------------------------------------------------------------------------
// heap respawn
// ---------------------------------------------------------------------------------------------

const MB = 1024 * 1024;
/** Upper bound for the respawned heap (MB). */
export const MAX_HEAP_MB = 16384;

export interface HeapRespawnInput {
  env: NodeJS.ProcessEnv;
  /** v8.getHeapStatistics().heap_size_limit of this process. */
  heapLimitBytes: number;
  /** os.totalmem(). */
  totalMemBytes: number;
  /** process.constrainedMemory() (cgroup limit; 0 or absurdly large = none). */
  constrainedMemBytes?: number;
  /** process.execArgv (loader flags etc. are preserved). */
  execArgv: readonly string[];
  /** process.argv ([node, script, ...args]). */
  argv: readonly string[];
}

export interface HeapRespawnPlan {
  maxOldSpaceMB: number;
  /** Arguments for spawn(process.execPath, args). */
  args: string[];
}

/** Target heap: min(16384, 60% of RAM, or of the container limit when lower), in MB. */
export function targetHeapMB(totalMemBytes: number, constrainedMemBytes?: number): number {
  let mem = totalMemBytes;
  if (constrainedMemBytes && constrainedMemBytes > 0 && constrainedMemBytes < mem) mem = constrainedMemBytes;
  return Math.min(MAX_HEAP_MB, Math.floor((0.6 * mem) / MB));
}

/**
 * Whether (and how) the CLI should re-execute itself with a larger V8 heap. None when
 * LAY_NO_RESPAWN=1, when --max-old-space-size was set explicitly (execArgv or NODE_OPTIONS:
 * the user's choice wins), or when the current heap limit already reaches the target.
 */
export function heapRespawnPlan(i: HeapRespawnInput): HeapRespawnPlan | undefined {
  if (i.env.LAY_NO_RESPAWN === '1') return undefined;
  if (i.argv.length < 2) return undefined;
  const explicit = (s: string): boolean => /--max[-_]old[-_]space[-_]size/.test(s);
  if (i.execArgv.some(explicit) || explicit(i.env.NODE_OPTIONS ?? '')) return undefined;
  const target = targetHeapMB(i.totalMemBytes, i.constrainedMemBytes);
  if (!(target > 0) || i.heapLimitBytes / MB >= target) return undefined;
  return { maxOldSpaceMB: target, args: [...i.execArgv, `--max-old-space-size=${target}`, ...i.argv.slice(1)] };
}

/** What the second process is told. `lay live run` hands its environment on to the person's own program: not lay's wishes. */
export function respawnEnv(env: NodeJS.ProcessEnv, argv: readonly string[]): NodeJS.ProcessEnv {
  return { ...env, ...(argv[2] === 'live' && argv[3] === 'run' ? {} : manyAtOnce(env)), LAY_NO_RESPAWN: '1' };
}

/**
 * Run the plan: the child inherits stdio and gets LAY_NO_RESPAWN=1 (no second respawn); its exit
 * code (or signal) becomes ours. Resolves false if the child could not be started (run in-process).
 */
function respawnWithHeap(plan: HeapRespawnPlan): Promise<boolean> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      // an AI tool starts `mcp` in the background: no console window for it
      child = spawn(process.execPath, plan.args, { stdio: 'inherit', env: respawnEnv(process.env, process.argv), windowsHide: process.argv[2] === 'mcp' });
    } catch {
      resolve(false);
      return;
    }
    if (process.env.LAY_DEBUG) process.stderr.write(`lay: respawned with --max-old-space-size=${plan.maxOldSpaceMB}\n`);
    let started = false;
    child.once('spawn', () => {
      started = true;
      resolve(true);
    });
    // Ctrl+C reaches the whole process group: let the child decide when to exit.
    const ignore = (): void => undefined;
    const forward = (sig: NodeJS.Signals) => (): void => {
      child.kill(sig);
    };
    const onTerm = forward('SIGTERM');
    process.on('SIGINT', ignore);
    process.on('SIGTERM', onTerm);
    child.once('error', () => {
      process.off('SIGINT', ignore);
      process.off('SIGTERM', onTerm);
      if (!started) resolve(false);
    });
    child.once('exit', (code, signal) => {
      process.off('SIGINT', ignore);
      process.off('SIGTERM', onTerm);
      if (signal) {
        try {
          process.kill(process.pid, signal);
          return;
        } catch {
          /* fall through */
        }
        process.exitCode = 1;
        return;
      }
      process.exitCode = code ?? 1;
    });
  });
}

// ---------------------------------------------------------------------------------------------
// as a program
// ---------------------------------------------------------------------------------------------

function runMainProcess(): void {
  lowerPriority({ env: process.env }); // reading the code must not make the rest of the computer slow
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') process.exit(0);
  });
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`lay: ${errorMessage(err)}\n`);
      process.exitCode = 1;
    },
  );
}

/** What src/cli.ts runs when it is the program: the command line, with a larger heap where one helps. */
export function runProgram(): void {
  let plan: HeapRespawnPlan | undefined;
  try {
    const constrained = (process as { constrainedMemory?: () => number }).constrainedMemory?.();
    plan = heapRespawnPlan({
      env: process.env,
      heapLimitBytes: getHeapStatistics().heap_size_limit,
      totalMemBytes: os.totalmem(),
      constrainedMemBytes: constrained,
      execArgv: process.execArgv,
      argv: process.argv,
    });
  } catch {
    plan = undefined;
  }
  if (plan) {
    void respawnWithHeap(plan).then((ok) => {
      if (!ok) runMainProcess();
    });
  } else runMainProcess();
}
