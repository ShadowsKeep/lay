/**
 * Read-only indexes over a System model for matching: scopes, reporter / destination / endpoint / screen /
 * function resolution. Every resolver returns one answer, "ambiguous", or nothing; it never picks.
 */
import { compareStrings } from '../model/types.js';
import type { SystemLink, SystemModel, SystemNode } from '../system/types.js';
import { normalizeHost, normalizePath } from './normalize.js';
import { compareMatches, matchPath, matchTemplate, parsePattern, pathSegments, type PatternMatch, type PatternSegment } from './patterns.js';
import { hostMatches } from './sources/ingest.js';
import { CALLER_HOSTS, type CallerId, type LiveConfig, type ServiceMapping } from './types.js';

export type Resolution = { id: string; ambiguous?: undefined } | { id?: undefined; ambiguous: string[] };

const REPORTER_KINDS: ReadonlySet<string> = new Set(['service', 'app', 'system', 'datastore', 'queue']);
const HOST_KINDS: ReadonlySet<string> = new Set(['service', 'datastore', 'queue']);
const DEFAULT_SERVED_PREFIXES: Readonly<Record<string, string>> = { twenty: '/s' };
/** The twenty pack's runtime node (RUNTIME_ID there; repeated so that this file does not load the pack). */
const TWENTY_RUNTIME_NODE = 'twenty:system:runtime';

export function attrString(node: SystemNode, key: string): string | undefined {
  const value = node.attrs?.[key];
  return typeof value === 'string' && value ? value : undefined;
}

export function attrList(node: SystemNode, key: string): string[] {
  const value = node.attrs?.[key];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : typeof value === 'string' && value ? [value] : [];
}

export function isLoopbackHost(host: string): boolean {
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host === '10.0.2.2' ||
    host === 'host.docker.internal' ||
    /^127(\.\d{1,3}){3}$/.test(host)
  );
}

const HOLDS_NO_CODE: ReadonlySet<string> = new Set(['external', 'datastore', 'queue', 'scheduler', 'object', 'library', 'config']);
/** Deployment-level nodes are not inside a package just because their declaring file is. */
const NOT_CONTAINED_BY_FILE: ReadonlySet<string> = new Set(['system', 'service', 'datastore', 'queue', 'external', 'scheduler', 'config']);

/**
 * The folder whose code a node stands for ("" = root): "code:app:<dir>", a node anchored on a package or
 * chunk (a compose service built from a folder), or one declared by a package.json. Same rule as the user
 * map's containment, so live and static assertions mean the same thing.
 */
export function packageDirOf(node: SystemNode): string | undefined {
  if (node.id.startsWith('code:app:')) {
    const dir = node.id.slice('code:app:'.length);
    return dir === '.' ? '' : dir;
  }
  if (HOLDS_NO_CODE.has(node.kind)) return undefined;
  const anchor = /^(?:package|chunk):(.+)$/.exec(node.entity ?? '');
  if (anchor) return anchor[1] === '.' ? '' : anchor[1];
  const file = node.file;
  if (file === 'package.json') return '';
  return file?.endsWith('/package.json') ? file.slice(0, -'/package.json'.length) : undefined;
}

const under = (file: string, dir: string): boolean => dir === '' || file.startsWith(`${dir}/`);

/** A compose node from a variant file (docker-compose.dev.yml) rather than a folder's base project. */
function isComposeVariant(node: SystemNode): boolean {
  const match = /^compose:([a-z]+):(.*)$/.exec(node.id);
  if (!match) return false;
  const [, kind, key] = match;
  const prefix = kind === 'system' ? key! : key!.slice(0, Math.max(0, key!.lastIndexOf('/')));
  return /\.ya?ml$/i.test(prefix);
}

function preferBase(nodes: SystemNode[]): SystemNode[] {
  const base = nodes.filter((n) => !isComposeVariant(n));
  return base.length ? base : nodes;
}

function resolved(nodes: SystemNode[]): Resolution | undefined {
  if (!nodes.length) return undefined;
  if (nodes.length === 1) return { id: nodes[0]!.id };
  return { ambiguous: nodes.map((n) => n.id).sort(compareStrings) };
}

/** Host ports a compose "ports" entry publishes ("127.0.0.1:5432:5432" -> 5432; "3000" publishes none). */
export function publishedPorts(spec: string): number[] {
  const parts = spec.split('/')[0]!.split(':');
  if (parts.length < 2) return [];
  const [from, to] = parts[parts.length - 2]!.split('-').map(Number);
  if (!Number.isInteger(from)) return [];
  const out = [from!];
  for (let port = from! + 1; to !== undefined && port <= to && out.length < 100; port++) out.push(port);
  return out;
}

export interface Endpoint {
  id: string;
  /** Uppercase methods, undefined = any. */
  methods?: string[];
  pattern: string;
  segments: PatternSegment[];
  /** False when normalization would rewrite a declared literal, so its traffic may not match. */
  survivesNormalization: boolean;
}

export interface Screen {
  id: string;
  segments: PatternSegment[];
}

export type EndpointResult = { id: string } | { ambiguous: string[] } | undefined;

export class SystemGraph {
  readonly nodes = new Map<string, SystemNode>();
  /** Static links by end, map links excluded. */
  readonly linksTo = new Map<string, SystemLink[]>();
  readonly linksFrom = new Map<string, SystemLink[]>();
  readonly endpoints: Endpoint[] = [];
  readonly endpointsById = new Map<string, Endpoint>();
  readonly screens: Screen[] = [];
  readonly functions: SystemNode[] = [];
  readonly externals: Array<{ node: SystemNode; hosts: string[]; port?: number }> = [];
  readonly config: LiveConfig;
  private readonly children = new Map<string, string[]>();
  private readonly byName = new Map<string, SystemNode[]>();
  private readonly packages: Array<{ id: string; dir: string }> = [];
  private readonly scopes = new Map<string, Set<string>>();
  private readonly ownScopes = new Map<string, Set<string>>();
  private readonly servedSets = new Map<string, Set<string>>();
  private readonly reporters = new Map<string, Resolution | undefined>();
  private servesByNode: Map<string, string[]> | undefined;

  constructor(system: SystemModel, config: LiveConfig = {}) {
    this.config = config;
    const nodes = [...system.nodes].sort((a, b) => compareStrings(a.id, b.id));
    const prefixes: Record<string, string> = { ...DEFAULT_SERVED_PREFIXES, ...config.servedPrefixes };
    for (const node of nodes) {
      this.nodes.set(node.id, node);
      if (node.parent) push(this.children, node.parent, node.id);
      push(this.byName, node.name.toLowerCase(), node);
      const dir = packageDirOf(node);
      if (dir !== undefined) this.packages.push({ id: node.id, dir });
      if (node.kind === 'function') this.functions.push(node);
      else if (node.kind === 'external') {
        const hosts = attrList(node, 'host')
          .map((h) => (h.startsWith('*.') ? h.toLowerCase() : normalizeHost(h)))
          .filter(Boolean);
        // A local server is named "localhost:7000" while attrs.host keeps the bare host: the port still counts.
        const at = /^(.+):(\d{1,5})$/.exec(node.name);
        const port = at && hosts.includes(normalizeHost(at[1]!)) ? Number(at[2]) : undefined;
        this.externals.push({ node, hosts, ...(port !== undefined ? { port } : {}) });
      } else if (node.kind === 'endpoint') this.addEndpoint(node, prefixes);
      else if (node.kind === 'screen') {
        const at = node.id.indexOf(':screen:');
        const pattern = attrString(node, 'route') ?? attrString(node, 'path') ?? (at >= 0 ? node.id.slice(at + ':screen:'.length) : undefined);
        if (pattern !== undefined) {
          // Route groups "(tabs)" never appear in a URL.
          const segments = parsePattern(pathSegments(pattern).filter((s) => !/^\(.*\)$/.test(s)).join('/'));
          this.screens.push({ id: node.id, segments });
        }
      }
    }
    for (const link of [...system.links].sort((a, b) => compareStrings(a.id, b.id))) {
      if (link.pack === 'map') continue;
      push(this.linksTo, link.to, link);
      push(this.linksFrom, link.from, link);
    }
  }

  private addEndpoint(node: SystemNode, prefixes: Record<string, string>): void {
    const served = attrString(node, 'servedPath');
    const declared = attrString(node, 'path');
    const prefix = prefixes[node.pack];
    const pattern = served ?? (declared === undefined ? undefined : prefix ? `${prefix.replace(/\/+$/, '')}/${declared.replace(/^\/+/, '')}` : declared);
    if (pattern === undefined) return;
    const segments = parsePattern(pattern);
    const probe =
      '/' +
      segments
        .map((s) => (s.type === 'literal' ? s.value : `:id${s.value}`))
        .join('/');
    const endpoint: Endpoint = { id: node.id, pattern, segments, survivesNormalization: normalizePath(probe) === probe };
    const method = attrString(node, 'method')?.toUpperCase();
    if (method && !['*', 'ANY', 'ALL'].includes(method)) endpoint.methods = method.split(/[\s,|]+/).filter(Boolean);
    this.endpoints.push(endpoint);
    this.endpointsById.set(node.id, endpoint);
  }

  private descendants(id: string, into: Set<string>): void {
    if (into.has(id)) return;
    into.add(id);
    for (const child of this.children.get(id) ?? []) this.descendants(child, into);
  }

  /** The node, its descendants and, for a package, everything declared in its directory. */
  scope(id: string): Set<string> {
    let set = this.scopes.get(id);
    if (set) return set;
    set = new Set<string>();
    this.descendants(id, set);
    const node = this.nodes.get(id);
    const dir = node ? packageDirOf(node) : undefined;
    if (dir !== undefined) {
      for (const other of this.nodes.values()) {
        if (other.file && !NOT_CONTAINED_BY_FILE.has(other.kind) && under(other.file, dir)) this.descendants(other.id, set);
      }
    }
    this.scopes.set(id, set);
    return set;
  }

  /**
   * Scope used to prove SILENCE: a package's code does not include the packages nested inside it, so a
   * process of the root package must not vouch for every app of a monorepo.
   */
  ownScope(id: string): Set<string> {
    let set = this.ownScopes.get(id);
    if (set) return set;
    const node = this.nodes.get(id);
    const dir = node ? packageDirOf(node) : undefined;
    set = new Set(this.scope(id));
    if (dir !== undefined) {
      const nested = this.packages.filter((p) => p.dir !== dir && under(`${p.dir}/`, dir));
      for (const member of set) {
        const file = this.nodes.get(member)?.file;
        if (member !== id && file && nested.some((p) => under(file, p.dir))) set.delete(member);
      }
    }
    this.ownScopes.set(id, set);
    return set;
  }

  /** `serves` patterns of the process mapped to a node (config, else the twenty-server default). */
  private servesOf(id: string): string[] {
    if (!this.servesByNode) {
      this.servesByNode = new Map();
      for (const mapping of Object.values(this.config.services ?? {})) {
        if (typeof mapping === 'string' || !mapping.serves) continue;
        const target = this.resolveRef((mapping as ServiceMapping).node);
        if (target?.id) this.servesByNode.set(target.id, [...(this.servesByNode.get(target.id) ?? []), ...mapping.serves]);
      }
    }
    return this.servesByNode.get(id) ?? (this.nodes.get(id)?.name === 'twenty-server' ? ['twenty:*'] : []);
  }

  private withServed(id: string, base: Set<string>): Set<string> {
    const patterns = this.servesOf(id);
    if (!patterns.length) return base;
    const set = new Set(base);
    for (const endpoint of this.endpoints) {
      if (patterns.some((p) => (p.endsWith('*') ? endpoint.id.startsWith(p.slice(0, -1)) : endpoint.id === p))) set.add(endpoint.id);
    }
    return set;
  }

  /** Scope plus the endpoints this process also serves (inbound only). */
  served(id: string): Set<string> {
    let set = this.servedSets.get(id);
    if (!set) this.servedSets.set(id, (set = this.withServed(id, this.scope(id))));
    return set;
  }

  ownServed(id: string): Set<string> {
    return this.withServed(id, this.ownScope(id));
  }

  private named(name: string, kinds?: ReadonlySet<string>): SystemNode[] {
    const list = this.byName.get(name.toLowerCase()) ?? [];
    return preferBase(kinds ? list.filter((n) => kinds.has(n.kind)) : list);
  }

  /** Same-named candidates where one contains the rest are one thing. */
  private outermost(result: Resolution | undefined): Resolution | undefined {
    if (!result?.ambiguous) return result;
    const holder = result.ambiguous.find((id) => result.ambiguous.every((other) => this.scope(id).has(other)));
    return holder ? { id: holder } : result;
  }

  /** A node id or node name from the config. */
  resolveRef(ref: string): Resolution | undefined {
    return this.nodes.has(ref) ? { id: ref } : this.outermost(resolved(this.named(ref)));
  }

  /** Reporter identity (source.service) -> node. */
  resolveReporter(service: string): Resolution | undefined {
    if (this.reporters.has(service)) return this.reporters.get(service);
    const result = this.lookupReporter(service);
    this.reporters.set(service, result);
    return result;
  }

  private lookupReporter(service: string): Resolution | undefined {
    // Traefik names carry "@provider".
    const bare = service.replace(/(?<=.)@[\w-]+$/, '');
    for (const name of new Set([service, bare])) {
      // Own keys only: a reporter may call itself "constructor" or "__proto__".
      const services = this.config.services;
      const mapping = services && Object.hasOwn(services, name) ? services[name] : undefined;
      if (mapping !== undefined) {
        const hit = this.resolveRef(typeof mapping === 'string' ? mapping : mapping.node);
        if (hit) return hit;
      }
    }
    for (const name of new Set([service, bare])) {
      if (this.nodes.has(name)) return { id: name };
      // "twenty" is what the Twenty adapter calls runs that no app owns. It stays the pack's runtime node
      // when a compose project or service goes by the same name (Twenty's own compose file does).
      if (name === 'twenty' && this.nodes.has(TWENTY_RUNTIME_NODE)) return { id: TWENTY_RUNTIME_NODE };
      const hit = this.outermost(resolved(this.named(name, REPORTER_KINDS)));
      if (hit) return hit;
    }
    const named = [...this.nodes.values()].filter((n) => (attrString(n, 'packageName') ?? attrString(n, 'package')) === service);
    // an app before the container that is built from it
    const apps = named.filter((n) => !HOST_KINDS.has(n.kind));
    return resolved(apps.length ? apps : named);
  }

  /** The app named by attrs.app / source.service, preferring app nodes over same-named processes. */
  resolveApp(name: string): Resolution | undefined {
    return resolved(this.named(name, new Set(['app']))) ?? this.resolveReporter(name);
  }

  // --- destinations -----------------------------------------------------------------------------

  /** Compose (or other) processes reachable by this host name; same project as the caller first. */
  hostNodes(host: string, reporterId: string | undefined): Resolution | undefined {
    let matches = [...this.nodes.values()].filter(
      (n) => HOST_KINDS.has(n.kind) && (n.name.toLowerCase() === host || attrList(n, 'hosts').some((h) => h.toLowerCase() === host)),
    );
    const project = reporterId ? this.nodes.get(reporterId)?.parent : undefined;
    const sameProject = project ? matches.filter((n) => n.parent === project) : [];
    matches = sameProject.length ? sameProject : preferBase(matches);
    return resolved(matches);
  }

  publisherOf(port: number): Resolution | undefined {
    const matches = [...this.nodes.values()].filter((n) => HOST_KINDS.has(n.kind) && attrList(n, 'ports').some((p) => publishedPorts(p).includes(port)));
    return resolved(preferBase(matches));
  }

  /** External node by attrs.host: exact, then the longest "*.suffix". */
  externalFor(host: string, port?: number): Resolution | undefined {
    const exact = this.externals.filter((e) => e.hosts.includes(host) && (port === undefined || e.port === undefined || e.port === port));
    const bound = exact.filter((e) => e.port !== undefined && e.port === port);
    if (exact.length) return resolved((bound.length ? bound : exact).map((e) => e.node));
    let length = 0;
    let best: SystemNode[] = [];
    for (const { node, hosts } of this.externals) {
      for (const pattern of hosts) {
        if (!pattern.startsWith('*.') || !hostMatches(pattern, host) || pattern.length < length) continue;
        if (pattern.length > length) best = [];
        length = pattern.length;
        if (!best.includes(node)) best.push(node);
      }
    }
    return resolved(best);
  }

  /** Does this external node look like the sender a User-Agent named? */
  isCaller(node: SystemNode, caller: CallerId): boolean {
    if (node.kind !== 'external') return false;
    if (node.name.toLowerCase() === caller || node.id.toLowerCase().endsWith(`:${caller}`)) return true;
    const suffixes: readonly string[] = (CALLER_HOSTS as Record<string, readonly string[]>)[caller] ?? [];
    const hosts = this.externals.find((e) => e.node.id === node.id)?.hosts ?? [];
    return hosts.some((h) => suffixes.some((s) => h === s || h.endsWith(`.${s}`)));
  }

  // --- endpoints, screens, functions -------------------------------------------------------------

  /** `allowed` undefined = any endpoint. A route is compared as a template, else the path is matched. */
  matchEndpoint(method: string | undefined, route: string | undefined, path: string | undefined, allowed: Set<string> | undefined): EndpointResult {
    let best: PatternMatch | undefined;
    let ids: string[] = [];
    for (const endpoint of this.endpoints) {
      if (allowed && !allowed.has(endpoint.id)) continue;
      if (method && endpoint.methods && !endpoint.methods.includes(method) && !(method === 'HEAD' && endpoint.methods.includes('GET'))) continue;
      const match = route !== undefined ? matchTemplate(endpoint.segments, route) : path !== undefined ? matchPath(endpoint.segments, path) : null;
      if (!match) continue;
      const diff = best ? compareMatches(match, best) : 1;
      if (diff > 0) {
        best = match;
        ids = [endpoint.id];
      } else if (diff === 0) ids.push(endpoint.id);
    }
    if (!ids.length) return undefined;
    return ids.length === 1 ? { id: ids[0]! } : { ambiguous: ids };
  }

  /** Every endpoint a request could be for, by a route that has at least one fixed segment. */
  endpointsMatching(method: string | undefined, route: string | undefined, path: string | undefined): string[] {
    return this.endpoints
      .filter((endpoint) => {
        if (!endpoint.segments.some((s) => s.type === 'literal')) return false;
        if (method && endpoint.methods && !endpoint.methods.includes(method) && !(method === 'HEAD' && endpoint.methods.includes('GET'))) return false;
        return !!(route !== undefined ? matchTemplate(endpoint.segments, route) : path !== undefined ? matchPath(endpoint.segments, path) : null);
      })
      .map((endpoint) => endpoint.id);
  }

  matchScreen(route: string, isTemplate: boolean, allowed: Set<string> | undefined): EndpointResult {
    const pick = (match: (screen: Screen) => PatternMatch | null): EndpointResult => {
      let best: PatternMatch | undefined;
      let ids: string[] = [];
      for (const screen of this.screens) {
        if (allowed && !allowed.has(screen.id)) continue;
        const found = match(screen);
        if (!found) continue;
        const diff = best ? compareMatches(found, best) : 1;
        if (diff > 0) {
          best = found;
          ids = [screen.id];
        } else if (diff === 0) ids.push(screen.id);
      }
      if (!ids.length) return undefined;
      return ids.length === 1 ? { id: ids[0]! } : { ambiguous: ids };
    };
    return (isTemplate ? pick((s) => matchTemplate(s.segments, route)) : undefined) ?? pick((s) => matchPath(s.segments, route));
  }

  /** True when `dir` of the package containing this node also declares screens. */
  screenPackage(id: string): boolean {
    const node = this.nodes.get(id);
    if (!node) return false;
    let dir = packageDirOf(node);
    if (dir === undefined) {
      if (!node.file) return false;
      for (const p of this.packages) if (under(node.file, p.dir) && (dir === undefined || p.dir.length > dir.length)) dir = p.dir;
    }
    if (dir === undefined) return false;
    const nested = this.packages.filter((p) => p.dir !== dir && under(`${p.dir}/`, dir!));
    return this.screens.some((s) => {
      const file = this.nodes.get(s.id)?.file;
      return !!file && under(file, dir!) && !nested.some((p) => under(file, p.dir));
    });
  }
}

/** Literal segments of declared routes: path normalization must never turn these into ":id". */
export function literalSegments(system: SystemModel, config: LiveConfig = {}): string[] {
  const graph = new SystemGraph(system, config);
  const out = new Set<string>();
  for (const { segments } of [...graph.endpoints, ...graph.screens]) {
    for (const segment of segments) if (segment.type === 'literal') out.add(segment.value);
  }
  return [...out].sort(compareStrings);
}

function push<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
