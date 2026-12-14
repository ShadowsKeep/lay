/**
 * Where packs come from: builtin (../packs/<name>/index.js|ts), the kits the person installed
 * (<LAY_HOME>/packs), local modules and JSON files (<root>/lay-packs/, lay.config.json "packs") and
 * inline "declarativePacks". A pack that fails to load is reported, never fatal. Local .js/.mjs packs
 * are ordinary Node modules: they run with full privileges, so they are imported only when the person
 * asks for it (--local-packs). JSON and inline declarative packs are data and load without it.
 * Installed code runs only after "lay kit trust" allowed the very bytes on disk, and those bytes are what
 * is loaded. No project can have them run another way.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareStrings } from '../../model/types.js';
import { isSameOrInside, layHome, realPath } from '../../store/outdir.js';
import { declarativeToPack, validateDeclarativePack } from '../declarative.js';
import { readCode, readKits, readTrust } from '../kit/store.js';
import { isStoreFile, packsDir } from '../kit/where.js';
import type { LayConfig, LayPack } from '../types.js';
import { parseJsonLenient, readTextFile, toPosix } from './util.js';

export type PackSource = 'builtin' | 'installed' | 'local' | 'declarative';

export interface LoadedPack {
  pack: LayPack;
  source: PackSource;
  /** Root-relative path for local/declarative packs. */
  origin?: string;
}

export interface PackFailure {
  name: string;
  source: PackSource;
  origin?: string;
  error: string;
}

export interface LoadResult {
  packs: LoadedPack[];
  failures: PackFailure[];
  /** Root-relative paths of code packs that were found and not imported. */
  skipped?: string[];
}

/** The one line that names project code lay did not run. */
export const SKIPPED_CODE_PREFIX = 'not run, this is code from the project (--local-packs runs it): ';
/** The one line that names installed code nobody allowed. */
export const UNTRUSTED_CODE_PREFIX = 'not run, installed code not allowed yet (lay kit trust): ';

export const LOCAL_PACKS_DIR = 'lay-packs';

const MODULE_EXT = /\.(mjs|js|cjs|ts|mts)$/i;

/** LAY_HOME, as written and as it really is: installed packs live below it. */
function layHomes(): string[] {
  try {
    const home = layHome();
    return [home, realPath(home)];
  } catch {
    return [];
  }
}

/** Error text without absolute paths (messages end up in the SystemModel). */
export function errorMessage(err: unknown, root?: string): string {
  let message = err instanceof Error ? err.message : String(err);
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const folder of [...(root ? [root] : []), ...layHomes()]) {
    for (const variant of [pathToFileURL(folder).href, folder, folder.replace(/\//g, '\\')]) {
      message = message.replace(new RegExp(escape(variant) + '[\\\\/]?', 'gi'), '');
    }
  }
  // the address of installed code is the code itself
  message = message.replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]*/g, 'the installed code');
  return message.split('\n').slice(0, 3).join(' ').trim() || 'unknown error';
}

export function isLayPack(v: unknown): v is LayPack {
  const p = v as Partial<LayPack> | null;
  return !!p && typeof p === 'object' && typeof p.name === 'string' && p.name !== '' && typeof p.detect === 'function' && typeof p.extract === 'function';
}

/** Default export (or `export const pack`): one LayPack or an array of them. */
async function importPacks(url: string): Promise<LayPack[]> {
  const mod = (await import(/* @vite-ignore */ url)) as Record<string, any>;
  let value: unknown = mod.default ?? mod.pack;
  if (value && typeof value === 'object' && !isLayPack(value) && isLayPack((value as { default?: unknown }).default)) value = (value as { default: unknown }).default;
  const list = Array.isArray(value) ? value : [value];
  if (!list.length || !list.every(isLayPack)) throw new Error('no default export that looks like a LayPack ({ name, detect, extract })');
  return list as LayPack[];
}

function isFile(abs: string): boolean {
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

function listDir(abs: string): string[] {
  try {
    return fs.readdirSync(abs).sort(compareStrings);
  } catch {
    return [];
  }
}

const builtinDir = (): string => path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packs');

/** Every packs/<name>/index.(js|ts) next to the running code, sorted by pack name. No registry file. */
export async function discoverBuiltins(dir: string = builtinDir()): Promise<LoadResult> {
  const packs: LoadedPack[] = [];
  const failures: PackFailure[] = [];
  for (const name of listDir(dir)) {
    const file = ['index.js', 'index.ts'].map((f) => path.join(dir, name, f)).find(isFile);
    if (!file) continue;
    try {
      for (const pack of await importPacks(pathToFileURL(file).href)) packs.push({ pack, source: 'builtin' });
    } catch (err) {
      failures.push({ name, source: 'builtin', error: errorMessage(err, path.dirname(dir)) });
    }
  }
  packs.sort((a, b) => compareStrings(a.pack.name, b.pack.name));
  return { packs, failures };
}

/** The pack files of a project: its lay-packs folder and the config's "packs". Reads names only. */
export function localPackFiles(root: string, config: LayConfig): { files: string[]; missing: string[] } {
  const inFolder = (dir: string) =>
    listDir(dir)
      .filter((f) => !f.startsWith('.') && !f.startsWith('_') && f !== 'package.json' && f !== 'tsconfig.json' && !/\.d\.[cm]?ts$/i.test(f))
      .filter((f) => /\.(mjs|js|json)$/i.test(f))
      .map((f) => path.join(dir, f))
      .filter(isFile);

  const files = new Map<string, string>();
  const missing: string[] = [];
  const add = (abs: string) => files.set(toPosix(path.relative(root, abs)).toLowerCase(), abs);
  for (const f of inFolder(path.join(root, LOCAL_PACKS_DIR))) add(f);
  for (const entry of config.packs ?? []) {
    const abs = path.resolve(root, entry);
    if (isFile(abs)) add(abs);
    else if (fs.existsSync(abs)) for (const f of inFolder(abs)) add(f);
    else missing.push(abs);
  }
  return { files: Array.from(files.values()), missing };
}

/** Packs in a lay-packs folder, in "packs" paths and inline in the config. `code`: import code packs too. */
export async function loadLocalPacks(root: string, config: LayConfig, options: { code?: boolean } = {}): Promise<LoadResult> {
  const packs: LoadedPack[] = [];
  const failures: PackFailure[] = [];
  const skipped: string[] = [];
  const originOf = (abs: string) => toPosix(path.relative(root, abs));
  const { files, missing } = localPackFiles(root, config);
  for (const abs of missing) failures.push({ name: path.basename(abs), source: 'local', origin: originOf(abs), error: 'pack file not found' });

  const declarative = (raw: unknown, origin: string, fallbackName: string) => {
    const { pack, errors } = validateDeclarativePack(raw);
    if (pack) packs.push({ pack: declarativeToPack(pack), source: 'declarative', origin });
    else failures.push({ name: fallbackName, source: 'declarative', origin, error: errors.join('; ') });
  };

  for (const abs of files) {
    const origin = originOf(abs);
    const base = path.basename(abs).replace(/\.[^.]+$/, '');
    try {
      if (MODULE_EXT.test(abs) && isStoreFile(abs)) {
        failures.push({ name: base, source: 'local', origin, error: 'a file of an installed kit: lay runs it only as the installed pack, after "lay kit trust"' });
      } else if (/\.json$/i.test(abs)) declarative(parseJsonLenient(readTextFile(abs) ?? ''), origin, base);
      else if (MODULE_EXT.test(abs)) {
        if (options.code !== true) skipped.push(origin);
        else {
          // Node caches modules by URL: the mtime in it makes an edited pack reload in watch mode
          const url = `${pathToFileURL(abs).href}?v=${Math.floor(fs.statSync(abs).mtimeMs)}`;
          for (const pack of await importPacks(url)) packs.push({ pack, source: 'local', origin });
        }
      } else failures.push({ name: base, source: 'local', origin, error: 'unsupported pack file type (use .mjs, .js or .json)' });
    } catch (err) {
      failures.push({ name: base, source: /\.json$/i.test(abs) ? 'declarative' : 'local', origin, error: errorMessage(err, root) });
    }
  }
  (config.declarativePacks ?? []).forEach((raw, i) => declarative(raw, 'lay.config.json', (raw as { name?: string })?.name || `declarativePacks[${i}]`));
  return { packs, failures, skipped };
}

// ---------------------------------------------------------------------------------------------
// installed kits
// ---------------------------------------------------------------------------------------------

export interface InstalledLoad {
  packs: LoadedPack[];
  failures: PackFailure[];
  /** "<kit>/<pack>" of code packs that were not imported. */
  untrusted: string[];
  /** Pack name -> the first kit whose settings turn it off. */
  disable: Map<string, string>;
  /** "packOptions" of all kits; a later kit's entry for a pack replaces an earlier one. */
  packOptions: Record<string, Record<string, unknown>>;
  /** Kits or files that were left out, and why. */
  problems: string[];
}

/**
 * The packs and settings of every installed kit, kits sorted by name. `reserved` holds the builtin pack
 * names, which no installed pack may take. Nothing is loaded from a store that lies inside the scanned
 * project: a project cannot pose as the person's own packs.
 */
export async function loadInstalledPacks(root: string, reserved: ReadonlySet<string> = new Set()): Promise<InstalledLoad> {
  const out: InstalledLoad = { packs: [], failures: [], untrusted: [], disable: new Map(), packOptions: {}, problems: [] };
  let dir: string;
  try {
    dir = packsDir();
    if (!fs.existsSync(dir)) return out;
    if (isSameOrInside(realPath(dir), realPath(root))) {
      out.problems.push('installed packs are not loaded: their folder is inside the project being scanned');
      return out;
    }
  } catch (err) {
    out.problems.push(`installed packs are not loaded: ${errorMessage(err, root)}`);
    return out;
  }
  const { kits, problems } = readKits(dir);
  const { trusted, problem } = readTrust(dir);
  out.problems.push(...problems, ...(problem ? [problem] : []));
  for (const { kit } of kits) {
    for (const name of kit.settings.disable ?? []) if (!out.disable.has(name)) out.disable.set(name, kit.name);
    Object.assign(out.packOptions, kit.settings.packOptions);
    for (const entry of kit.packs) {
      const origin = `${kit.name}/${entry.name}`;
      const failed = (name: string, error: string) => out.failures.push({ name, source: 'installed', origin, error });
      if (reserved.has(entry.name)) {
        // named after the kit, so that the report does not look like it is about the builtin pack
        failed(origin, `"${entry.name}" is a builtin pack, which an installed pack may not replace`);
        continue;
      }
      try {
        if (entry.type === 'declarative') {
          // a kit keeps a definition as it was written, and one with only "nodes" has no "rules"
          const definition = { ...entry.definition, rules: entry.definition.rules ?? [] };
          out.packs.push({ pack: declarativeToPack(definition), source: 'installed', origin });
          continue;
        }
        // read once: what is hashed here is what is imported, so what runs is what was allowed
        const code = readCode(dir, kit.name, entry.name);
        if (!code) failed(entry.name, 'its code file is missing or unreadable');
        else if (trusted.get(origin) !== code.sha256) out.untrusted.push(origin);
        else {
          // from memory, not by file name: the file may be replaced while Node is on its way to it
          const loaded = await importPacks(`data:text/javascript;base64,${code.bytes.toString('base64')}`);
          if (loaded.length !== 1 || loaded[0].name !== entry.name) throw new Error(`the code does not export one pack named "${entry.name}"`);
          out.packs.push({ pack: loaded[0], source: 'installed', origin });
        }
      } catch (err) {
        failed(entry.name, errorMessage(err, root));
      }
    }
  }
  return out;
}
