/** What the lockfile readers share: their contract, where a package came from, and who installed it. */
import { compareStrings } from '../../model/types.js';
import type { InstalledPackage, NotSentReason } from '../types.js';
import { JsonError, type Lines, parseJsonLines } from './json.js';
import { hostOf, isPublicHost } from './registries.js';
import { YamlError, parseYamlLines } from './yaml.js';

export interface LockInput {
  /** Written into every package. */
  file: string;
  text: string;
  /** Folder, relative to the lockfile's, "" for its own -> package.json or composer.json. */
  manifests: Map<string, Record<string, unknown>>;
}

export interface LockResult {
  format: string;
  /** Sorted by name and version. */
  packages: InstalledPackage[];
  /** Names of the person's own packages, as far as they are in the file. */
  own: string[];
  /** The folders whose package.json this lockfile holds. */
  covers: Set<string>;
  /** Whether the package.json in this folder gets `name`, as it is written there, from this lockfile. */
  holds(folder: string, name: string): boolean;
}

/** Throws a LockError, and nothing else. */
export type LockReader = (input: LockInput) => LockResult;

export class LockError extends Error {
  override name = 'LockError';
  // never says what is in the file: it can hold a password
  constructor(
    readonly reason: 'unreadable' | 'unknown-format',
    readonly detail?: string,
    readonly line?: number,
  ) {
    super(reason);
  }
}

export const unreadable = (line?: number): LockError => new LockError('unreadable', undefined, line);

/** git leaves these where two branches changed the same lines. */
function refuseConflict(text: string): void {
  const conflict = /^(?:<{7}|>{7})(?: |\r?$)/m.exec(text);
  if (conflict) throw new LockError('unreadable', 'merge conflict', text.slice(0, conflict.index).split('\n').length);
}

/** Runs a parser and turns its error, which may quote the file, into one that does not. */
function safely<T>(text: string, parse: (text: string) => T): T {
  refuseConflict(text);
  try {
    return parse(text);
  } catch (err) {
    throw unreadable(err instanceof JsonError || err instanceof YamlError ? err.line : undefined);
  }
}

export const readJson = (text: string): Lines => safely(text, parseJsonLines);
export const readYaml = (text: string): Lines[] => safely(text, parseYamlLines);
export const checkText = (text: string): void => refuseConflict(text);

/** One package of a lockfile while it is being read. */
export interface Node {
  name: string;
  version: string;
  line: number;
  /** The person's own code: not listed, and never asked about. */
  own?: true;
  /** Where the lockfile says it itself. */
  dev?: boolean;
  originUnknown?: true;
  notSent?: { reason: NotSentReason; detail?: string };
  /** What it asks for. undefined: something lay cannot find in the file. */
  needs: Array<Node | undefined>;
}

/** Something the project itself asks for. */
export interface Start {
  node: Node | undefined;
  dev: boolean;
}

type Origin = Pick<Node, 'originUnknown' | 'notSent'>;

const fromElsewhere = (detail: string): Origin => ({ notSent: { reason: 'not-from-registry', detail } });
const TARBALL = /\.(?:tgz|tar\.gz|tar)$/i;

/** A path that names an archive. Any other path of the project is a folder: the person's own code. */
export const isArchive = (path: string): boolean => TARBALL.test(path.replace(/[?#].*$/s, '').replace(/::.*$/s, ''));

export const isGit = (address: string): boolean => /^(?:git(?:\+\w+)?:|git@|github:|gitlab:|bitbucket:|gist:|ssh:)/i.test(address) || /^https?:[^?#]*\.git(?:[?#]|$)/i.test(address);

/** Where a package came from, by the address in the lockfile. Nothing of the address but its host is kept. */
export function originOf(address: unknown): Origin {
  if (typeof address !== 'string' || address === '') return { originUnknown: true };
  if (isGit(address)) return fromElsewhere('git');
  if (/^file:/i.test(address)) return fromElsewhere('a file');
  if (/^\.{0,2}[\\/]/.test(address)) return fromElsewhere('a file');
  // yarn 1 with an offline mirror names only the archive
  if (!/^[a-z][a-z0-9+.-]*:/i.test(address)) return { originUnknown: true };
  const host = hostOf(address);
  if (host === undefined) return { notSent: { reason: 'other-registry' } };
  if (isPublicHost(host)) return {};
  const isRegistry = address.replace(/[?#].*$/s, '').includes('/-/') || host === 'npm.pkg.github.com';
  return isRegistry ? { notSent: { reason: 'other-registry', detail: host } } : fromElsewhere('a web address');
}

export const otherRegistry = (): Origin => ({ notSent: { reason: 'other-registry' } });
export const webAddress = (): Origin => fromElsewhere('a web address');

export const ownNames = (nodes: Iterable<Node>): string[] => [...nodes].flatMap((n) => (n.own && n.name !== '' ? [n.name] : []));

const MAX_PARENTS = 20;

/** The packages of a lockfile, each version once, with who asks for it and whether only development does. */
export function toPackages(file: string, nodes: Iterable<Node>, starts: Start[]): InstalledPackage[] {
  const all = [...nodes];
  // everything the project needs when it runs. One thing lay cannot find may need any package
  const used = new Set<Node>();
  let complete = true;
  const open: Array<Node | undefined> = starts.filter((s) => !s.dev).map((s) => s.node);
  while (open.length > 0) {
    const node = open.pop();
    if (!node) complete = false;
    else if (!used.has(node)) {
      used.add(node);
      for (const need of node.needs) open.push(need);
    }
  }
  const wanted = new Set<Node>(starts.flatMap((s) => (s.node ? [s.node] : [])));
  const reached = new Set<Node>(wanted);
  for (const node of reached) for (const need of node.needs) if (need) reached.add(need);

  const parents = new Map<Node, Set<string>>();
  for (const node of all) {
    for (const need of node.needs) {
      if (!need || need === node) continue;
      if (node.own) wanted.add(need);
      else parents.set(need, (parents.get(need) ?? new Set()).add(node.name));
    }
  }

  const merged = new Map<string, InstalledPackage & { asking: Set<string> }>();
  for (const node of all) {
    if (node.own) continue;
    const key = [node.name, node.version, node.notSent?.reason, node.notSent?.detail].join('\0');
    // not reached at all: lay does not know why it is there
    const dev = node.dev ?? (complete && reached.has(node) && !used.has(node));
    const asking = parents.get(node) ?? new Set<string>();
    const before = merged.get(key);
    if (!before) {
      merged.set(key, {
        ecosystem: 'npm',
        name: node.name,
        version: node.version,
        lockfile: file,
        line: node.line,
        dev,
        direct: wanted.has(node),
        parents: [],
        ...(node.originUnknown && { originUnknown: true as const }),
        ...(node.notSent && { notSent: node.notSent }),
        asking: new Set(asking),
      });
      continue;
    }
    before.line = Math.min(before.line, node.line);
    before.dev &&= dev;
    before.direct ||= wanted.has(node);
    if (node.originUnknown) before.originUnknown = true;
    for (const name of asking) before.asking.add(name);
  }
  return [...merged.values()]
    .map(({ asking, ...p }) => ({ ...p, parents: [...asking].sort(compareStrings).slice(0, MAX_PARENTS) }))
    .sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.version, b.version) || a.line - b.line);
}

export const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** The entries of a list of dependencies, whatever stands there. */
export const pairs = (value: unknown): Array<[string, unknown]> => (value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : []);

/** "@s/name@rest" -> its two halves. */
export function splitAt(id: string): [name: string, rest: string | undefined] {
  const at = id.indexOf('@', 1);
  return at < 0 ? [id, undefined] : [id.slice(0, at), id.slice(at + 1)];
}

/** The real name behind "npm:string-width@^4". */
export function aliasOf(range: string): string | undefined {
  return range.startsWith('npm:') ? /^npm:((?:@[^/@]+\/)?[^/@]+)(?:@|$)/.exec(range)?.[1] : undefined;
}
