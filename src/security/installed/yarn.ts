/** yarn.lock: the format of yarn 1, and the YAML of every yarn after it. */
import { isRecord } from '../../system/runtime/util.js';
import { isExactNpm } from '../versions/npm.js';
import {
  type LockInput,
  type LockReader,
  type LockResult,
  type Node,
  type Start,
  LockError,
  aliasOf,
  checkText,
  isArchive,
  isGit,
  originOf,
  otherRegistry,
  ownNames,
  pairs,
  readYaml,
  splitAt,
  text,
  toPackages,
  unreadable,
} from './graph.js';

type Json = Record<string, unknown>;

/** More entries of one name than a project has. Then lay does not go through all of them for each range that is not there. */
const MAX_NAMED = 100;
const NOT_FOUND: Array<Node | undefined> = [undefined];

/** Finds an entry by "name@range", or by the name alone: "resolutions" and patches change the range. */
class Index {
  private readonly exact = new Map<string, Node>();
  private readonly named = new Map<string, Node[]>();

  add(descriptor: string, node: Node): void {
    this.exact.set(descriptor, node);
    const [name] = splitAt(descriptor);
    const named = this.named.get(name);
    if (!named) this.named.set(name, [node]);
    // the descriptors of one entry come after each other
    else if (named.at(-1) !== node) named.push(node);
  }
  has(name: string, range: string): boolean {
    return this.exact.has(`${name}@${range}`) || this.exact.has(`${name}@npm:${range}`);
  }
  /** The same list for everyone who asks for a name in this way: not to be changed. */
  find(name: string, range: string): ReadonlyArray<Node | undefined> {
    const found = this.exact.get(`${name}@${range}`) ?? this.exact.get(`${name}@npm:${range}`);
    if (found) return [found];
    const others = this.named.get(name);
    return others && others.length <= MAX_NAMED ? others : NOT_FOUND;
  }
  hasName(name: string): boolean {
    return this.named.has(name);
  }
}

/** The package a key of "resolutions" is about: "b" of "a/**\/b", "@c/d" of "a/@c/d". */
function lastName(key: string): string {
  const end = key.lastIndexOf('/');
  if (end < 0 || end === key.length - 1) return key;
  const start = key.lastIndexOf('/', end - 1) + 1;
  const scope = key.slice(start, end).indexOf('@');
  return scope >= 0 && start + scope < end - 1 ? key.slice(start + scope) : key.slice(end + 1);
}

/** What a package.json asks for, with development apart. */
function wants(manifest: Json): Array<[name: string, range: string, dev: boolean]> {
  const running = [...pairs(manifest.dependencies), ...pairs(manifest.optionalDependencies)];
  const names = new Set(running.map(([name]) => name));
  return [
    ...running.map(([name, range]): [string, string, boolean] => [name, text(range) ?? '', false]),
    ...pairs(manifest.devDependencies)
      .filter(([name]) => !names.has(name))
      .map(([name, range]): [string, string, boolean] => [name, text(range) ?? '', true]),
  ];
}

/** A line of yarn 1 is words, some in quotes. undefined: it is not. */
function words(line: string): string[] | undefined {
  const out: string[] = [];
  let at = 0;
  while (at < line.length) {
    if (line[at] === ' ') {
      at++;
      continue;
    }
    const word = /"(?:[^"\\]|\\.)*"|[^\s",]+|,/y;
    word.lastIndex = at;
    const m = word.exec(line);
    if (!m) return undefined;
    at += m[0].length;
    if (m[0][0] !== '"') out.push(m[0]);
    else {
      try {
        out.push(JSON.parse(m[0]) as string);
      } catch {
        return undefined;
      }
    }
  }
  return out;
}

interface ClassicEntry {
  descriptors: string[];
  line: number;
  version?: string;
  resolved?: string;
  asks: Array<[name: string, range: string]>;
}

function parseClassic(source: string): ClassicEntry[] {
  const entries: ClassicEntry[] = [];
  let entry: ClassicEntry | undefined;
  let inList = false;
  source.split(/\r\n|\n/).forEach((raw, i) => {
    const line = raw.trimEnd();
    if (line === '' || line.trimStart().startsWith('#')) return;
    const broken = (): LockError => unreadable(i + 1);
    const depth = line.length - line.trimStart().length;
    if (depth === 0) {
      const all = line.endsWith(':') ? words(line.slice(0, -1)) : undefined;
      const descriptors = all?.filter((w) => w !== ',');
      if (!descriptors?.length) throw broken();
      entry = { descriptors, line: i + 1, asks: [] };
      entries.push(entry);
      inList = false;
    } else if (depth === 2 && entry) {
      inList = line.endsWith('ependencies:');
      if (inList || line.endsWith(':')) return;
      const all = words(line);
      if (all?.length !== 2) throw broken();
      if (all[0] === 'version') entry.version = all[1];
      if (all[0] === 'resolved') entry.resolved = all[1];
    } else if (depth === 4 && entry) {
      const all = words(line);
      if (all?.length !== 2) throw broken();
      if (inList) entry.asks.push([all[0], all[1]]);
    } else throw broken();
  });
  return entries;
}

function readClassic({ file, text: source, manifests }: LockInput): LockResult {
  const entries = parseClassic(source);
  const index = new Index();
  const nodes = entries.map((entry): Node => {
    const [name, range = ''] = splitAt(entry.descriptors[0]);
    const version = entry.version ?? '';
    const isPath = /^(?:file|link|portal):/i.test(range) || /^(?:\.{0,2}|[a-z]:)[\\/]/i.test(range);
    // "vendor/x.tgz" too: only an address can be an archive that is not here
    const isLocalArchive = isArchive(range) && !/^https?:/i.test(range) && !isGit(range);
    const node: Node = {
      name: aliasOf(range) ?? name,
      version: isExactNpm(version) ? version : '',
      line: entry.line,
      needs: [],
      ...(isLocalArchive ? originOf('file:') : isPath ? { own: true as const } : originOf(entry.resolved ?? (isGit(range) ? range : undefined))),
    };
    for (const descriptor of entry.descriptors) index.add(descriptor, node);
    return node;
  });
  entries.forEach((entry, i) => (nodes[i].needs = entry.asks.flatMap(([name, range]) => index.find(name, range))));

  // the file does not name the workspaces: one belongs to it when everything it asks for is there
  const own = new Set([...manifests.values()].flatMap((m) => text(m.name) ?? []));
  const replaced = new Set(pairs(manifests.get('')?.resolutions).map(([key]) => lastName(key)));
  const holds = (manifest: Json): boolean => wants(manifest).every(([name, range]) => index.has(name, range) || own.has(name) || (replaced.has(name) && index.hasName(name)));
  const covers = new Set([...manifests].filter(([folder, manifest]) => folder === '' || holds(manifest)).map(([folder]) => folder));
  const starts: Start[] = [];
  for (const folder of covers) {
    for (const [name, range, dev] of wants(manifests.get(folder)!)) {
      if (own.has(name) && !index.has(name, range)) continue;
      starts.push(...index.find(name, range).map((node) => ({ node, dev })));
    }
  }
  return { format: 'yarn 1', packages: toPackages(file, nodes, starts), own: ownNames(nodes), covers, holds: (_folder, name) => index.hasName(name) || own.has(name) };
}

/** A patch can be of a package that is patched already. Nobody goes further than a few times. */
const MAX_PATCHES = 5;

/** What a "resolution" stands for: "a@npm:1.0.0", "ts@patch:ts@npm%3A5.0.0#...", "own@workspace:packages/own". */
function describe(resolution: string, version: string, patches = 0): Omit<Node, 'line' | 'needs'> {
  const [name, reference = ''] = splitAt(resolution);
  if (reference.startsWith('patch:')) {
    if (patches === MAX_PATCHES) return { name, version, ...otherRegistry() };
    const inner = reference.slice(6).replace(/#.*$/s, '');
    let under: string;
    try {
      under = decodeURIComponent(inner);
    } catch {
      return { name, version, ...otherRegistry() };
    }
    return under.startsWith('patch:') || !under.includes('@') ? { name, version, originUnknown: true } : describe(under, version, patches + 1);
  }
  const [plain, ...bindings] = reference.split('::');
  if (plain.startsWith('npm:')) {
    const exact = plain.slice(4);
    const address = /(?:^|&)__archiveUrl=([^&]*)/.exec(bindings.join('&'))?.[1];
    if (address === undefined) return { name, version: isExactNpm(exact) ? exact : version, originUnknown: true };
    let url = '';
    try {
      url = decodeURIComponent(address);
    } catch {
      // an address lay cannot read is not the public registry
    }
    const from = originOf(url);
    return { name, version: isExactNpm(exact) ? exact : version, ...(from.originUnknown ? otherRegistry() : from) };
  }
  if (/^(?:workspace|link|portal):/.test(plain) || (/^file:/.test(plain) && !isArchive(plain))) return { name, version, own: true };
  return { name, version, ...originOf(plain) };
}

function readModern({ file, text: source, manifests }: LockInput): LockResult {
  const [document] = readYaml(source);
  if (!document || !isRecord(document.value)) throw unreadable();
  const { value, lineOf } = document;
  const metadata = value.__metadata;
  const format = isRecord(metadata) ? text(metadata.version) : undefined;
  if (format === undefined || !/^(?:[4-9]|10)$/.test(format)) throw new LockError('unknown-format', format !== undefined && /^\d{1,5}$/.test(format) ? format : undefined);

  const index = new Index();
  const nodes: Array<[Node, Json]> = [];
  const workspaces: Array<[folder: string, entry: Json]> = [];
  for (const [key, entry] of Object.entries(value)) {
    if (key === '__metadata') continue;
    const resolution = isRecord(entry) ? text(entry.resolution) : undefined;
    if (!isRecord(entry) || resolution === undefined) throw unreadable();
    const version = text(entry.version) ?? '';
    const node: Node = { ...describe(resolution, isExactNpm(version) ? version : ''), line: lineOf(entry), needs: [] };
    if (entry.linkType === 'soft') node.own = true;
    for (const descriptor of key.split(',')) index.add(descriptor.trim(), node);
    nodes.push([node, entry]);
    const folder = splitAt(resolution)[1]?.match(/^workspace:(.*)$/s)?.[1];
    if (folder !== undefined) workspaces.push([folder === '.' ? '' : folder, entry]);
  }
  const find = (list: unknown): Array<[string, ReadonlyArray<Node | undefined>]> => pairs(list).map(([name, range]) => [name, index.find(name, text(range) ?? '')]);
  // a workspace lists what only development needs with the rest: its package.json tells them apart
  const isWorkspace = new Set(workspaces.map(([, entry]) => entry));
  const root = workspaces.find(([folder]) => folder === '')?.[1];
  for (const [node, entry] of nodes) {
    if (isWorkspace.has(entry)) continue;
    // what has to stand beside it is needed as much as it is, and may be missing
    const peers = find(entry.peerDependencies).flatMap(([, found]) => found.filter((n) => n !== undefined));
    node.needs = [...find(entry.dependencies).flatMap(([, found]) => found), ...peers];
  }
  const starts: Start[] = [];
  const covers = new Map<string, Set<string>>();
  for (const [folder, entry] of workspaces) {
    const held = new Set<string>();
    covers.set(folder, held);
    const dev = new Set(wants(manifests.get(folder) ?? {}).flatMap(([name, , only]) => (only ? [name] : [])));
    for (const [name, found] of find(entry.dependencies)) {
      if (index.hasName(name)) held.add(name);
      starts.push(...found.map((node) => ({ node, dev: dev.has(name) })));
    }
  }
  return { format: `yarn ${format}`, packages: toPackages(file, nodes.map(([node]) => node), starts), own: ownNames(nodes.flatMap(([node, entry]) => (entry === root ? [] : [node]))), covers: new Set(covers.keys()), holds: (folder, name) => covers.get(folder)?.has(name) === true };
}

export const readYarnLock: LockReader = (input) => {
  checkText(input.text);
  if (/^__metadata:/m.test(input.text)) return readModern(input);
  const version = /^# yarn lockfile v(\d{1,5})\s*$/m.exec(input.text)?.[1];
  if (version !== '1') throw new LockError('unknown-format', version);
  return readClassic(input);
};
