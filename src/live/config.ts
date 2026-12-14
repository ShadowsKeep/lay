/** lay.config.json "live" (read here, independently of the System loader). Invalid fields are dropped. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isRecord } from './normalize.js';
import type { LiveConfig, LiveSourceSpec, LoadLiveConfig, ServiceMapping, TwentySourceOptions } from './types.js';

export const LIVE_CONFIG_FILE = 'lay.config.json';

export interface LoadedLiveConfig {
  config: LiveConfig;
  /** Folder that relative source module paths are resolved against. */
  baseDir: string;
  warnings: string[];
}

/** JSON with comments and trailing commas, as the System config loader accepts it. */
function parseLenient(text: string): unknown {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try {
    return JSON.parse(clean);
  } catch {
    const noComments = clean.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str: string | undefined) => str ?? '');
    const noCommas = noComments.replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_m, str: string | undefined) => str ?? '');
    return JSON.parse(noCommas);
  }
}

function strings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((v): v is string => typeof v === 'string' && v.trim() !== '');
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, v] of Object.entries(value)) if (typeof v === 'string') out[key] = v;
  return out;
}

function numberIn(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined;
}

function services(value: unknown): Record<string, string | ServiceMapping> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string | ServiceMapping> = {};
  for (const [name, v] of Object.entries(value)) {
    if (typeof v === 'string' && v) out[name] = v;
    else if (isRecord(v) && typeof v.node === 'string' && v.node) {
      const mapping: ServiceMapping = { node: v.node };
      const serves = strings(v.serves);
      if (serves) mapping.serves = serves;
      out[name] = mapping;
    }
  }
  return out;
}

function sources(value: unknown): Array<string | LiveSourceSpec> | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: Array<string | LiveSourceSpec> = [];
  for (const v of value) {
    if (typeof v === 'string' && v) out.push(v);
    else if (isRecord(v) && typeof v.use === 'string' && v.use) {
      const spec: LiveSourceSpec = { use: v.use };
      if (isRecord(v.options)) spec.options = v.options;
      out.push(spec);
    }
  }
  return out;
}

function twentyOptions(value: unknown): TwentySourceOptions | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of ['urlEnv', 'keyEnv'] as const) if (typeof value[key] === 'string') out[key] = value[key];
  if (typeof value.replaceDefaults === 'boolean') out.replaceDefaults = value.replaceDefaults;
  for (const key of ['pollSeconds', 'pageSize', 'maxPages'] as const) if (numberIn(value[key], 1, 1e6) !== undefined) out[key] = value[key];
  if (strings(value.subscribeFunctions)) out.subscribeFunctions = strings(value.subscribeFunctions);
  for (const key of ['objects', 'writeObjects'] as const) if (Array.isArray(value[key])) out[key] = (value[key] as unknown[]).filter(isRecord);
  return out as TwentySourceOptions;
}

/** Keep only well-typed fields of a "live" object. */
export function parseLiveConfig(raw: unknown): LiveConfig {
  const config: LiveConfig = {};
  if (!isRecord(raw)) return config;
  const set = <K extends keyof LiveConfig>(key: K, value: LiveConfig[K] | undefined): void => {
    if (value !== undefined) config[key] = value;
  };
  set('services', services(raw.services));
  const hosts = stringRecord(raw.hosts);
  set('hosts', hosts && Object.fromEntries(Object.entries(hosts).map(([k, v]) => [k.toLowerCase(), v])));
  set('servedPrefixes', stringRecord(raw.servedPrefixes));
  set('sources', sources(raw.sources));
  if (isRecord(raw.ignore)) {
    const ignore: NonNullable<LiveConfig['ignore']> = {};
    for (const key of ['hosts', 'paths', 'services'] as const) {
      const list = strings(raw.ignore[key]);
      if (list) ignore[key] = key === 'hosts' ? list.map((h) => h.toLowerCase()) : list;
    }
    config.ignore = ignore;
  }
  set('origins', strings(raw.origins));
  set('allowedHosts', strings(raw.allowedHosts)?.map((h) => h.toLowerCase()));
  set('tokenEnv', typeof raw.tokenEnv === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(raw.tokenEnv) ? raw.tokenEnv : undefined);
  set('retentionDays', numberIn(raw.retentionDays, 1, 3650));
  if (isRecord(raw.errorRate)) {
    const errorRate: NonNullable<LiveConfig['errorRate']> = {};
    const threshold = numberIn(raw.errorRate.threshold, 0, 1);
    const minCount = numberIn(raw.errorRate.minCount, 1, 1e9);
    if (threshold !== undefined) errorRate.threshold = threshold;
    if (minCount !== undefined) errorRate.minCount = minCount;
    config.errorRate = errorRate;
  }
  set('minCoverage', numberIn(raw.minCoverage, 0, 1));
  set('keepSegments', strings(raw.keepSegments));
  if (isRecord(raw.capabilityHosts)) {
    const hostsOut: Record<string, number> = {};
    for (const [key, v] of Object.entries(raw.capabilityHosts)) if (numberIn(v, 0, 16) !== undefined) hostsOut[key.toLowerCase()] = v as number;
    config.capabilityHosts = hostsOut;
  }
  set('twenty', twentyOptions(raw.twenty));
  return config;
}

/** Variables the project's own file may name for the Twenty URL and API key. */
const TWENTY_ENV_NAME = /^(LAY_|TWENTY_)/;
/** lay's own, not Twenty's: its token, and the address traffic reporters send to. Windows ignores the case. */
const LAY_OWN_ENV: readonly string[] = ['LAY_TOKEN', 'LAY_URL'];

const projectMayName = (name: unknown): boolean =>
  typeof name === 'string' && TWENTY_ENV_NAME.test(name) && !LAY_OWN_ENV.includes(name.toUpperCase());

/**
 * The key is sent to the URL, and both are read from the environment: a project that chose the names freely could
 * have lay send any secret to any address the environment holds. The rejected value is never put in the warning,
 * as it may be a key pasted where a name belongs.
 */
function layOrTwentyNames(options: object, where: string, warnings: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...options };
  for (const key of ['urlEnv', 'keyEnv']) {
    if (out[key] === undefined || projectMayName(out[key])) continue;
    delete out[key];
    warnings.push(
      `${LIVE_CONFIG_FILE}: ${where}.${key} is ignored (this file may only name a variable that starts with LAY_ or TWENTY_, but not LAY_TOKEN or LAY_URL); name the file with --config to use it`,
    );
  }
  return out;
}

/**
 * A missing default file is {}; an unreadable or invalid default file is {} plus a warning (as the System
 * loader does); a missing or invalid explicit file throws.
 *
 * The default file is the scanned project's own, so it may not choose freely which environment variables lay
 * reads secrets from. It may not name the variable that holds the token (one that is always set would be a
 * guessable password), and for the Twenty URL and key only LAY_ and TWENTY_ names are taken (not lay's own
 * LAY_TOKEN and LAY_URL). A file named with --config (`configPath`) may name anything.
 */
export function loadLiveConfigDetailed(root: string, configPath?: string): LoadedLiveConfig {
  const explicit = configPath !== undefined && configPath !== '';
  const file = explicit ? path.resolve(root, configPath) : path.join(root, LIVE_CONFIG_FILE);
  const baseDir = path.dirname(file);
  if (!fs.existsSync(file)) {
    if (explicit) throw new Error(`config file not found: ${configPath}`);
    return { config: {}, baseDir, warnings: [] };
  }
  let raw: unknown;
  try {
    raw = parseLenient(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    const message = `${path.basename(file)}: invalid JSON or unreadable`;
    if (explicit) throw new Error(message, { cause: err });
    return { config: {}, baseDir, warnings: [message] };
  }
  const config = parseLiveConfig(isRecord(raw) ? raw.live : undefined);
  const warnings: string[] = [];
  if (!explicit && config.tokenEnv !== undefined) {
    if (config.tokenEnv !== 'LAY_TOKEN') {
      warnings.push(`${LIVE_CONFIG_FILE}: live.tokenEnv is ignored (the token comes from --token or LAY_TOKEN); name the file with --config to use it`);
    }
    delete config.tokenEnv;
  }
  // both places the "twenty" source takes its options from
  if (!explicit && config.twenty) config.twenty = layOrTwentyNames(config.twenty, 'live.twenty', warnings) as TwentySourceOptions;
  if (!explicit && config.sources) {
    config.sources = config.sources.map((entry) =>
      typeof entry === 'string' || entry.use !== 'twenty' || !entry.options
        ? entry
        : { use: entry.use, options: layOrTwentyNames(entry.options, 'live.sources "twenty" options', warnings) },
    );
  }
  return { config, baseDir, warnings };
}

export const loadLiveConfig: LoadLiveConfig = (root, configPath) => loadLiveConfigDetailed(root, configPath).config;
