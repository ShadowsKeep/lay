/**
 * The System model of a running workbench (`lay serve` / `lay watch`): recomputed after every code
 * model change and after edits to the files only packs read, one scan at a time.
 */
import { type FSWatcher, realpathSync, statSync, watch as fsWatch } from 'node:fs';
import * as path from 'node:path';
import type { PartsEvent, SystemState } from '../model/api.js';
import type { Model } from '../model/types.js';
import { isCounting } from '../security/installed/index.js';
import { factsOf, writes } from '../written.js';
import { SYSTEM_FILE, saveSystem } from './persist.js';
import { type ProjectOptions, loadProject } from './project.js';
import { CONFIG_FILE } from './runtime/config.js';
import { SKIPPED_CODE_PREFIX, UNTRUSTED_CODE_PREFIX } from './runtime/load.js';
import { createIgnore } from './runtime/util.js';
import { type SystemScanner, inThreadScanner } from './threaded.js';
import type { SystemModel } from './types.js';

export interface SystemSessionOptions extends ProjectOptions {
  /** system.json is written here after every scan. */
  outDir: string;
  log: (line: string) => void;
  /** A scan asked for with `announce` produced a different model. */
  onChange?: (files: string[]) => void;
  /** Every scan that ended, whoever asked for it; not one that another scan is already waiting behind. */
  onSettled?: (event: PartsEvent) => void;
  /** The model saved last time. peek() shows it, as one that is being replaced, until a scan has succeeded; get() never gives it. */
  saved?: SystemModel;
  /**
   * What runs the scans. Default: this thread, which a server cannot answer from while a scan runs; a
   * server gives it a thread of its own (src/system/threaded.ts). The session stops it when it is closed.
   */
  scanner?: SystemScanner;
}

/** Everything but the two volatile fields: equal fingerprints mean nothing changed. */
export function systemFingerprint(system: SystemModel): string {
  return JSON.stringify({ ...system, generatedAt: '', packs: system.packs.map((p) => ({ ...p, ms: 0 })) });
}

export class SystemSession {
  private readonly options: SystemSessionOptions;
  private model?: Model;
  private current?: SystemModel;
  private fingerprint = '';
  private tail: Promise<void> = Promise.resolve();
  private queued = false;
  private running = false;
  /** Why the last scan failed. */
  private failure?: string;
  private announce = new Set<string>();
  private announced = false;
  private closed = false;
  private saved?: SystemModel;
  /** Something changed that onSettled was not called for. */
  private untold = false;
  private skipped = '';
  private untrusted = '';

  constructor(options: SystemSessionOptions) {
    this.options = options;
    this.saved = options.saved;
  }

  /**
   * Scan again from `model` (default: the last one). Calls made while a scan is waiting to start are
   * folded into it. `announce`: the change is not otherwise reported to the UI, so call onChange.
   */
  refresh(model?: Model, announce?: string[]): Promise<void> {
    if (model) this.model = model;
    if (announce) {
      this.announced = true;
      for (const f of announce) this.announce.add(f);
    }
    if (!this.queued) {
      this.queued = true;
      // setImmediate: let the caller finish (and push its own update) before the scan blocks the loop
      this.tail = this.tail.then(() => new Promise<void>((resolve) => setImmediate(resolve))).then(() => this.scan());
    }
    return this.tail;
  }

  private async scan(): Promise<void> {
    this.queued = false;
    const announced = this.announced;
    const files = Array.from(this.announce).sort();
    this.announced = false;
    this.announce.clear();
    if (this.closed || !this.model) return;
    const { log } = this.options;
    this.running = true;
    try {
      const project = loadProject(this.options);
      for (const w of project.warnings) log(`warning: ${w}`);
      // said once, and again when the list of skipped files changes
      const system = await (this.options.scanner ?? inThreadScanner).scan(project, this.model, (m) => {
        if (m.startsWith(SKIPPED_CODE_PREFIX) && m !== this.skipped) log((this.skipped = m));
        if (m.startsWith(UNTRUSTED_CODE_PREFIX) && m !== this.untrusted) log((this.untrusted = m));
      });
      const fingerprint = systemFingerprint(system);
      const changed = this.current !== undefined && fingerprint !== this.fingerprint;
      const first = this.current === undefined;
      const shown = first ? this.saved && systemFingerprint(this.saved) : this.fingerprint;
      if (shown !== fingerprint) this.untold = true;
      this.saved = undefined;
      this.current = system;
      this.fingerprint = fingerprint;
      this.failure = undefined;
      if (first) log(`system: ${system.nodes.length} nodes · ${system.links.length} links · ${system.issues.length} issues`);
      for (const p of system.packs) if (p.error && (first || changed)) log(`system pack ${p.name} failed: ${p.error}`);
      if (this.closed) return;
      await saveSystem(this.options.outDir, system).catch((err: unknown) => log(`could not save the System model: ${(err as Error).message}`));
      if (changed && announced) this.options.onChange?.(files);
    } catch (err) {
      if (this.closed) return; // a scan stopped on purpose is not a failure
      this.failure = (err as Error).message || 'no reason given';
      log(`system scan failed: ${this.failure}`);
    } finally {
      this.running = false;
      if (!this.closed && !this.queued) {
        const changed = this.untold;
        this.untold = false;
        this.options.onSettled?.({ state: this.failure ? 'failed' : 'ready', changed });
      }
    }
  }

  /** The latest model, after any scan already asked for. Undefined when no scan has succeeded. */
  async get(): Promise<SystemModel | undefined> {
    await this.tail;
    return this.current;
  }

  /**
   * The last model, or the one saved last time, and whether a newer one is coming. `failed`: why there is no newer
   * one. Never waits, unlike get().
   */
  peek(): { model?: SystemModel; state: SystemState; failed?: string } {
    const model = this.current ?? this.saved;
    const shown = model ? { model } : {};
    if (this.queued || this.running || (!this.current && !this.failure)) return { ...shown, state: 'pending' };
    return this.failure ? { ...shown, state: 'failed', failed: this.failure } : { ...shown, state: 'ready' };
  }

  idle(): Promise<void> {
    return this.tail;
  }

  /** Stops at once: a scan that is running is not waited for. */
  close(): Promise<void> {
    this.closed = true;
    this.options.scanner?.dispose();
    return this.tail;
  }
}

// ---------------------------------------------------------------------------------------------
// files only packs read
// ---------------------------------------------------------------------------------------------

/** Non-source files some pack reads (compose, env examples, manifests, content pages, schemas). */
const PACK_INPUT = /\.(json|jsonc|ya?ml|toml|astro|mdx?|html|prisma|graphql|gql|sql)$|(^|\/)\.env(\.[\w.-]+)?$|(^|\/)(Dockerfile|Caddyfile)[^/]*$|^lay-packs\//i;
const SOURCE = /\.[cm]?[jt]sx?$/i;
/** Languages packs parse (runtime/parsers.ts), and Go's manifest. */
const PARSED = /\.(php|py|rb|go|java|cs|rs|kts?)$|(^|\/)go\.mod$/i;

export interface InputWatcherOptions {
  root: string;
  configPath?: string;
  outDir: string;
  debounceMs?: number;
  /** True when the code analyzer already reacts to this file. */
  handledByAnalyzer: (abs: string) => boolean;
  onChange: (files: string[]) => void;
  /** A lockfile, or a file that decides what the security check may send, was written or removed. */
  onInstalled?: () => void;
  /** How a file was when lay began (src/written.ts). */
  before?: (file: string) => string | undefined;
}

export interface InputWatcher {
  close(): void;
}

export function isPackInput(rel: string): boolean {
  return PACK_INPUT.test(rel) || SOURCE.test(rel) || PARSED.test(rel);
}

export function watchPackInputs(options: InputWatcherOptions): InputWatcher {
  const root = path.resolve(options.root);
  const ignore = createIgnore(undefined, root);
  const own = [SYSTEM_FILE, 'model.ndjson', '.gitignore'].map((f) => path.join(path.resolve(options.outDir), f).toLowerCase());
  const pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let installed: NodeJS.Timeout | undefined;
  const addInstalled = (): void => {
    clearTimeout(installed);
    installed = setTimeout(() => options.onInstalled?.(), options.debounceMs ?? 250);
  };
  const add = (label: string): void => {
    pending.add(label);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      const files = Array.from(pending).sort();
      pending.clear();
      options.onChange(files);
    }, options.debounceMs ?? 250);
  };
  const watchers: FSWatcher[] = [];
  const start = (dir: string, recursive: boolean, listener: (filename: string, written: () => boolean) => void, before = options.before): void => {
    const wrote = writes({ before });
    try {
      // Long path only: Node 24 aborts the process on a Windows 8.3 short one. Event names are relative
      // to the watched directory, so the callers keep resolving them against their own spelling of it.
      const w = fsWatch(realpathSync.native(dir), { recursive, persistent: false }, (event, filename) => {
        if (filename !== null && filename !== undefined) listener(String(filename), () => wrote(event, path.resolve(dir, String(filename))));
      });
      w.on('error', () => undefined);
      watchers.push(w);
    } catch {
      /* watching is best effort */
    }
  };

  start(root, true, (filename, written) => {
    const abs = path.resolve(root, filename);
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    // before the rules of the scan, which leave lockfiles out
    const counts = (isCounting(rel) || abs === options.configPath) && !/(^|\/)(node_modules|vendor|\.git)\//.test(rel);
    if (counts && !written()) return;
    if (counts) addInstalled();
    if (!rel || rel.startsWith('..') || ignore.file(rel) || own.includes(abs.toLowerCase())) return;
    const outRel = path.relative(path.resolve(options.outDir), abs);
    if (path.resolve(options.outDir) !== root && outRel && !outRel.startsWith('..') && !path.isAbsolute(outRel)) return;
    if (rel !== CONFIG_FILE && (!isPackInput(rel) || options.handledByAnalyzer(abs))) return;
    if (counts || written()) add(rel);
  });

  // --config may point outside the scan root
  if (options.configPath) {
    const file = path.resolve(options.configPath);
    const rel = path.relative(root, file);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      const facts = statSync(file, { throwIfNoEntry: false });
      const before = facts && factsOf(facts);
      start(
        path.dirname(file),
        false,
        (filename, written) => {
          if (filename !== path.basename(file) || !written()) return;
          add(filename);
          addInstalled();
        },
        () => before,
      );
    }
  }

  return {
    close(): void {
      if (timer) clearTimeout(timer);
      timer = undefined;
      clearTimeout(installed);
      for (const w of watchers) w.close();
      watchers.length = 0;
    },
  };
}
