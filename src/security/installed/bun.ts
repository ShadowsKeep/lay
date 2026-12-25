/** bun.lock, versions 0 to 3. */
import { isRecord } from '../../system/runtime/util.js';
import { isExactNpm } from '../versions/npm.js';
import { type LockReader, type Node, type Start, LockError, isArchive, isGit, originOf, otherRegistry, ownNames, pairs, readJson, splitAt, text, toPackages, unreadable, webAddress } from './graph.js';
import { hostOf, isPublicHost } from './registries.js';

/** "a/@s/b/c" -> a, @s/b, c: a package below others has a version of its own. */
function pathOf(key: string): string[] {
  const parts = key.split('/');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) out.push(parts[i].startsWith('@') && i + 1 < parts.length ? `${parts[i]}/${parts[++i]}` : parts[i]);
  return out;
}

function describe(entry: unknown[]): Omit<Node, 'line' | 'needs'> {
  const id = text(entry[0]);
  if (id === undefined) throw unreadable();
  const [name, ref = ''] = splitAt(id);
  if (isExactNpm(ref)) {
    // bun leaves the address empty for the public registry, and writes any other
    const address = text(entry[1]) ?? '';
    const host = address === '' ? undefined : hostOf(address);
    if (address === '' || (host !== undefined && isPublicHost(host))) return { name, version: ref };
    return { name, version: ref, ...(host === undefined ? otherRegistry() : { notSent: { reason: 'other-registry' as const, detail: host } }) };
  }
  if (isGit(ref)) return { name, version: '', ...originOf(ref) };
  if (/^https?:/i.test(ref)) return { name, version: '', ...webAddress() };
  if (isArchive(ref)) return { name, version: '', ...originOf('file:') };
  if (/^(?:workspace|root|link|file):|^\.{0,2}[\\/]/i.test(ref)) return { name, version: '', own: true };
  return { name, version: ref };
}

export const readBunLock: LockReader = ({ file, text: source }) => {
  const { value, lineOf } = readJson(source);
  if (!isRecord(value)) throw unreadable();
  const { lockfileVersion: version, workspaces, packages } = value;
  if (typeof version !== 'number' || ![0, 1, 2, 3].includes(version)) throw new LockError('unknown-format', typeof version === 'number' ? String(version) : undefined);
  if ((packages !== undefined && !isRecord(packages)) || !isRecord(workspaces)) throw unreadable();

  const nodes = new Map<string, Node>();
  const entries: Array<[string[], Node, unknown[]]> = [];
  for (const [key, entry] of pairs(packages)) {
    if (!Array.isArray(entry)) throw unreadable();
    const node: Node = { ...describe(entry as unknown[]), line: lineOf(entry), needs: [] };
    nodes.set(key, node);
    entries.push([pathOf(key), node, entry as unknown[]]);
  }
  const find = (path: string[], name: string): Node | undefined => {
    for (let depth = path.length; depth >= 0; depth--) {
      const found = nodes.get([...path.slice(0, depth), name].join('/'));
      if (found) return found;
    }
    return undefined;
  };
  for (const [path, node, entry] of entries) {
    const info = entry.slice(1).find(isRecord);
    if (!info || node.own) continue;
    // what has to stand beside it is needed as much as it is, and may be missing
    const peers = pairs(info.peerDependencies).flatMap(([name]) => find(path, name) ?? []);
    node.needs = [...[...pairs(info.dependencies), ...pairs(info.optionalDependencies)].map(([name]) => find(path, name)), ...peers];
  }
  const starts: Start[] = [];
  const covers = new Map<string, Set<string>>();
  for (const [folder, workspace] of pairs(workspaces)) {
    if (!isRecord(workspace)) throw unreadable();
    const path = text(workspace.name) === undefined ? [] : [text(workspace.name)!];
    const held = new Set<string>();
    covers.set(folder, held);
    for (const kind of ['dependencies', 'optionalDependencies', 'devDependencies'] as const) {
      for (const [name] of pairs(workspace[kind])) {
        const node = find(path, name);
        if (node) held.add(name);
        starts.push({ node, dev: kind === 'devDependencies' });
      }
    }
  }
  return { format: `bun ${version}`, packages: toPackages(file, nodes.values(), starts), own: ownNames(nodes.values()), covers: new Set(covers.keys()), holds: (folder, name) => covers.get(folder)?.has(name) === true };
};
