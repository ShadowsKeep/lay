/**
 * lay.config.json loading. Every field is optional; wrong-typed fields are dropped with a warning.
 * "packs" paths are relative to the config file's directory and come back absolute (POSIX), so the
 * config file may live anywhere. include / packInclude / exclude stay relative to the scan root.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { patternProblem } from '../../analyze/glob.js';
import { clean } from '../../mcp/shape.js';
import type { DeclarativePack, LayConfig } from '../types.js';
import { absPosix, isRecord, parseJsonLenient, readTextFile } from './util.js';

export const CONFIG_FILE = 'lay.config.json';

/** Every setting the file can have. "live" is read by src/live/config.ts. */
const KNOWN = ['include', 'packInclude', 'exclude', 'maxFiles', 'packs', 'declarativePacks', 'packOptions', 'disable', 'ignorePackages', 'live', 'security'];

/** How many letters have to change to make `b` of `a`. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

function unknownSetting(key: string): string {
  const [near] = KNOWN.map((name) => ({ name, d: distance(key.toLowerCase(), name.toLowerCase()) })).sort((a, b) => a.d - b.d);
  return `unknown setting "${key}" (${near!.d <= 2 ? `did you mean "${near!.name}"?` : `known: ${KNOWN.join(', ')}`})`;
}

/** A package, a scope or a vendor, with "*" for any part of it. */
const PACKAGE_PATTERN = /^@?[\w.~*!'()-]+(?:\/[\w.~*!'()-]*)?$/;

/** "security" in other letters, or what belongs inside it. */
const MISPLACED = /^(?:security|never[-_]?send)$/i;

export interface LoadedConfig {
  config: LayConfig;
  /** Absolute POSIX path of the file read, when one was. */
  file?: string;
  /** Human-readable problems (a missing default config file is not a problem). */
  warnings: string[];
  /**
   * Set when lay cannot know what "security" in this file says, or leaves out one of its patterns. `lay security`
   * then sends nothing: the names that must not go out may be the ones it cannot read, or stand in a folder that the
   * pattern keeps out. Everything else goes on with the warning.
   */
  broken?: string;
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
  /** The file is the project's: what it holds must not be able to steer a terminal, or to hide what lay says next. */
  const plain = (message: string): string => clean(message, 1000);
  const fail = (given: string): LoadedConfig => {
    const message = plain(given);
    if (explicit) throw new Error(message);
    return { config: {}, warnings: [message], broken: message };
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
  let broken: string | undefined;
  const base = path.dirname(file);
  // "Security" and "neverSend" have words of their own below
  for (const key of Object.keys(raw)) if (key !== '$schema' && !KNOWN.includes(key) && !MISPLACED.test(key)) warnings.push(`${label}: ${unknownSetting(key)}`);
  for (const key of ['include', 'packInclude', 'packs', 'disable', 'exclude', 'ignorePackages'] as const) {
    if (raw[key] === undefined) continue;
    const list = stringArray(raw[key]);
    if (!list) {
      warnings.push(`${label}: ignoring "${key}" (expected an array of strings)`);
      continue;
    }
    const isPattern = key === 'include' || key === 'packInclude' || key === 'exclude';
    const used = list.filter((entry) => {
      const problem = isPattern ? patternProblem(entry) : undefined;
      if (problem === undefined) return true;
      broken = `${label}: ignoring ${JSON.stringify(clean(entry, 60))} in "${key}": ${problem}`;
      warnings.push(broken);
      return false;
    });
    config[key] = key === 'packs' ? used.map((p) => absPosix(path.resolve(base, p))) : used;
  }
  if (raw.maxFiles !== undefined) {
    if (typeof raw.maxFiles === 'number' && Number.isInteger(raw.maxFiles) && raw.maxFiles >= 0) config.maxFiles = raw.maxFiles;
    else warnings.push(`${label}: ignoring "maxFiles" (expected a whole number, 0 for no limit)`);
  }
  if (raw.declarativePacks !== undefined) {
    if (Array.isArray(raw.declarativePacks)) {
      config.declarativePacks = raw.declarativePacks.filter((p): p is DeclarativePack => isRecord(p)) as DeclarativePack[];
      raw.declarativePacks.forEach((p, i) => {
        if (!isRecord(p)) warnings.push(`${label}: ignoring declarativePacks[${i}]: a pack is written out here as {"name", "rules"}; the name of a file goes in "packs"`);
      });
    } else warnings.push(`${label}: ignoring "declarativePacks" (expected an array)`);
  }
  if (raw.packOptions !== undefined) {
    if (isRecord(raw.packOptions)) {
      const po: Record<string, Record<string, unknown>> = {};
      for (const [k, v] of Object.entries(raw.packOptions)) if (isRecord(v)) po[k] = v;
      config.packOptions = po;
    } else warnings.push(`${label}: ignoring "packOptions" (expected an object)`);
  }
  const misplaced = Object.keys(raw).find((key) => key !== 'security' && MISPLACED.test(key));
  if (misplaced !== undefined) {
    broken = /^s/i.test(misplaced) ? `${label}: write "${misplaced}" as "security"` : `${label}: "neverSend" belongs inside "security"`;
    warnings.push(broken);
  } else if (raw.security !== undefined) {
    const { neverSend, ...unknown } = isRecord(raw.security) ? raw.security : { security: raw.security };
    const isList = Array.isArray(neverSend) && neverSend.every((x) => typeof x === 'string' && x.trim() !== '');
    // a name that is misspelled or left out here would be sent
    if (Object.keys(unknown).length > 0 || (neverSend !== undefined && !isList)) {
      broken = `${label}: "security" can only have "neverSend", a list of package names`;
      warnings.push(broken);
    } else if (isList) {
      const strange = (neverSend as string[]).find((name) => !PACKAGE_PATTERN.test(name.trim()));
      // "npm:@acme/ui" and "@acme/ui@1.0.0" would match nothing, and the name would be sent
      if (strange !== undefined) {
        broken = `${label}: "neverSend" has ${JSON.stringify(strange)}, which is not the name of a package. Write it like "@acme/ui", "@acme/*" or "acme/*"`;
        warnings.push(broken);
      } else config.security = { neverSend: neverSend as string[] };
    }
  }
  return { config, file: absPosix(file), warnings: warnings.map(plain), ...(broken !== undefined && { broken: plain(broken) }) };
}

/** Throws for a pattern of the command line that lay cannot use: going on without it would read, and maybe send, what was to be left out. */
export function checkExclude(patterns: readonly string[] = []): void {
  for (const entry of patterns) {
    const problem = patternProblem(entry);
    if (problem !== undefined) throw new Error(`--exclude ${JSON.stringify(clean(entry, 60))} cannot be used: ${problem}`);
  }
}

/** The config of a scan root (or of an explicit config file). See loadConfigDetailed. */
export function loadConfig(root: string, configPath?: string): LayConfig {
  return loadConfigDetailed(root, configPath).config;
}
