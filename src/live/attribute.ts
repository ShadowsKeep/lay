/**
 * Where one observation (or one bucket of identical ones) belongs in the System model. Contract steps
 * A-I of MatchOverlay. Each step yields one answer or records why not; it never picks arbitrarily.
 */
import { compareStrings } from '../model/types.js';
import type { SystemLink, SystemNode } from '../system/types.js';
import type { Doubt } from './doubt.js';
import { attrString, isLoopbackHost, SystemGraph } from './graph.js';
import { matchPathPattern } from './patterns.js';
import type { LinkBasis, LiveNode, ObservationAttrs, ObservationKind, UnmatchedReason } from './types.js';

/** The fields a bucket and a ring observation share. */
export interface Subject {
  service: string;
  kind: ObservationKind;
  method?: string;
  scheme?: string;
  host?: string;
  port?: number;
  route?: string;
  path?: string;
  attrs?: ObservationAttrs;
}

/**
 * Which part of the subject's weight an effect takes:
 *  all      everything
 *  handled  without responses rejected before the handler (401/403/404/405/429)
 *  found    without 404s
 */
export type Weight = 'all' | 'handled' | 'found';

export type Effect =
  | { type: 'link'; linkId: string; basis: LinkBasis; note?: string; weight: Weight }
  | { type: 'liveOnly'; kind: string; from: string; to: string; weight: Weight }
  | { type: 'node'; nodeId: string };

export interface Attribution {
  effects: Effect[];
  unmatched?: { reason: UnmatchedReason; candidates?: string[] };
  /** Links this traffic could have been, although it was not put on them. */
  doubts?: Doubt[];
}

export const REJECTED_STATUSES: ReadonlySet<number> = new Set([401, 403, 404, 405, 429]);
const UNKNOWN_CALLER = 'live:external:unknown-caller';

/** The link kinds one sort of observation can have travelled. */
const CALLS: ReadonlySet<string> = new Set(['http', 'connects', 'webhook', 'reaches']);
const HANDLERS: ReadonlySet<string> = new Set(['webhook', 'triggers', 'reaches']);
const SENDERS: ReadonlySet<string> = new Set(['webhook', 'reaches']);
const RUNS: ReadonlySet<string> = new Set(['triggers', 'webhook', 'reaches']);
const NAVIGATIONS: ReadonlySet<string> = new Set(['navigates', 'reaches']);

export function effectivePort(subject: { port?: number; scheme?: string }): number | undefined {
  return subject.port ?? (subject.scheme === 'https' || subject.scheme === 'wss' ? 443 : subject.scheme === 'http' || subject.scheme === 'ws' ? 80 : undefined);
}

type Destination =
  | { id: string; external: boolean; ambiguous?: undefined }
  | { id?: undefined; external?: undefined; ambiguous: { reason: UnmatchedReason; candidates: string[] } };

const unmatched = (reason: UnmatchedReason, candidates?: string[], doubts: Doubt[] = []): Attribution => ({
  effects: [],
  unmatched: candidates ? { reason, candidates } : { reason },
  ...(doubts.length ? { doubts } : {}),
});

const either = (a: Iterable<string>): Set<string> => new Set(a);

export class Attributor {
  /** Synthesized nodes referenced so far. */
  readonly liveNodes = new Map<string, LiveNode>();
  /** Reporters seen serving http-in, by "port" and by "host:port". */
  private readonly servingPort = new Map<number, Set<string>>();
  private readonly servingHost = new Map<string, Set<string>>();

  constructor(
    private readonly graph: SystemGraph,
    subjects: Iterable<Subject>,
  ) {
    for (const s of subjects) {
      if (s.kind !== 'http-in' || s.port === undefined) continue;
      const reporter = graph.resolveReporter(s.service);
      if (reporter?.ambiguous) continue;
      const id = reporter?.id ?? `live:service:${s.service}`;
      add(this.servingPort, s.port, id);
      if (s.host) add(this.servingHost, `${s.host}:${s.port}`, id);
    }
  }

  // --- synthesized nodes -------------------------------------------------------------------------

  private live(id: string, kind: string, name: string, attrs?: Record<string, string>): string {
    if (!this.liveNodes.has(id)) this.liveNodes.set(id, { id, kind, name, pack: 'live', ...(attrs ? { attrs } : {}) });
    return id;
  }
  private liveService(name: string): string {
    return this.live(`live:service:${name}`, 'service', name);
  }
  private liveExternal(host: string): string {
    return this.live(`live:external:${host}`, 'external', host, { host });
  }
  private liveEndpoint(service: string, method: string | undefined, path: string): string {
    const label = `${method ?? 'ANY'} ${path}`;
    return this.live(`live:endpoint:${service} ${label}`, 'endpoint', label, { method: method ?? 'ANY', path });
  }
  /** Make sure a "live:service:x" id coming from the serving index exists as a node. */
  private known(id: string): string {
    return id.startsWith('live:service:') ? this.liveService(id.slice('live:service:'.length)) : id;
  }

  // --- B: destination ----------------------------------------------------------------------------

  private node(id: string): Destination {
    return { id: this.known(id), external: this.graph.nodes.get(id)?.kind === 'external' };
  }

  private destination(s: Subject, reporter: string | undefined): Destination | undefined {
    const { host } = s;
    if (!host) return undefined;
    const port = effectivePort(s);
    const graph = this.graph;
    const hosts = graph.config.hosts;
    // Own keys only: the host comes from traffic ("constructor" is a host name too).
    const mapped = (key: string) => (hosts && Object.hasOwn(hosts, key) ? hosts[key] : undefined);
    const configured = mapped(`${host}:${port}`) ?? mapped(host);
    const found = (r: ReturnType<SystemGraph['resolveRef']>, reason: UnmatchedReason = 'ambiguous-node'): Destination | undefined =>
      r === undefined ? undefined : r.ambiguous ? { ambiguous: { reason, candidates: r.ambiguous } } : this.node(r.id);
    const serving = (ids: Set<string> | undefined): Destination | undefined => {
      if (!ids?.size) return undefined;
      if (reporter && ids.has(reporter)) return this.node(reporter);
      return ids.size === 1 ? this.node([...ids][0]!) : { ambiguous: { reason: 'ambiguous-node', candidates: [...ids].sort(compareStrings) } };
    };

    if (configured !== undefined) {
      const hit = found(graph.resolveRef(configured));
      if (hit) return hit;
    }
    if (isLoopbackHost(host) && port !== undefined) {
      const seen = serving(this.servingPort.get(port));
      if (seen && !seen.ambiguous) return seen;
      const published = found(graph.publisherOf(port));
      if (published) return published;
      if (seen) return seen;
    }
    return (
      found(graph.hostNodes(host, reporter)) ??
      found(graph.externalFor(host, port), 'ambiguous-external') ??
      (port === undefined ? undefined : serving(this.servingHost.get(`${host}:${port}`))) ?? { id: this.liveExternal(host), external: true }
    );
  }

  // --- D: links ----------------------------------------------------------------------------------

  /** Non-map links from `sources` to `target` of the given kinds. */
  private links(sources: ReadonlySet<string>, target: string, kinds: ReadonlySet<string>, anyProtocol = false): SystemLink[] {
    return (this.graph.linksTo.get(target) ?? []).filter((link) => {
      if (!sources.has(link.from) || !kinds.has(link.kind)) return false;
      if (link.kind !== 'connects' || anyProtocol) return true;
      const protocol = link.attrs?.protocol;
      return protocol === 'http' || protocol === 'https';
    });
  }

  /** attrs.method / attrs.path only choose among several candidates, and never remove all of them. */
  private narrow(links: SystemLink[], s: Subject): SystemLink[] {
    let current = links;
    const keep = (test: (link: SystemLink) => boolean): void => {
      if (current.length < 2) return;
      const next = current.filter(test);
      if (next.length) current = next;
    };
    if (s.method) keep((l) => typeof l.attrs?.method === 'string' && l.attrs.method.toUpperCase() === s.method);
    const path = s.route ?? s.path;
    if (path) keep((l) => typeof l.attrs?.path === 'string' && (l.attrs.path === path || matchPathPattern(l.attrs.path, path) !== null));
    return current;
  }

  private attach(links: SystemLink[], basis: LinkBasis | undefined, weight: Weight = 'all'): Effect[] {
    const chosen: LinkBasis = links.length > 1 ? 'shared' : (basis ?? 'direct');
    return links.map((link) => ({
      type: 'link',
      linkId: link.id,
      basis: chosen,
      weight,
      ...(chosen === 'shared' ? { note: `one of ${links.length} links between these ends; the traffic cannot tell which` } : {}),
      ...(chosen === 'derived' ? { note: 'the only trigger or caller that fits; not identified by the traffic itself' } : {}),
    }));
  }

  private liveOnly(kind: string, from: string, to: string, weight: Weight = 'all'): Effect[] {
    return from === to ? [] : [{ type: 'liveOnly', kind, from: this.known(from), to: this.known(to), weight }];
  }

  // --- entry --------------------------------------------------------------------------------------

  attribute(s: Subject): Attribution {
    switch (s.kind) {
      case 'function-run':
      case 'job':
      case 'db-event':
        return this.run(s);
      case 'data-read':
      case 'data-write':
        return this.data(s);
      case 'http-out':
      case 'connect':
      case 'http-in':
      case 'navigation':
      case 'message':
        break;
      default:
        return unmatched('missing-field');
    }
    const resolved = this.graph.resolveReporter(s.service);
    if (resolved?.ambiguous) return unmatched('ambiguous-node', resolved.ambiguous, this.anyOfReporters(s, resolved.ambiguous));
    const reporter = resolved?.id;
    if (s.kind === 'http-in') return this.inbound(s, reporter);
    if (s.kind === 'navigation') return this.navigation(s, reporter);
    if (s.kind === 'message') return this.message(s, reporter);
    return this.outbound(s, reporter);
  }

  // --- doubts --------------------------------------------------------------------------------------

  private anyOfReporters(s: Subject, candidates: string[]): Doubt[] {
    const ids = either(candidates.flatMap((id) => [...this.graph.served(id)]));
    const why = `traffic reported as "${s.service}" fits more than one node (name it under live.services)`;
    if (s.kind === 'http-in') return [{ kinds: CALLS, to: ids, why }, { kinds: HANDLERS, from: ids, why }];
    return [{ kinds: s.kind === 'navigation' ? NAVIGATIONS : CALLS, from: ids, why }];
  }

  /**
   * Where a call to an unrecognised address may have gone after all: an external whose address is not known
   * (an unbound env URL, an SDK), or a public name of one of this system's own routes.
   */
  private unplaced(s: Subject): Set<string> {
    const out = either(this.graph.externals.filter((e) => !e.hosts.length).map((e) => e.node.id));
    if (s.kind !== 'connect') for (const id of this.graph.endpointsMatching(s.method, s.route, s.path)) out.add(id);
    return out;
  }

  // --- B, C, D: outbound ---------------------------------------------------------------------------

  private outbound(s: Subject, reporter: string | undefined): Attribution {
    let destination = this.destination(s, reporter);
    if (!destination && s.attrs?.peer) {
      const peer = this.graph.resolveReporter(s.attrs.peer);
      if (peer?.id) destination = this.node(peer.id);
    }
    const origin = reporter ? this.graph.served(reporter) : undefined;
    const sources = origin ? { from: origin } : {};
    if (!destination) {
      const why = `calls by "${s.service}" without a destination could not be placed`;
      return unmatched('missing-field', undefined, origin ? [{ kinds: CALLS, ...sources, why }] : []);
    }
    if (destination.ambiguous) {
      const why = `a call to "${s.host ?? s.attrs?.peer}" fits more than one node (name it under live.hosts)`;
      return unmatched(destination.ambiguous.reason, destination.ambiguous.candidates, [
        { kinds: CALLS, ...sources, to: either(destination.ambiguous.candidates), why },
      ]);
    }
    const target = destination.id;
    const from = reporter ?? this.liveService(s.service);
    const scope = reporter ? this.graph.scope(reporter) : new Set<string>();
    const doubts: Doubt[] = [];
    if (origin && target.startsWith('live:')) {
      const to = this.unplaced(s);
      if (to.size) doubts.push({ kinds: CALLS, from: origin, to, why: `calls to "${s.host}" could not be placed (map the host under live.hosts)` });
    }
    if (s.kind === 'connect') {
      const kinds = new Set(['connects', 'http']);
      let links = this.links(scope, target, kinds, true);
      // No link to the process itself: any modelled call into it may be what connected.
      if (!links.length && !destination.external) {
        links = [...this.graph.served(target)].sort(compareStrings).flatMap((id) => this.links(scope, id, kinds));
      }
      return { effects: links.length ? this.attach(links, 'direct') : this.liveOnly('connects', from, target), doubts };
    }

    let endpoint: string | undefined;
    const path = s.route ?? s.path;
    if (!destination.external && !target.startsWith('live:') && path !== undefined) {
      const match = this.graph.matchEndpoint(s.method, s.route, s.path, this.graph.served(target));
      if (match && 'ambiguous' in match) {
        const why = 'a request matched more than one endpoint';
        return unmatched('ambiguous-endpoint', match.ambiguous, [
          { kinds: CALLS, ...sources, to: either(match.ambiguous), nodes: { ids: match.ambiguous, part: 'inbound' }, why },
        ]);
      }
      endpoint = match?.id;
    }

    const kinds = new Set(['http', 'connects', 'webhook']);
    const to = endpoint ?? target;
    const links = this.narrow(this.links(scope, to, kinds), s);
    const effects = links.length ? this.attach(links, 'direct') : this.liveOnly('http', from, to);
    // The service-level connection was used too (static analysis may have seen the call but not its route).
    if (endpoint) effects.push(...this.wholeService(scope, target));
    return { effects, doubts };
  }

  private wholeService(sources: ReadonlySet<string>, service: string): Effect[] {
    return this.links(sources, service, new Set(['connects', 'http'])).map((link) => ({
      type: 'link',
      linkId: link.id,
      basis: 'derived',
      weight: 'all',
      note: 'a call to an endpoint of this service',
    }));
  }

  // --- C, E: inbound -------------------------------------------------------------------------------

  private callerNodes(s: Subject): SystemNode[] {
    const caller = s.attrs?.caller;
    if (!caller) return [];
    return this.graph.externals.map((e) => e.node).filter((node) => this.graph.isCaller(node, caller));
  }

  private peerId(s: Subject): string | undefined {
    if (!s.attrs?.peer) return undefined;
    const peer = this.graph.resolveReporter(s.attrs.peer);
    return peer?.ambiguous ? undefined : (peer?.id ?? this.liveService(s.attrs.peer));
  }

  private inbound(s: Subject, reporter: string | undefined): Attribution {
    const path = s.route ?? s.path;
    if (path === undefined) return unmatched('missing-field');
    const from = reporter ?? this.liveService(s.service);
    const match = this.graph.matchEndpoint(s.method, s.route, s.path, reporter ? this.graph.served(reporter) : undefined);
    if (match && 'ambiguous' in match) {
      const why = 'a request matched more than one endpoint';
      return unmatched('ambiguous-endpoint', match.ambiguous, [
        { kinds: CALLS, to: either(match.ambiguous), nodes: { ids: match.ambiguous, part: 'inbound' }, why },
        { kinds: HANDLERS, from: either(match.ambiguous), why },
      ]);
    }
    if (!match) {
      if (path === ':overflow') return unmatched('missing-field');
      const endpoint = this.liveEndpoint(s.service, s.method, path);
      const externals = this.callerNodes(s);
      const caller =
        this.peerId(s) ?? (externals.length === 1 ? externals[0]!.id : this.live(UNKNOWN_CALLER, 'external', 'unknown caller'));
      return { effects: this.liveOnly(externals.length === 1 ? 'webhook' : 'http', caller, endpoint, 'found'), unmatched: { reason: 'unknown-endpoint' } };
    }

    const id = match.id;
    const effects: Effect[] = [{ type: 'node', nodeId: id }];
    const handlers = (this.graph.linksFrom.get(id) ?? []).filter(
      (l) => (l.kind === 'webhook' || l.kind === 'triggers') && this.graph.nodes.get(l.to)?.kind !== 'external',
    );
    effects.push(...this.attach(handlers, 'direct', 'handled'));

    const webhooks = (this.graph.linksTo.get(id) ?? []).filter((l) => l.kind === 'webhook' && this.graph.nodes.get(l.from)?.kind === 'external');
    if (s.attrs?.caller) {
      const senders = new Set(this.callerNodes(s).map((n) => n.id));
      effects.push(...this.attach(webhooks.filter((l) => senders.has(l.from)), 'direct'));
    } else if (webhooks.length === 1) {
      effects.push(...this.attach(webhooks, 'derived'));
    }
    const doubts: Doubt[] = [];
    if (!s.attrs?.caller && webhooks.length > 1) {
      const why = 'requests arrived but which sender made them is unknown';
      doubts.push({ kinds: SENDERS, from: either(webhooks.map((l) => l.from)), to: either([id]), why });
    }

    const peer = this.peerId(s);
    if (peer !== undefined) {
      const scope = this.graph.nodes.has(peer) ? this.graph.scope(peer) : new Set<string>();
      const kinds = new Set(['http', 'connects']);
      const toEndpoint = this.narrow(this.links(scope, id, kinds), s);
      effects.push(...(toEndpoint.length ? this.attach(toEndpoint, 'direct') : this.liveOnly('http', peer, id)));
      if (reporter) effects.push(...this.wholeService(scope, from));
    }
    return { effects, doubts };
  }

  // --- G: runs -------------------------------------------------------------------------------------

  private run(s: Subject): Attribution {
    const attrs = s.attrs ?? {};
    const appName = attrs.app ?? s.service;
    let pool = attrs.functionId ? this.graph.functions.filter((f) => attrString(f, 'universalIdentifier') === attrs.functionId) : [];
    const app = this.graph.resolveApp(appName);
    const inApp = app?.id ? this.graph.scope(app.id) : undefined;
    const notRuledOut = (ids: string[], why: string): Doubt[] =>
      ids.length ? [{ kinds: RUNS, to: either(ids), nodes: { ids, part: 'runs' }, why }] : [];
    const sameName = (): Doubt[] =>
      notRuledOut(
        this.graph.functions.filter((f) => f.name === attrs.function).map((f) => f.id),
        `a run of "${attrs.function}" could not be tied to one app`,
      );
    if (!pool.length && attrs.function) {
      if (app?.ambiguous) return unmatched('ambiguous-node', app.ambiguous, sameName());
      if (inApp) pool = this.graph.functions.filter((f) => f.name === attrs.function && inApp.has(f.id));
    }
    if (pool.length > 1 && inApp) {
      const narrowed = pool.filter((f) => inApp.has(f.id));
      if (narrowed.length) pool = narrowed;
    }
    if (!pool.length) return unmatched('unknown-function', undefined, inApp ? [] : sameName());
    if (pool.length > 1) {
      const ids = pool.map((f) => f.id).sort(compareStrings);
      return unmatched('ambiguous-function', ids, notRuledOut(ids, 'a function run fits more than one function'));
    }

    const id = pool[0]!.id;
    const incoming = (this.graph.linksTo.get(id) ?? []).filter((l) => l.kind === 'triggers' || l.kind === 'webhook');
    const fromKind = (l: SystemLink): SystemNode | undefined => this.graph.nodes.get(l.from);
    let links: SystemLink[] = [];
    let basis: LinkBasis = 'direct';
    switch (attrs.trigger) {
      case 'cron':
        links = incoming.filter((l) => fromKind(l)?.kind === 'scheduler');
        break;
      case 'db-event':
        links = incoming.filter((l) => {
          const source = fromKind(l);
          return source?.kind === 'object' && (!attrs.object || source.name.toLowerCase() === attrs.object.toLowerCase());
        });
        break;
      case 'route':
        links = incoming.filter((l) => fromKind(l)?.kind === 'endpoint');
        break;
      default:
        if (incoming.length === 1) {
          links = incoming;
          basis = 'derived';
        }
    }
    const doubts: Doubt[] =
      !attrs.trigger && incoming.length > 1
        ? [{ kinds: RUNS, from: either(incoming.map((l) => l.from)), to: either([id]), why: 'it ran, but what started it is unknown' }]
        : [];
    return { effects: [{ type: 'node', nodeId: id }, ...this.attach(links, basis)], doubts };
  }

  // --- H: navigation, data, messages ---------------------------------------------------------------

  private navigation(s: Subject, reporter: string | undefined): Attribution {
    const route = s.route ?? s.path;
    if (route === undefined) return unmatched('missing-field');
    const allowed = reporter ? this.graph.scope(reporter) : undefined;
    const to = this.graph.matchScreen(route, s.route !== undefined, allowed);
    if (!to) return unmatched('unknown-screen');
    if ('ambiguous' in to) {
      return unmatched('ambiguous-node', to.ambiguous, [{ kinds: NAVIGATIONS, to: either(to.ambiguous), why: `"${route}" fits more than one screen` }]);
    }
    const effects: Effect[] = [{ type: 'node', nodeId: to.id }];
    const from = s.attrs?.from ? this.graph.matchScreen(s.attrs.from, true, allowed) : undefined;
    if (from && !('ambiguous' in from)) {
      const links = this.links(this.graph.scope(from.id), to.id, new Set(['navigates']));
      effects.push(...(links.length ? this.attach(links, 'direct') : this.liveOnly('navigates', from.id, to.id)));
      return { effects };
    }
    // No "from" at all is the first screen of a session: no link led there.
    if (!s.attrs?.from) return { effects };
    return { effects, doubts: [{ kinds: NAVIGATIONS, to: either([to.id]), why: `the screen was opened from "${s.attrs.from}", which is not one known screen` }] };
  }

  private data(s: Subject): Attribution {
    const name = s.attrs?.object?.toLowerCase();
    if (!name) return unmatched('missing-field');
    const app = this.graph.resolveApp(s.attrs?.app ?? s.service);
    const kind = s.kind === 'data-write' ? 'writes' : 'reads';
    const kinds = new Set([kind]);
    const touched: ReadonlySet<string> = new Set([kind, 'reaches']);
    if (app?.ambiguous) {
      return unmatched('ambiguous-node', app.ambiguous, [
        { kinds: touched, from: either(app.ambiguous.flatMap((id) => [...this.graph.scope(id)])), why: `the app "${s.attrs?.app ?? s.service}" is ambiguous` },
      ]);
    }
    const scope = app?.id ? this.graph.scope(app.id) : new Set<string>();
    let objects = [...this.graph.nodes.values()].filter(
      (n) => n.kind === 'object' && (n.name.toLowerCase() === name || attrString(n, 'nameSingular')?.toLowerCase() === name),
    );
    if (!objects.length) return unmatched('unknown-object');
    if (objects.length > 1) {
      const linked = objects.filter((o) => this.links(scope, o.id, kinds).length);
      if (linked.length !== 1) {
        const ids = objects.map((o) => o.id).sort(compareStrings);
        const why = `"${s.attrs?.object}" fits more than one object`;
        return unmatched('ambiguous-node', ids, [{ kinds: touched, ...(app?.id ? { from: scope } : {}), to: either(ids), why }]);
      }
      objects = linked;
    }
    const to = objects[0]!.id;
    const links = this.links(scope, to, kinds);
    const from = app?.id ?? this.liveService(s.attrs?.app ?? s.service);
    return { effects: links.length ? this.attach(links, 'direct') : this.liveOnly(kind, from, to) };
  }

  private message(s: Subject, reporter: string | undefined): Attribution {
    if (!s.attrs?.caller) return unmatched('missing-field');
    const served = reporter ? this.graph.served(reporter) : undefined;
    const links = this.callerNodes(s)
      .flatMap((n) => this.graph.linksFrom.get(n.id) ?? [])
      .filter((l) => l.kind === 'webhook' && (!served || served.has(l.to)));
    return links.length ? { effects: this.attach(links, 'derived') } : unmatched('unknown-endpoint');
  }
}

function add<K>(map: Map<K, Set<string>>, key: K, value: string): void {
  const set = map.get(key);
  if (set) set.add(value);
  else map.set(key, new Set([value]));
}
