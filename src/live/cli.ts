/** `lay live`, `lay ingest` and `lay test --live`. src/cli-main.ts dispatches here; argv excludes the command words. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, promises as fsp, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ParseArgsConfig } from 'node:util';
import { readArgs } from '../args.js';
import { prepareOutDir, resolveOutDir } from '../store/outdir.js';
import { isStoreFile } from '../system/kit/where.js';
import type { SystemModel } from '../system/types.js';
import { findProgram, isProjectProgram, namesAFolder } from '../which.js';
import { loadLiveConfigDetailed } from './config.js';
import { literalSegments } from './graph.js';
import { createLiveHandler, isLoopbackName, startLiveListener } from './http.js';
import { parseEnvelope, parseIsoTime } from './normalize.js';
import { ingestEnvelope } from './sources/ingest.js';
import { BUILTIN_SOURCES, loadSource } from './sources/index.js';
import { listensBeyondLoopback } from './sources/proxy.js';
import { openLiveStore, resolveWindow } from './store.js';
import { formatLiveTestReport, liveReportFromStore } from './test.js';
import { LIVE_USAGE } from './usage.js';
import {
  DEFAULT_LIVE_PORT,
  DEFAULT_LIVE_URL,
  LIVE_VERSION,
  type ImportLogFile,
  type LiveCliDeps,
  type LiveCliIO,
  type LiveCommand,
  type LiveConfig,
  type LiveHandlerOptions,
  type LiveListener,
  type LiveSink,
  type LiveSource,
  type LiveSourceContext,
  type LiveStore,
  type LogFormat,
  type OtlpDecoder,
  type ResolvedWindow,
  type SourceStatus,
  type WireObservation,
} from './types.js';

export { LIVE_USAGE };

const PORT_TRIES = 10;
const FOLLOW_MS = 500;
const DEFAULT_PULL_SECONDS = 60;

/** A problem with how the command was invoked or set up: exit code 2. */
class SetupError extends Error {}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

function parse(argv: string[], options: ParseArgsConfig['options']): { values: Record<string, unknown>; positionals: string[] } {
  try {
    return readArgs({ args: argv, options, allowPositionals: true, strict: true }, 'lay live --help') as { values: Record<string, unknown>; positionals: string[] };
  } catch (err) {
    throw new SetupError(message(err));
  }
}

const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

function command(run: LiveCommand): LiveCommand {
  return async (argv, io, deps) => {
    try {
      return await run(argv, io, deps);
    } catch (err) {
      // the reason alone: under the whole help it would have scrolled away
      io.stderr(`lay: ${message(err)}\n`);
      return 2;
    }
  };
}

interface Project {
  root: string;
  outDir: string;
  storeDir: string;
  config: LiveConfig;
  baseDir: string;
  configPath?: string;
  /** --no-local-packs: false. --local-packs: code from the project may run. */
  localPacks: boolean;
  localCode: boolean;
  /** --no-installed-packs: false. */
  installedPacks: boolean;
}

const PACK_FLAGS = { 'local-packs': { type: 'boolean' }, 'no-local-packs': { type: 'boolean' }, 'no-installed-packs': { type: 'boolean' } } as const;

function openProject(io: LiveCliIO, dir: string | undefined, values: Record<string, unknown>, orElse?: string): Project {
  const root = path.resolve(io.cwd, dir ?? '.');
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new SetupError(`not a directory: ${root}`);
  const configPath = text(values.config) ? path.resolve(io.cwd, text(values.config)!) : undefined;
  const loaded = loadLiveConfigDetailed(root, configPath);
  for (const warning of loaded.warnings) io.stderr(`lay: ${warning}\n`);
  const outDir = resolveOutDir({ root, out: text(values.out), cwd: io.cwd, ...(orElse ? { orElse } : {}) });
  const localPacks = values['no-local-packs'] !== true;
  return {
    root,
    outDir,
    storeDir: path.join(outDir, 'live'),
    config: loaded.config,
    baseDir: loaded.baseDir,
    ...(configPath ? { configPath } : {}),
    localPacks,
    localCode: localPacks && values['local-packs'] === true,
    installedPacks: values['no-installed-packs'] !== true,
  };
}

const openStore = (project: Project, now: () => Date): Promise<LiveStore> =>
  openLiveStore({ dir: project.storeDir, now, ...(project.config.retentionDays ? { retentionDays: project.config.retentionDays } : {}) });

/** For the commands that record traffic. */
async function openStoreToWrite(project: Project, now: () => Date): Promise<LiveStore> {
  await prepareOutDir(project.outDir);
  return openStore(project, now);
}

const packOptions = (project: Project) => ({
  localPacks: project.localPacks,
  localCode: project.localCode,
  installedPacks: project.installedPacks,
  ...(project.configPath ? { configPath: project.configPath } : {}),
});

const systemFor = (project: Project, deps: LiveCliDeps): Promise<SystemModel> =>
  deps.loadSystem(project.root, { outDir: project.outDir, ...packOptions(project) });

/** Config plus the model's literal path segments; works without a model, only less precisely. */
async function withSegments(project: Project, io: LiveCliIO, deps: LiveCliDeps): Promise<LiveConfig> {
  try {
    const literals = literalSegments(await systemFor(project, deps), project.config);
    return { ...project.config, keepSegments: [...(project.config.keepSegments ?? []), ...literals] };
  } catch (err) {
    io.stderr(`lay: no System model (${message(err)}); importing without it\n`);
    return project.config;
  }
}

const tokenFor = (flag: unknown, config: LiveConfig): string | undefined => text(flag) ?? text(process.env[config.tokenEnv ?? 'LAY_TOKEN']);

/** "host:port", "[::1]:port", "port", or an address without a port. A lone word is a slip, not the name of a computer. */
export function parseListen(value: string): { host: string; port: number } {
  if (/^\d{1,5}$/.test(value) && Number(value) <= 65535) return { host: '127.0.0.1', port: Number(value) };
  const match = /^(\[[^\]]+\]|[^:[\]]*)(?::(\d{1,5}))?$/.exec(value);
  const port = match?.[2] === undefined ? DEFAULT_LIVE_PORT : Number(match[2]);
  const lone = match?.[2] === undefined && !!match?.[1] && !/^(?:localhost|\[.+\]|.*\..*)$/i.test(match[1]);
  if (!match || lone || port > 65535) throw new SetupError(`invalid --listen "${value}" (host:port)`);
  return { host: match[1]!.replace(/^\[|\]$/g, '') || '127.0.0.1', port };
}

const urlFor = (host: string, port: number): string => `http://${host.includes(':') ? `[${host}]` : host}:${port}`;

/** SIGINT, SIGTERM or the caller's signal ends the long-running commands. */
function untilStopped(io: LiveCliIO): { signal: AbortSignal; done: Promise<void>; dispose(): void } {
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  const done = new Promise<void>((resolve) => controller.signal.addEventListener('abort', () => resolve(), { once: true }));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  io.signal?.addEventListener('abort', stop, { once: true });
  if (io.signal?.aborted) stop();
  return {
    signal: controller.signal,
    done,
    dispose() {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      io.signal?.removeEventListener('abort', stop);
    },
  };
}

// --- sources ----------------------------------------------------------------------------------

interface Running {
  status: SourceStatus;
  stop(): Promise<void>;
}

interface Session {
  project: Project;
  store: LiveStore;
  io: LiveCliIO;
  deps: LiveCliDeps;
  now: () => Date;
}

function sourceContext({ project, store, io, deps, now }: Session, name: string, options: Record<string, unknown>, signal?: AbortSignal): LiveSourceContext {
  return {
    root: project.root,
    config: project.config,
    options,
    env: (key) => process.env[key],
    log: (line) => io.stderr(`[${name}] ${line}\n`),
    now,
    claim: (claim) => store.claim(claim),
    getState: (key) => store.getState(`source:${name}:${key}`),
    setState: (key, value) => store.setState(`source:${name}:${key}`, value),
    getSystem: () => systemFor(project, deps).catch(() => undefined),
    ...(signal ? { signal } : {}),
  };
}

function sinkFor({ project, store, now }: Session, status: SourceStatus): LiveSink {
  return {
    observe(observations: WireObservation[]) {
      const at = now().toISOString();
      const result = ingestEnvelope(store, { v: LIVE_VERSION, events: observations }, { now: at, live: true, config: project.config });
      status.accepted += result.accepted;
      status.rejected += result.rejected;
      if (result.accepted) status.lastEventAt = at;
    },
    claim: (claim) => store.claim(claim),
  };
}

type SourceSpec = { name: string; options: Record<string, unknown> };

/** Configured sources plus the --source flags; `only` keeps just the flagged ones. */
function sourceSpecs(config: LiveConfig, flags: unknown, only = false): SourceSpec[] {
  const names = Array.isArray(flags) ? (flags as string[]) : [];
  const specs = new Map<string, Record<string, unknown>>();
  const optionsFor = (name: string): Record<string, unknown> => (name === 'twenty' && config.twenty ? { ...config.twenty } : {});
  for (const entry of config.sources ?? []) {
    const spec = typeof entry === 'string' ? { use: entry } : entry;
    if (!only || names.includes(spec.use)) specs.set(spec.use, { ...optionsFor(spec.use), ...spec.options });
  }
  for (const name of names) if (!specs.has(name)) specs.set(name, optionsFor(name));
  return [...specs].map(([name, options]) => ({ name, options }));
}

/**
 * A source that is a module file is code from the project: it runs only with --local-packs. And the project's
 * own lay.config.json may not open the proxy to other machines: only a file named with --config may.
 */
function runnableSources(all: SourceSpec[], flags: unknown, project: Project, io: LiveCliIO): SourceSpec[] {
  const nowhere = all.filter((s) => !BUILTIN_SOURCES.includes(s.name) && !existsSync(path.resolve(project.baseDir, s.name)));
  for (const { name } of nowhere) {
    const why = `there is no source "${name}" (${BUILTIN_SOURCES.join(', ')}, or the path of a module)`;
    if (Array.isArray(flags) && flags.includes(name)) throw new SetupError(why);
    io.stderr(`lay: not run: ${why}\n`);
  }
  const specs = all.filter((s) => !nowhere.includes(s));
  const skipped = project.localCode ? [] : specs.filter((s) => !BUILTIN_SOURCES.includes(s.name));
  if (skipped.length) io.stderr(`lay: not run, this is code from a file (--local-packs runs it): ${skipped.map((s) => s.name).join(', ')}\n`);
  const opened = project.configPath ? [] : specs.filter((s) => s.name === 'proxy' && listensBeyondLoopback(s.options.listen));
  for (const { options } of opened) {
    io.stderr(
      `lay: not run: lay.config.json asks the "proxy" source to listen on ${JSON.stringify(options.listen)}, which other machines can reach; name the file with --config to allow that\n`,
    );
  }
  return specs.filter((s) => !skipped.includes(s) && !opened.includes(s));
}

/** One pull; large results are stored in slices. */
async function pullOnce(source: LiveSource, ctx: LiveSourceContext, sink: LiveSink, window: ResolvedWindow): Promise<void> {
  const observations = await source.pull!(ctx, window);
  for (let i = 0; i < observations.length; i += 1000) sink.observe(observations.slice(i, i + 1000));
}

/** Start a push source, or poll a pull-only one. A source that fails never takes `lay live` down. */
async function startSource(session: Session, spec: SourceSpec, signal: AbortSignal): Promise<Running> {
  const { io, now, project } = session;
  const { name, options } = spec;
  const status: SourceStatus = { name, state: 'idle', accepted: 0, rejected: 0 };
  const running: Running = { status, stop: async () => undefined };
  const fail = (state: 'error' | 'unavailable', err: unknown): void => {
    status.state = state;
    status.detail = message(err).slice(0, 200);
    io.stderr(`lay: source "${name}" ${state === 'error' ? 'failed' : 'is unavailable'}: ${status.detail}\n`);
  };
  let source: LiveSource;
  try {
    source = await loadSource(name, project.baseDir);
  } catch (err) {
    fail('unavailable', err);
    return running;
  }
  const ctx = sourceContext(session, name, options, signal);
  const sink = sinkFor(session, status);
  try {
    if (source.start) {
      running.stop = await source.start(ctx, sink);
      status.state = 'running';
    } else if (source.pull) {
      const seconds = typeof options.pollSeconds === 'number' && options.pollSeconds >= 5 ? options.pollSeconds : DEFAULT_PULL_SECONDS;
      let timer: NodeJS.Timeout | undefined;
      let busy: Promise<void> = Promise.resolve();
      let stopped = false;
      const tick = async (): Promise<void> => {
        const to = now().toISOString();
        const from = ctx.getState('pulledUntil');
        try {
          await pullOnce(source, ctx, sink, from && from < to ? { from, to, label: `${from}..${to}` } : resolveWindow('24h', to));
          ctx.setState('pulledUntil', to);
          status.state = 'running';
          delete status.detail;
        } catch (err) {
          fail('error', err);
        }
        if (!stopped) timer = setTimeout(() => void (busy = tick()), seconds * 1000);
      };
      status.state = 'running';
      busy = tick();
      running.stop = async () => {
        stopped = true;
        clearTimeout(timer);
        await busy;
        clearTimeout(timer);
      };
    }
  } catch (err) {
    fail('error', err);
  }
  return running;
}

// --- lay live ----------------------------------------------------------------------------------

interface Listening {
  url: string;
  port: number;
  close(): Promise<void>;
}

/** The wanted port, or the next free one after it. */
async function listenFrom(options: (listener: LiveListener) => LiveHandlerOptions, host: string, port: number, avoid?: number): Promise<Listening> {
  let failure: unknown = new Error(`no free port from ${port}`);
  for (let i = 0; i < PORT_TRIES; i++) {
    const candidate = port === 0 ? 0 : port + i;
    if (candidate && candidate === avoid) continue;
    try {
      return await startLiveListener(options({ host, port: candidate, ingestOnly: false }));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
      failure = err;
    }
  }
  throw new SetupError(message(failure));
}

async function serve(argv: string[], io: LiveCliIO, deps: LiveCliDeps): Promise<number> {
  const { values, positionals } = parse(argv, {
    listen: { type: 'string' },
    token: { type: 'string' },
    source: { type: 'string', multiple: true },
    out: { type: 'string' },
    config: { type: 'string' },
    ...PACK_FLAGS,
  });
  if (positionals.length > 1) throw new SetupError(`unexpected argument "${positionals[1]}"`);
  const project = openProject(io, positionals[0], values);
  const token = tokenFor(values.token, project.config);
  const requested = text(values.listen) ? parseListen(text(values.listen)!) : undefined;
  if (requested && !isLoopbackName(requested.host) && !token) {
    throw new SetupError(`listening on ${requested.host} needs a token (--token or ${project.config.tokenEnv ?? 'LAY_TOKEN'})`);
  }
  // before anything is started: a source with a wrong name is a mistake in the command
  const sources = runnableSources(sourceSpecs(project.config, values.source), values.source, project, io);
  const now = deps.now ?? (() => new Date());
  const store = await openStoreToWrite(project, now);
  const session: Session = { project, store, io, deps, now };
  const stopped = untilStopped(io);
  const closers: Array<() => Promise<unknown>> = [];
  const running: Running[] = [];
  // The workbench scans the repo itself: nothing may ask for a model before it is up, or it is scanned twice.
  let workbenchStarted: () => void = () => undefined;
  const workbenchUp = deps.serveWorkbench ? new Promise<void>((resolve) => (workbenchStarted = resolve)) : Promise.resolve();
  let model: Promise<SystemModel | undefined> | undefined;
  const loadModel = (): Promise<SystemModel | undefined> =>
    systemFor(project, deps).catch((err: unknown) => {
      io.stderr(`lay: no System model: ${message(err)}\n`);
      model = undefined;
      return undefined;
    });
  const handlerOptions = (listener: LiveListener): LiveHandlerOptions => ({
    store,
    getSystem: async () => {
      await workbenchUp;
      // With a workbench, ask every time: its model follows the code. Without one, scan once.
      return deps.serveWorkbench ? loadModel() : (model ??= loadModel());
    },
    listener,
    config: project.config,
    now,
    log: (line) => io.stderr(`${line}\n`),
    sources: () => running.map((r) => ({ ...r.status })),
    ...(token ? { token } : {}),
  });

  try {
    // Where Node clients on this machine should send to.
    let localUrl: string | undefined;
    let takenPort: number | undefined;
    if (requested) {
      const extra = await listenFrom(handlerOptions, requested.host, requested.port);
      closers.push(() => extra.close());
      takenPort = extra.port;
      if (isLoopbackName(requested.host)) {
        localUrl = extra.url;
        io.stdout(`lay live: listening on ${extra.url}\n`);
      } else io.stdout(`lay live: accepting data only on ${extra.url} (token required)\n`);
    }
    if (deps.serveWorkbench) {
      const listener: LiveListener = { host: '127.0.0.1', port: DEFAULT_LIVE_PORT, ingestOnly: false };
      const handler = createLiveHandler(handlerOptions(listener));
      const workbench = await deps.serveWorkbench({
        root: project.root,
        outDir: project.outDir,
        handler,
        ...packOptions(project),
      });
      workbenchStarted();
      listener.port = Number(new URL(workbench.url).port) || listener.port;
      closers.push(async () => {
        await handler.close();
        await workbench.close();
      });
      io.stdout(`lay live: workbench at ${workbench.url}\n`);
      localUrl ??= urlFor('127.0.0.1', listener.port);
    } else if (localUrl === undefined) {
      const main = await listenFrom(handlerOptions, '127.0.0.1', DEFAULT_LIVE_PORT, takenPort);
      closers.push(() => main.close());
      localUrl = main.url;
      io.stdout(`lay live: listening on ${main.url}\n`);
    }
    if (localUrl !== DEFAULT_LIVE_URL) io.stdout(`lay live: clients need LAY_URL=${localUrl}\n`);

    for (const spec of sources) running.push(await startSource(session, spec, stopped.signal));
    await stopped.done;
    return 0;
  } finally {
    stopped.dispose();
    for (const source of running) await source.stop().catch((err: unknown) => io.stderr(`lay: stopping "${source.status.name}": ${message(err)}\n`));
    for (const close of closers.reverse()) await close().catch(() => undefined);
    await store.close();
  }
}

// --- env and run ---------------------------------------------------------------------------------

/** The preload of the lay-map the project resolves to, if any. It is found here, not run. */
function projectPreload(projectDir: string): string | undefined {
  try {
    const found = createRequire(path.join(projectDir, 'package.json')).resolve('lay-map/register');
    // The package exports an ESM shim; --require wants the CommonJS file next to it.
    return [found.replace(/\.mjs$/, '.cjs'), found].find((file) => existsSync(file));
  } catch {
    return undefined;
  }
}

/**
 * The preload shipped with lay. A project's own "lay-map" (a package in or above it, or the project
 * naming itself that) is its code: it is preloaded only when `localCode` says so.
 */
export function preloadPath(projectDir: string, localCode = false, note: (line: string) => void = () => undefined): string {
  const theirs = projectPreload(projectDir);
  // a project can make "lay-map/register" resolve to any file here, an installed pack's included
  const installed = theirs !== undefined && isStoreFile(theirs);
  if (theirs && localCode && !installed) return theirs;
  const own = fileURLToPath(new URL('../../packages/lay-map/runtime/register.cjs', import.meta.url));
  const found = existsSync(own);
  if (installed) note(`lay: not run, the project's lay-map is a file of an installed kit: ${theirs}`);
  else if (theirs && !(found && realpathSync.native(theirs) === realpathSync.native(own))) {
    note(`lay: not run, this is code from the project (--local-packs runs it): ${theirs}`);
  }
  if (found) return own;
  throw new SetupError('the capture preload that ships with lay was not found; reinstall lay');
}

/** NODE_OPTIONS accepts double-quoted values; backslashes inside them would escape. */
const preloadFlag = (file: string): string =>
  file.endsWith('.mjs') ? `--import "${pathToFileURL(file).href}"` : `--require "${file.replace(/\\/g, '/')}"`;

function clientUrl(listenFlag: unknown): string {
  const listen = text(listenFlag);
  if (!listen) return text(process.env.LAY_URL) ?? DEFAULT_LIVE_URL;
  const { host, port } = parseListen(listen);
  return urlFor(host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host, port);
}

/** --local-packs, unless --no-local-packs is there too. */
const asksForLocalCode = (values: Record<string, unknown>): boolean => values['local-packs'] === true && values['no-local-packs'] !== true;

function env(argv: string[], io: LiveCliIO): number {
  const { values, positionals } = parse(argv, { shell: { type: 'string' }, listen: { type: 'string' }, ...PACK_FLAGS });
  if (positionals.length) throw new SetupError(`unexpected argument "${positionals[0]}"`);
  const shell = text(values.shell) ?? (process.platform === 'win32' ? 'powershell' : 'bash');
  // the note goes to stderr: stdout is meant to be evaluated
  const flag = preloadFlag(preloadPath(io.cwd, asksForLocalCode(values), (line) => io.stderr(line + '\n')));
  const url = clientUrl(values.listen);
  // The lines are meant to be evaluated: refuse anything a shell could interpret.
  if (/['\r\n$`%!;&|<>]/.test(flag + url)) throw new SetupError('the preload path or URL cannot be quoted safely; use `lay live run`');
  if (shell === 'bash') {
    io.stdout(`export NODE_OPTIONS="\${NODE_OPTIONS:+$NODE_OPTIONS }${flag.replace(/"/g, '\\"')}"\nexport LAY_URL='${url}'\n`);
  } else if (shell === 'powershell') {
    io.stdout(`$env:NODE_OPTIONS = "$env:NODE_OPTIONS ${flag.replace(/"/g, '`"')}".Trim()\n$env:LAY_URL = '${url}'\n`);
  } else if (shell === 'cmd') {
    const current = process.env.NODE_OPTIONS && !process.env.NODE_OPTIONS.includes(flag) ? `${process.env.NODE_OPTIONS} ` : '';
    io.stdout(`set "NODE_OPTIONS=${current}${flag}"\nset "LAY_URL=${url}"\n`);
  } else throw new SetupError(`unknown shell "${shell}" (bash, powershell or cmd)`);
  return 0;
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** Quoting for a .cmd/.bat target, which cmd.exe parses again (node_modules shims parse twice). */
function cmdArgument(value: string, twice: boolean): string {
  let out = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  out = out.replace(CMD_META, '^$1');
  return twice ? out.replace(CMD_META, '^$1') : out;
}

async function runCommand(argv: string[], io: LiveCliIO): Promise<number> {
  const split = argv.indexOf('--');
  if (split < 0 || split === argv.length - 1) throw new SetupError('usage: lay live run -- <command...>');
  const { values, positionals } = parse(argv.slice(0, split), { listen: { type: 'string' }, ...PACK_FLAGS });
  const localCode = asksForLocalCode(values);
  if (positionals.length) throw new SetupError(`unexpected argument "${positionals[0]}" before --`);
  const [name, ...args] = argv.slice(split + 1) as [string, ...string[]];

  const environment: NodeJS.ProcessEnv = { ...process.env };
  const flag = preloadFlag(preloadPath(io.cwd, localCode, (line) => io.stderr(line + '\n')));
  environment.NODE_OPTIONS = environment.NODE_OPTIONS ? `${environment.NODE_OPTIONS} ${flag}` : flag;
  environment.LAY_URL = clientUrl(values.listen);

  // Looked up here, not by spawn: Windows would try the current folder before PATH.
  const found = findProgram(name, io.cwd, environment);
  if (!found) {
    io.stderr(`lay: could not run ${name}: it is not on PATH (for a program in this folder, write ./${name})\n`);
    return 2;
  }
  // PATH can lead into the project (a direnv folder, or npm's node_modules/.bin): that is its code too.
  if (!localCode && !namesAFolder(name) && isProjectProgram(found, io.cwd)) {
    const relative = path.relative(io.cwd, found);
    // a share or another drive has no path from here
    const written = path.isAbsolute(relative) ? found : relative.replace(/\\/g, '/');
    const hint = path.isAbsolute(relative) || written.startsWith('../') ? written : `./${written}`;
    io.stderr(`lay: not run: ${name} is ${found}, a program of this project; --local-packs (before --) runs it, or give its path (${hint})\n`);
    return 2;
  }
  let file = found;
  let childArgs = args;
  let verbatim = false;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(found)) {
    if ([found, ...args].some((a) => /[\r\n]/.test(a))) throw new SetupError('arguments for a .cmd script cannot contain line breaks');
    const twice = /node_modules[\\/]\.bin[\\/]/i.test(found);
    // The program is quoted: a "^" before a space does not hold in a UNC path. "%" expands inside quotes too,
    // so each one is written between them.
    const program = `"${found.replace(/%/g, '"^%"')}"`;
    const line = [program, ...args.map((a) => cmdArgument(a, twice))].join(' ');
    const comspec = environment.ComSpec ?? '';
    file = path.isAbsolute(comspec) ? comspec : path.join(environment.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
    childArgs = ['/d', '/s', '/c', `"${line}"`];
    verbatim = true;
  }

  return new Promise((resolve) => {
    const child = spawn(file, childArgs, { cwd: io.cwd, env: environment, stdio: 'inherit', windowsVerbatimArguments: verbatim });
    const abort = (): void => void child.kill();
    io.signal?.addEventListener('abort', abort, { once: true });
    // The terminal delivers Ctrl+C to the child too; wait for it instead of leaving it behind.
    const ignore = (): void => undefined;
    process.on('SIGINT', ignore);
    const done = (code: number): void => {
      process.off('SIGINT', ignore);
      io.signal?.removeEventListener('abort', abort);
      resolve(code);
    };
    child.on('error', (err) => {
      io.stderr(`lay: could not run ${name}: ${err.message}\n`);
      done(2);
    });
    child.on('exit', (code) => done(code ?? 1));
  });
}

async function pull(argv: string[], io: LiveCliIO, deps: LiveCliDeps): Promise<number> {
  const { values, positionals } = parse(argv, {
    source: { type: 'string', multiple: true },
    window: { type: 'string' },
    out: { type: 'string' },
    config: { type: 'string' },
    ...PACK_FLAGS,
  });
  if (!(values.source as string[] | undefined)?.length) {
    throw new SetupError(`--source is required (${BUILTIN_SOURCES.join(', ')} or a module path)`);
  }
  if (positionals.length > 1) throw new SetupError(`unexpected argument "${positionals[1]}"`);
  const project = openProject(io, positionals[0], values);
  const now = deps.now ?? (() => new Date());
  let window: ResolvedWindow;
  try {
    window = resolveWindow(text(values.window) ?? '24h', now().toISOString());
  } catch (err) {
    throw new SetupError(message(err));
  }
  const asked = sourceSpecs(project.config, values.source, true);
  const specs = runnableSources(asked, values.source, project, io);
  if (!specs.length) return 2;
  const store = await openStoreToWrite(project, now);
  const session: Session = { project, store, io, deps, now };
  const stopped = untilStopped(io);
  try {
    let failed = specs.length < asked.length;
    for (const spec of specs) {
      const source = await loadSource(spec.name, project.baseDir);
      if (!source.pull) throw new SetupError(`source "${spec.name}" cannot be pulled`);
      const status: SourceStatus = { name: spec.name, state: 'running', accepted: 0, rejected: 0 };
      try {
        await pullOnce(source, sourceContext(session, spec.name, spec.options, stopped.signal), sinkFor(session, status), window);
        io.stdout(`${spec.name}: ${status.accepted} accepted, ${status.rejected} rejected\n`);
      } catch (err) {
        io.stderr(`lay: ${spec.name}: ${message(err)}\n`);
        failed = true;
      }
    }
    return failed ? 2 : 0;
  } finally {
    stopped.dispose();
    await store.close();
  }
}

export const runLive: LiveCommand = command(async (argv, io, deps) => {
  const [sub, ...rest] = argv;
  if (sub === 'env') return env(rest, io);
  if (sub === 'run') return runCommand(rest, io);
  if (sub === 'pull') return pull(rest, io, deps);
  if (sub === '--help' || sub === '-h') {
    io.stdout(LIVE_USAGE);
    return 0;
  }
  return serve(argv, io, deps);
});

// --- lay ingest --------------------------------------------------------------------------------

/** Said when a file has nothing new: "0 lines" alone looks like a failure. */
const BEFORE = ' (this file was imported before, and nothing was added to it since)';

/** Nothing in the file is of the format: that must not end as if all is well. */
function unread(io: LiveCliIO, file: string, format: string): number {
  io.stderr(`lay: nothing in ${file} could be read as ${format}: is --format right?\n`);
  return 2;
}

interface Tally {
  /** All of the file was read in an earlier run. */
  known?: boolean;
  lines: number;
  accepted: number;
  duplicates: number;
  rejected: number;
}

async function otlpDecoderFromModule(): Promise<OtlpDecoder> {
  const specifier = './sources/otlp.js';
  const found = ((await import(/* @vite-ignore */ specifier)) as { otlpDecoder?: OtlpDecoder }).otlpDecoder;
  if (!found) throw new SetupError('OTLP support is not available');
  return found;
}

/** Envelope / observation lines, or one OTLP request per line. The byte offset read so far is remembered. */
async function importLines(file: string, format: 'ndjson' | 'otlp', store: LiveStore, config: LiveConfig, now: () => Date, tally: Tally, final: boolean): Promise<void> {
  const data = await fsp.readFile(file);
  const firstBreak = data.indexOf(10);
  if (firstBreak < 0 && !final) return;
  // Keyed by the first line, which stays the same while the file grows.
  const head = data.subarray(0, firstBreak < 0 ? data.length : firstBreak);
  const key = `file:${format}:${createHash('sha256').update(head).digest('hex').slice(0, 24)}`;
  let offset = Number(store.getState(key) ?? 0);
  if (!(offset >= 0 && offset <= data.length)) offset = 0;
  if (offset > 0 && offset === data.length) tally.known = true;
  const decoder = format === 'otlp' ? await otlpDecoderFromModule() : undefined;

  const ingest = (events: unknown[], extra: object = {}): void => {
    const envelope = { ...extra, v: LIVE_VERSION, events: events as WireObservation[] };
    const result = ingestEnvelope(store, envelope, { now: now().toISOString(), live: false, config });
    tally.accepted += result.accepted;
    tally.duplicates += result.duplicates;
    tally.rejected += result.rejected;
  };
  let loose: unknown[] = [];
  const flushLoose = (): void => {
    if (loose.length) ingest(loose);
    loose = [];
  };

  while (offset < data.length) {
    let end = data.indexOf(10, offset);
    const partial = end < 0;
    if (partial) end = data.length;
    const line = data.toString('utf8', offset, end).trim();
    let value: unknown;
    try {
      value = line ? JSON.parse(line) : undefined;
    } catch {
      value = null;
    }
    // An unfinished last line is taken only if it is already complete JSON.
    if (partial && (value === null || !final)) break;
    offset = partial ? data.length : end + 1;
    if (!line) continue;
    tally.lines++;
    if (typeof value !== 'object' || value === null) tally.rejected++;
    else if (decoder) {
      try {
        const result = decoder.parseTraces(value, { now: now().toISOString(), keepSegments: config.keepSegments ?? [], capabilityHosts: config.capabilityHosts ?? {} });
        ingest(result.observations);
        for (const claim of result.claims) store.claim(claim);
        tally.rejected += result.rejected;
      } catch {
        tally.rejected++;
      }
    } else if ('events' in value) {
      flushLoose();
      const parsed = parseEnvelope(value);
      if (parsed.ok) ingest(parsed.envelope.events, parsed.envelope);
      else tally.rejected++;
    } else {
      loose.push(value);
      if (loose.length >= 1000) flushLoose();
    }
  }
  flushLoose();
  store.setState(key, String(offset));
}

export const runIngest: LiveCommand = command(async (argv, io, deps) => {
  const { values, positionals } = parse(argv, {
    format: { type: 'string' },
    service: { type: 'string' },
    out: { type: 'string' },
    config: { type: 'string' },
    project: { type: 'string' },
    follow: { type: 'boolean' },
    ...PACK_FLAGS,
  });
  const format = text(values.format);
  if (positionals.length !== 1 || !format) throw new SetupError('usage: lay ingest <file> --format traefik|nginx|caddy|ndjson|otlp');
  if (!['traefik', 'nginx', 'caddy', 'ndjson', 'otlp'].includes(format)) throw new SetupError(`unknown format "${format}"`);
  const file = path.resolve(io.cwd, positionals[0]!);
  if (!existsSync(file)) throw new SetupError(`no such file: ${file}`);
  if (!statSync(file).isFile()) throw new SetupError(`${file} is a folder: name one log file`);

  const dir = text(values.project);
  const orElse = 'name the project folder with --project <dir> (without it, lay ingest takes the current folder as the project)';
  const project = openProject(io, dir, values, dir === undefined ? orElse : undefined);
  const now = deps.now ?? (() => new Date());
  const config = await withSegments(project, io, deps);
  const store = await openStoreToWrite(project, now);
  const stopped = values.follow ? untilStopped(io) : undefined;
  try {
    if (format === 'ndjson' || format === 'otlp') {
      const tally: Tally = { lines: 0, accepted: 0, duplicates: 0, rejected: 0 };
      await importLines(file, format, store, config, now, tally, !stopped);
      while (stopped && !stopped.signal.aborted) {
        await store.flush();
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([stopped.done, new Promise<void>((resolve) => (timer = setTimeout(resolve, FOLLOW_MS)))]);
        clearTimeout(timer);
        if (!stopped.signal.aborted) await importLines(file, format, store, config, now, tally, false);
      }
      io.stdout(`ingest: ${count(tally.lines, 'line')}, ${tally.accepted} accepted, ${tally.duplicates} already known, ${tally.rejected} rejected${tally.known && !tally.lines ? BEFORE : ''}\n`);
      if (tally.lines && tally.rejected && !tally.accepted && !tally.duplicates) return unread(io, file, format);
    } else {
      const specifier = './sources/logfile.js';
      const { importLogFile } = (await import(/* @vite-ignore */ specifier)) as { importLogFile: ImportLogFile };
      const service = text(values.service);
      const result = await importLogFile(file, format as LogFormat, store, {
        now,
        config,
        ...(service ? { service } : {}),
        ...(stopped ? { follow: true, signal: stopped.signal } : {}),
      });
      const range = result.from ? ` from ${result.from} to ${result.to}` : '';
      io.stdout(`ingest: ${count(result.lines, 'line')}, ${result.accepted} accepted, ${result.skipped} skipped${range}${result.known ? BEFORE : ''}\n`);
      if (result.lines && !result.read) return unread(io, file, format);
    }
    return 0;
  } finally {
    stopped?.dispose();
    await store.close();
  }
});

// --- lay test --live ----------------------------------------------------------------------------

export const runLiveTest: LiveCommand = command(async (argv, io, deps) => {
  const { values, positionals } = parse(argv, {
    live: { type: 'boolean' },
    window: { type: 'string' },
    since: { type: 'string' },
    strict: { type: 'boolean' },
    'require-observable': { type: 'boolean' },
    all: { type: 'boolean' },
    json: { type: 'boolean' },
    out: { type: 'string' },
    config: { type: 'string' },
    ...PACK_FLAGS,
  });
  if (positionals.length > 1) throw new SetupError(`unexpected argument "${positionals[1]}"`);
  const project = openProject(io, positionals[0], values);
  const now = (deps.now?.() ?? new Date()).toISOString();
  let window = text(values.window);
  const since = text(values.since);
  if (since !== undefined) {
    if (window !== undefined) throw new SetupError('use --window or --since, not both');
    const from = parseIsoTime(since);
    if (from === undefined) throw new SetupError(`--since needs an ISO time with a time zone, got "${since}"`);
    window = `${new Date(from).toISOString()}..${now}`;
  }
  if (window !== undefined) {
    try {
      resolveWindow(window, now);
    } catch (err) {
      throw new SetupError(message(err));
    }
  }
  const system = await systemFor(project, deps);
  // as `lay test`: with the pack off there is nothing to check with
  if (system.packs.find((p) => p.name === 'map')?.reason === 'disabled in lay.config.json') {
    throw new Error('the map pack is disabled in the config, so there is nothing to check with');
  }
  const store = await openStore(project, () => new Date(now));
  try {
    const report = liveReportFromStore(system, store, {
      config: project.config,
      now,
      strict: values.strict === true,
      requireObservable: values['require-observable'] === true,
      all: values.all === true,
      ...(window !== undefined ? { window } : {}),
    });
    io.stdout(values.json ? `${JSON.stringify(report, null, 2)}\n` : formatLiveTestReport(report));
    return report.ok ? 0 : 1;
  } finally {
    await store.close();
  }
});
