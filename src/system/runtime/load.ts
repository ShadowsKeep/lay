/**
 * Where packs come from: builtin (../packs/<name>/index.js|ts), local modules and JSON files
 * (<root>/lay-packs/, lay.config.json "packs") and inline "declarativePacks". A pack that fails to
 * load is reported, never fatal. Local .js/.mjs packs are ordinary Node modules: they run with full
 * privileges, so they are imported only when the person asks for it (--local-packs). JSON and inline
 * declarative packs are data and load without it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareStrings } from '../../model/types.js';
import { declarativeToPack, validateDeclarativePack } from '../declarative.js';
import type { LayConfig, LayPack } from '../types.js';
import { parseJsonLenient, readTextFile, toPosix } from './util.js';

export type PackSource = 'builtin' | 'local' | 'declarative';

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

export const LOCAL_PACKS_DIR = 'lay-packs';

const MODULE_EXT = /\.(mjs|js|cjs|ts|mts)$/i;

/** Error text without absolute paths (messages end up in the SystemModel). */
export function errorMessage(err: unknown, root?: string): string {
  let message = err instanceof Error ? err.message : String(err);
  if (root) {
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const variant of [pathToFileURL(root).href, root, root.replace(/\//g, '\\')]) {
      message = message.replace(new RegExp(escape(variant) + '[\\\\/]?', 'gi'), '');
    }
  }
  return message.split('\n').slice(0, 3).join(' ').trim() || 'unknown error';
}

export function isLayPack(v: unknown): v is LayPack {
  const p = v as Partial<LayPack> | null;
  return !!p && typeof p === 'object' && typeof p.name === 'string' && p.name !== '' && typeof p.detect === 'function' && typeof p.extract === 'function';
}

/** Default export (or `export const pack`): one LayPack or an array of them. */
async function importPacks(file: string, bust: boolean): Promise<LayPack[]> {
  let url = pathToFileURL(file).href;
  // Node caches modules by URL: the mtime query makes an edited local pack reload in watch mode.
  if (bust) url += `?v=${Math.floor(fs.statSync(file).mtimeMs)}`;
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
      for (const pack of await importPacks(file, false)) packs.push({ pack, source: 'builtin' });
    } catch (err) {
      failures.push({ name, source: 'builtin', error: errorMessage(err, path.dirname(dir)) });
    }
  }
  packs.sort((a, b) => compareStrings(a.pack.name, b.pack.name));
  return { packs, failures };
}

/** Packs in a lay-packs folder, in "packs" paths and inline in the config. `code`: import code packs too. */
export async function loadLocalPacks(root: string, config: LayConfig, options: { code?: boolean } = {}): Promise<LoadResult> {
  const packs: LoadedPack[] = [];
  const failures: PackFailure[] = [];
  const skipped: string[] = [];
  const originOf = (abs: string) => toPosix(path.relative(root, abs));
  const inFolder = (dir: string) =>
    listDir(dir)
      .filter((f) => !f.startsWith('.') && !f.startsWith('_') && f !== 'package.json' && f !== 'tsconfig.json' && !/\.d\.[cm]?ts$/i.test(f))
      .filter((f) => /\.(mjs|js|json)$/i.test(f))
      .map((f) => path.join(dir, f))
      .filter(isFile);

  const files = new Map<string, string>();
  const add = (abs: string) => files.set(originOf(abs).toLowerCase(), abs);
  for (const f of inFolder(path.join(root, LOCAL_PACKS_DIR))) add(f);
  for (const entry of config.packs ?? []) {
    const abs = path.resolve(root, entry);
    if (isFile(abs)) add(abs);
    else if (fs.existsSync(abs)) for (const f of inFolder(abs)) add(f);
    else failures.push({ name: path.basename(abs), source: 'local', origin: originOf(abs), error: 'pack file not found' });
  }

  const declarative = (raw: unknown, origin: string, fallbackName: string) => {
    const { pack, errors } = validateDeclarativePack(raw);
    if (pack) packs.push({ pack: declarativeToPack(pack), source: 'declarative', origin });
    else failures.push({ name: fallbackName, source: 'declarative', origin, error: errors.join('; ') });
  };

  for (const abs of files.values()) {
    const origin = originOf(abs);
    const base = path.basename(abs).replace(/\.[^.]+$/, '');
    try {
      if (/\.json$/i.test(abs)) declarative(parseJsonLenient(readTextFile(abs) ?? ''), origin, base);
      else if (MODULE_EXT.test(abs)) {
        if (options.code !== true) skipped.push(origin);
        else for (const pack of await importPacks(abs, true)) packs.push({ pack, source: 'local', origin });
      } else failures.push({ name: base, source: 'local', origin, error: 'unsupported pack file type (use .mjs, .js or .json)' });
    } catch (err) {
      failures.push({ name: base, source: /\.json$/i.test(abs) ? 'declarative' : 'local', origin, error: errorMessage(err, root) });
    }
  }
  (config.declarativePacks ?? []).forEach((raw, i) => declarative(raw, 'lay.config.json', (raw as { name?: string })?.name || `declarativePacks[${i}]`));
  return { packs, failures, skipped };
}
