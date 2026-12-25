/** package-lock.json and npm-shrinkwrap.json, versions 1 to 3. */
import { isRecord } from '../../system/runtime/util.js';
import { isExactNpm } from '../versions/npm.js';
import { type LockReader, type Node, type Start, LockError, aliasOf, isArchive, originOf, ownNames, pairs, readJson, splitAt, text, toPackages, unreadable } from './graph.js';
import type { Lines } from './json.js';

type Json = Record<string, unknown>;

const MODULES = 'node_modules/';

/** An installed package's entry has "node_modules/" in its key. Any other key is a folder of the person's own. */
const installedName = (key: string): string | undefined => {
  const i = key.lastIndexOf(MODULES);
  return i === 0 || key[i - 1] === '/' ? key.slice(i + MODULES.length) : undefined;
};

/** What Node.js finds for `name` in a folder: the nearest node_modules on the way up. */
function nearest<T>(has: Map<string, T>, from: string, name: string): T | undefined {
  for (let folder = from; ; folder = folder.slice(0, Math.max(0, folder.lastIndexOf('/')))) {
    const found = has.get(`${folder && `${folder}/`}${MODULES}${name}`);
    if (found !== undefined || folder === '') return found;
  }
}

const names = (...lists: unknown[]): string[] => lists.flatMap((list) => pairs(list).map(([name]) => name));

type Read = Pick<ReturnType<LockReader>, 'packages' | 'own' | 'holds'>;

function readPackages(file: string, packages: Json, { lineOf }: Lines): Read {
  const nodes = new Map<string, Node>();
  const entries = new Map<string, Json>();
  const links = new Map<string, string>();
  for (const [key, entry] of Object.entries(packages)) {
    if (!isRecord(entry)) throw unreadable();
    const name = installedName(key);
    const target = text(entry.resolved);
    if (name !== undefined && entry.link === true && target !== undefined) links.set(key, target);
    entries.set(key, entry);
    const version = text(entry.version) ?? '';
    nodes.set(key, {
      name: text(entry.name) ?? name ?? '',
      version: isExactNpm(version) ? version : '',
      line: lineOf(entry),
      needs: [],
      // npm marks what only development needs, and "devOptional" is more than that
      dev: entry.dev === true,
      ...(name === undefined || entry.link === true ? { own: true as const } : originOf(entry.resolved)),
    });
  }
  for (const [key, target] of links) {
    const own = nodes.get(target);
    if (own) nodes.set(key, own);
  }
  const starts: Start[] = [];
  for (const [key, entry] of entries) {
    if (links.has(key)) continue;
    const node = nodes.get(key)!;
    const find = (name: string): Node[] => {
      const found = nearest(nodes, key, name);
      return found ? [found] : [];
    };
    const needs = names(entry.dependencies, entry.optionalDependencies, entry.peerDependencies).flatMap(find);
    node.needs = needs;
    if (node.own) starts.push(...needs.map((n) => ({ node: n, dev: false })), ...names(entry.devDependencies).flatMap(find).map((n) => ({ node: n, dev: true })));
  }
  // a link has the name, and the folder it leads to has one only when that is another one. "" is the project itself
  const own = [...[...links.keys()].flatMap((key) => installedName(key) ?? []), ...ownNames([...nodes].flatMap(([key, node]) => (key === '' ? [] : [node])))];
  return { packages: toPackages(file, new Set(nodes.values()), starts), own, holds: (folder, name) => nearest(nodes, folder, name) !== undefined };
}

/** Version 1 holds the packages inside one another. */
function readTree(file: string, tree: Json, { lineOf }: Lines, manifest: Json | undefined): Read {
  const nodes = new Map<string, Node>();
  const asks: Array<[key: string, names: string[]]> = [];
  const visit = (list: Json, folder: string): void => {
    for (const [name, entry] of Object.entries(list)) {
      if (!isRecord(entry)) throw unreadable();
      const key = `${folder && `${folder}/`}${MODULES}${name}`;
      const given = text(entry.version) ?? '';
      const alias = aliasOf(given);
      const version = alias === undefined ? given : (splitAt(given.slice(4))[1] ?? '');
      const exact = isExactNpm(version);
      nodes.set(key, {
        name: alias ?? name,
        version: exact ? version : '',
        line: lineOf(entry),
        needs: [],
        dev: entry.dev === true,
        ...(/^file:/i.test(given) && !isArchive(given) ? { own: true as const } : originOf(exact ? entry.resolved : given)),
      });
      asks.push([key, names(entry.requires)]);
      if (isRecord(entry.dependencies)) visit(entry.dependencies, key);
    }
  };
  visit(tree, '');
  const find = (folder: string, name: string): Node[] => {
    const found = nearest(nodes, folder, name);
    return found ? [found] : [];
  };
  for (const [key, wanted] of asks) nodes.get(key)!.needs = wanted.flatMap((name) => find(key, name));
  const starts = names(manifest?.dependencies, manifest?.optionalDependencies, manifest?.devDependencies).flatMap((name) => find('', name).map((node) => ({ node, dev: false })));
  return { packages: toPackages(file, nodes.values(), starts), own: ownNames(nodes.values()), holds: (_folder, name) => nodes.has(`${MODULES}${name}`) };
}

export const readNpmLock: LockReader = ({ file, text: source, manifests }) => {
  const read = readJson(source);
  if (!isRecord(read.value)) throw unreadable();
  const { lockfileVersion: version, packages, dependencies } = read.value;
  if (version !== 1 && version !== 2 && version !== 3) throw new LockError('unknown-format', typeof version === 'number' ? String(version) : undefined);
  const format = `npm ${version}`;
  if (version === 1) {
    // a project without a package has no such list
    if (dependencies !== undefined && !isRecord(dependencies)) throw unreadable();
    return { format, ...readTree(file, dependencies ?? {}, read, manifests.get('')), covers: new Set(['']) };
  }
  if (!isRecord(packages)) throw unreadable();
  const covers = new Set(Object.keys(packages).filter((key) => installedName(key) === undefined));
  return { format, ...readPackages(file, packages, read), covers };
};
