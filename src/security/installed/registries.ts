/**
 * Which registries a project names. A package that may come from another one than the public registry is
 * never sent. Only hosts leave this file: .npmrc, .yarnrc and .yarnrc.yml can hold passwords.
 */
import { parseYamlLines } from './yaml.js';

/** The registry of npm, yarn's name for it, and its public copy in China. */
const PUBLIC = new Set(['registry.npmjs.org', 'registry.yarnpkg.com', 'registry.npmmirror.com']);

export const isPublicHost = (host: string): boolean => PUBLIC.has(host.toLowerCase());

/** The host of an address, or undefined when it has none lay can be sure of. */
export function hostOf(address: string): string | undefined {
  // ${NAME} is filled in by npm from the environment, which lay does not read
  if (address.includes('$')) return undefined;
  try {
    const { protocol, host } = new URL(address);
    return (protocol === 'https:' || protocol === 'http:') && host !== '' ? host : undefined;
  } catch {
    return undefined;
  }
}

export interface Registries {
  /** For every package without a scope of its own here. "" is a registry lay cannot name. */
  all?: string;
  /** "@acme" -> host. */
  scopes: Map<string, string>;
}

export type RegistryFile = 'npmrc' | 'yarnrc-1' | 'yarnrc' | 'pnpm-workspace';

const host = (address: unknown): string => (typeof address === 'string' ? (hostOf(address) ?? '') : '');
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

// for a line without spaces at its ends. What follows is taken as it is, so that nothing is tried twice
const NPMRC = /^(["']?)(@[^\s:=/"']+:)?registry\1\s*=([^]*)$/i;
/** Yarn 1 has a space where npm has "=". */
const YARNRC = /^(["']?)(@[^\s:=/"']+:)?registry\1(?=\s)([^]*)$/i;

function fromLines(text: string, rule: RegExp): Registries {
  const found: Registries = { scopes: new Map() };
  for (const line of text.split(/\r\n|\r|\n/)) {
    const m = rule.exec(line.trim());
    if (!m) continue;
    const value = host(m[3].trim().replace(/^(["'])(.*)\1$/, '$2'));
    if (m[2]) found.scopes.set(m[2].slice(0, -1).toLowerCase(), value);
    else found.all = value;
  }
  return found;
}

function fromYarnrc(settings: Record<string, unknown>): Registries {
  const found: Registries = { scopes: new Map() };
  if (settings.npmRegistryServer !== undefined) found.all = host(settings.npmRegistryServer);
  const scopes = settings.npmScopes;
  if (scopes !== undefined && !isObject(scopes)) return { all: '', scopes: new Map() };
  for (const [scope, rules] of Object.entries(scopes ?? {})) {
    if (!isObject(rules)) found.scopes.set(`@${scope.toLowerCase()}`, '');
    else if (rules.npmRegistryServer !== undefined) found.scopes.set(`@${scope.toLowerCase()}`, host(rules.npmRegistryServer));
  }
  return found;
}

/** pnpm names a registry by scope, or (since 11) scopes by registry. "@" is every package without a scope. */
function fromPnpm(settings: Record<string, unknown>): Registries {
  const found: Registries = { scopes: new Map() };
  if (settings.registry !== undefined) found.all = host(settings.registry);
  const { registries } = settings;
  if (registries !== undefined && !isObject(registries)) return { all: '', scopes: new Map() };
  const set = (scope: unknown, value: string): void => {
    if (scope === 'default' || scope === '@' || typeof scope !== 'string') found.all = value;
    else found.scopes.set(scope.toLowerCase(), value);
  };
  for (const [key, rules] of Object.entries(registries ?? {})) {
    if (!isObject(rules)) set(key, host(rules));
    else if (Array.isArray(rules.scopes)) for (const scope of rules.scopes as unknown[]) set(scope, host(key));
    else if (rules.scopes !== undefined) found.all = '';
  }
  return found;
}

/** The registries a settings file names. One lay cannot read may name any: `all` is "". */
export function registriesOf(text: string, kind: RegistryFile): Registries {
  if (kind === 'npmrc' || kind === 'yarnrc-1') return fromLines(text, kind === 'npmrc' ? NPMRC : YARNRC);
  try {
    const documents = parseYamlLines(text);
    if (documents.length === 0) return { scopes: new Map() };
    const settings = documents[0].value;
    if (documents.length > 1 || !isObject(settings)) return { all: '', scopes: new Map() };
    return kind === 'yarnrc' ? fromYarnrc(settings) : fromPnpm(settings);
  } catch {
    // the error may quote the line, and is dropped
    return { all: '', scopes: new Map() };
  }
}

/** The host of the other registry a package may come from ("" when it has no name), or undefined. */
export function otherRegistryOf(name: string, files: readonly Registries[]): string | undefined {
  const scope = name.startsWith('@') ? name.slice(0, name.indexOf('/')).toLowerCase() : undefined;
  for (const registries of files) {
    const from = (scope !== undefined ? registries.scopes.get(scope) : undefined) ?? registries.all;
    if (from !== undefined && !isPublicHost(from)) return from;
  }
  return undefined;
}
