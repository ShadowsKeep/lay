/**
 * lay.config.json loading. Every field is optional; wrong-typed fields are dropped with a warning.
 * "packs" paths are relative to the config file's directory and come back absolute (POSIX), so the
 * config file may live anywhere. include / packInclude / exclude stay relative to the scan root.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DeclarativePack, LayConfig } from '../types.js';
import { absPosix, isRecord, parseJsonLenient, readTextFile } from './util.js';

export const CONFIG_FILE = 'lay.config.json';

export interface LoadedConfig {
  config: LayConfig;
  /** Absolute POSIX path of the file read, when one was. */
  file?: string;
  /** Human-readable problems (a missing default config file is not a problem). */
  warnings: string[];
}

function stringArray(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
}

/**
 * Load `<root>/lay.config.json`, or `configPath` (absolute, or relative to the current directory).
 * A missing or invalid DEFAULT file yields {} plus a warning; a missing or invalid EXPLICIT file
 * throws, because silently ignoring `--config` would scan the wrong thing.
 */
export function loadConfigDetailed(root: string, configPath?: string): LoadedConfig {
  const explicit = configPath !== undefined && configPath !== '';
  const file = explicit ? path.resolve(configPath) : path.join(root, CONFIG_FILE);
  const label = explicit ? path.basename(file) : CONFIG_FILE;
  const warnings: string[] = [];
  const fail = (message: string): LoadedConfig => {
    if (explicit) throw new Error(message);
    return { config: {}, warnings: [message] };
  };
  if (!fs.existsSync(file)) {
    if (explicit) throw new Error(`config file not found: ${configPath}`);
    return { config: {}, warnings };
  }
  const text = readTextFile(file);
  if (text === undefined) return fail(`${label}: unreadable`);
  let raw: unknown;
  try {
    raw = parseJsonLenient(text);
  } catch (err) {
    return fail(`${label}: invalid JSON (${(err as Error).message})`);
  }
  if (!isRecord(raw)) return fail(`${label}: expected an object`);

  const config: LayConfig = {};
  const base = path.dirname(file);
  for (const key of ['include', 'packInclude', 'packs', 'disable', 'exclude', 'ignorePackages'] as const) {
    if (raw[key] === undefined) continue;
    const list = stringArray(raw[key]);
    if (!list) {
      warnings.push(`${label}: ignoring "${key}" (expected an array of strings)`);
      continue;
    }
    config[key] = key === 'packs' ? list.map((p) => absPosix(path.resolve(base, p))) : list;
  }
  if (raw.maxFiles !== undefined) {
    if (typeof raw.maxFiles === 'number' && Number.isInteger(raw.maxFiles) && raw.maxFiles >= 0) config.maxFiles = raw.maxFiles;
    else warnings.push(`${label}: ignoring "maxFiles" (expected a whole number, 0 for no limit)`);
  }
  if (raw.declarativePacks !== undefined) {
    if (Array.isArray(raw.declarativePacks)) {
      config.declarativePacks = raw.declarativePacks.filter((p): p is DeclarativePack => isRecord(p)) as DeclarativePack[];
    } else warnings.push(`${label}: ignoring "declarativePacks" (expected an array)`);
  }
  if (raw.packOptions !== undefined) {
    if (isRecord(raw.packOptions)) {
      const po: Record<string, Record<string, unknown>> = {};
      for (const [k, v] of Object.entries(raw.packOptions)) if (isRecord(v)) po[k] = v;
      config.packOptions = po;
    } else warnings.push(`${label}: ignoring "packOptions" (expected an object)`);
  }
  return { config, file: absPosix(file), warnings };
}

/** The config of a scan root (or of an explicit config file). See loadConfigDetailed. */
export function loadConfig(root: string, configPath?: string): LayConfig {
  return loadConfigDetailed(root, configPath).config;
}
