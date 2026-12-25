/** pnpm-lock.yaml, formats 6 and 9. */
import { isRecord } from '../../system/runtime/util.js';
import { isExactNpm } from '../versions/npm.js';
import { type LockReader, type Node, type Start, LockError, isArchive, isGit, originOf, otherRegistry, ownNames, pairs, readYaml, splitAt, text, toPackages, unreadable, webAddress } from './graph.js';

type Json = Record<string, unknown>;

/** "a@1.0.0(r@18.0.0)" -> "a@1.0.0": which packages stand beside it does not change what it is. */
const withoutPeers = (key: string): string => key.replace(/\(.*$/s, '');

/** What a key of "packages" stands for. Format 6 writes "/" in front of what comes from a registry. */
function describe(key: string, entry: Json): Omit<Node, 'line' | 'needs'> {
  const plain = withoutPeers(key).replace(/^\//, '');
  const [first, rest] = splitAt(plain);
  // "file:x.tgz" and "github.com/acme/g/abc" of format 6 have their name inside
  const given = text(entry.name);
  const name = given ?? first;
  const ref = given === undefined ? (rest ?? '') : (rest ?? plain);
  const resolution = isRecord(entry.resolution) ? entry.resolution : {};
  const tarball = text(resolution.tarball);
  const written = isExactNpm(ref) ? ref : (text(entry.version) ?? '');
  const it = { name, version: isExactNpm(written) ? written : '' };
  if (resolution.type === 'directory' || (/^(?:file|link):/i.test(ref) && !isArchive(ref))) return { ...it, own: true };
  if (resolution.type === 'git' || isGit(ref)) return { ...it, ...originOf('git:') };
  if (tarball !== undefined) return { ...it, ...originOf(tarball) };
  if (isExactNpm(ref)) return { ...it, originUnknown: true };
  if (/^file:/i.test(ref)) return { ...it, ...originOf(ref) };
  // "p@work:1.0.0" comes from the registry this project calls "work"
  const named = /^([a-z][\w.-]*):(.*)$/i.exec(ref);
  if (named && isExactNpm(named[2])) return { ...it, version: named[2], ...(named[1] === 'runtime' ? webAddress() : otherRegistry()) };
  return { ...it, ...webAddress() };
}

export const readPnpmLock: LockReader = ({ file, text: source }) => {
  const documents = readYaml(source);
  if (documents.length === 0) throw unreadable();
  const nodes = new Map<string, Node>();
  const linked: string[] = [];
  const starts: Start[] = [];
  /** Folder -> what its package.json gets from here. */
  const covers = new Map<string, Set<string>>();
  let format = '';
  for (const { value, lineOf } of documents) {
    if (!isRecord(value)) throw unreadable();
    const version = text(value.lockfileVersion);
    if (version === undefined || !/^[69]\.\d+$/.test(version)) throw new LockError('unknown-format', version !== undefined && /^[\d.]{1,10}$/.test(version) ? version : undefined);
    format = `pnpm ${version}`;

    const own = new Map<string, Node>();
    const entries = new Map<string, Json>();
    for (const [key, entry] of pairs(value.packages)) {
      if (!isRecord(entry)) throw unreadable();
      entries.set(key, entry);
      own.set(key, { ...describe(key, entry), line: lineOf(entry), needs: [] });
    }
    // format 9 keeps what a package asks for apart, once for each set of peers
    const snapshots = pairs(value.snapshots);
    const asks: Array<[Node, unknown[]]> = [];
    for (const [key, snapshot] of snapshots) {
      const base = own.get(withoutPeers(key));
      if (!base) continue;
      const node = key === withoutPeers(key) ? base : { ...base, needs: [] };
      own.set(key, node);
      if (isRecord(snapshot)) asks.push([node, [snapshot.dependencies, snapshot.optionalDependencies]]);
    }
    if (snapshots.length === 0) for (const [key, entry] of entries) asks.push([own.get(key)!, [entry.dependencies, entry.optionalDependencies]]);

    /** What a dependency leads to: a list, empty for the person's own code. */
    const find = (name: string, ref: unknown): Array<Node | undefined> => {
      const to = typeof ref === 'string' ? ref : isRecord(ref) ? text(ref.version) : undefined;
      if (to === undefined) return [undefined];
      if (/^link:/i.test(to)) {
        linked.push(name);
        return [];
      }
      return [own.get(`${name}@${to}`) ?? own.get(to) ?? own.get(`/${name}@${to}`) ?? own.get(`/${to}`)];
    };
    for (const [node, lists] of asks) node.needs = lists.flatMap((list) => pairs(list).flatMap(([name, ref]) => find(name, ref)));

    const importers: Array<[string, unknown]> = isRecord(value.importers) ? pairs(value.importers) : [['.', value]];
    for (const [folder, importer] of importers) {
      const key = folder === '.' ? '' : folder;
      const held = covers.get(key) ?? new Set();
      covers.set(key, held);
      if (!isRecord(importer)) continue;
      for (const [kind, list] of pairs(importer)) {
        if (!/^(?:\w+D|d)ependencies$/.test(kind)) continue;
        for (const [name, ref] of pairs(list)) {
          const nodes = find(name, ref);
          if (!nodes.includes(undefined)) held.add(name);
          starts.push(...nodes.map((node) => ({ node, dev: kind === 'devDependencies' })));
        }
      }
    }
    for (const [key, node] of own) nodes.set(`${nodes.size} ${key}`, node);
  }
  return { format, packages: toPackages(file, new Set(nodes.values()), starts), own: [...ownNames(nodes.values()), ...linked], covers: new Set(covers.keys()), holds: (folder, name) => covers.get(folder)?.has(name) === true };
};
