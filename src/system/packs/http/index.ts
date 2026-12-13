/**
 * The http pack: what the code talks to over the network.
 *  - 'external' nodes per third-party service or host ("http:external:stripe"), 'http' links from the
 *    code that calls them, 'uses' links from the code that builds their SDK clients;
 *  - env-prefixed URLs resolve through env bindings, else to a "$VAR" node tagged "unbound";
 *  - relative and env-prefixed paths are matched against the endpoints other packs registered,
 *    and an /api path nothing serves is an "http/unknown-endpoint" warning.
 * Options (packOptions.http): includeTests (default false).
 */
import { compareStrings } from '../../../model/types.js';
import { type Evidence, type PackContext, type PackEmitter, type SystemSnapshot, definePack } from '../../types.js';
import { CALL_HINT, CallFinder, type HttpCall } from './calls.js';
import { ownerKeys, sortedSet, uniform } from './group.js';
import { type Endpoint, couldServe, matchEndpoints } from './match.js';
import { SDK_HINT, findSdkUses } from './sdks.js';
import { serviceFor, serviceIdFor, serviceNode } from './services.js';
import { Sources, isGenerated, isTestFile } from './sources.js';
import { type Target, isLocalHost, targetOf } from './target.js';
import { type Alt, keyOf } from './values.js';

interface State {
  calls: Array<{ call: HttpCall; site: Evidence }>;
  sdks: Array<{ to: string; package: string; site: Evidence }>;
}

/** One link to be, before attributes are reconciled per source. */
interface Draft {
  kind: 'http' | 'uses';
  to: string;
  site: Evidence;
  inferred: boolean;
  method?: string;
  path?: string;
  env?: string;
  via?: string;
  package?: string;
}

const states = new WeakMap<PackContext, State>();

const sourcesOf = (ctx: PackContext): string[] => {
  const tests = !!ctx.options<{ includeTests?: boolean }>().includeTests;
  return ctx.sourceFiles.filter((f) => !isGenerated(ctx, f) && (tests || !isTestFile(f)));
};

function collect(ctx: PackContext): State {
  const sources = new Sources(ctx);
  const finder = new CallFinder(sources);
  const files = sourcesOf(ctx);

  // `axios.defaults.baseURL = ...` changes what relative calls of that package reach
  const bases = new Map<string, Alt[][]>();
  for (const rel of files) {
    const file = ctx.readText(rel)?.includes('.defaults.baseURL') ? sources.file(rel) : undefined;
    if (!file) continue;
    const dir = ctx.packageFor(rel)?.dir ?? '';
    for (const base of finder.axiosDefaults(file)) bases.set(dir, [...(bases.get(dir) ?? []), base]);
  }

  const state: State = { calls: [], sdks: [] };
  for (const rel of files) {
    const file = sources.file(rel);
    if (!file) continue;
    const set = bases.get(ctx.packageFor(rel)?.dir ?? '');
    let defaults;
    if (set) {
      const same = new Set(set.map((alts) => alts.map((a) => keyOf(a.parts)).join('|'))).size === 1;
      defaults = same ? { lib: 'axios' as const, base: set[0] } : { lib: 'axios' as const, baseUnknown: true };
    }
    for (const call of finder.find(file, defaults)) state.calls.push({ call, site: ctx.evidenceAt(file.sf, call.node) });
    const text = ctx.readText(rel);
    if (!text || !SDK_HINT.test(text)) continue;
    for (const use of findSdkUses(sources, file)) {
      for (const node of use.sites) state.sdks.push({ to: `http:external:${use.service.slug}`, package: use.package, site: ctx.evidenceAt(file.sf, node) });
    }
  }
  return state;
}

/** External nodes for public hosts and SDK services, one emit per node with every host it has. */
function emitServices(emit: PackEmitter, state: State): void {
  const nodes = new Map<string, { name: string; hosts: Set<string>; packages: Set<string> }>();
  const node = (hostOrPackage: string) => {
    const input = serviceNode(hostOrPackage);
    let n = nodes.get(input.id);
    if (!n) nodes.set(input.id, (n = { name: input.name, hosts: new Set(), packages: new Set() }));
    if (input.attrs) n.hosts.add(input.attrs.host);
    return n;
  };
  for (const { call } of state.calls) {
    for (const alt of call.url) {
      const target = targetOf(alt.parts);
      if (target?.kind === 'public') node(target.host);
    }
  }
  for (const use of state.sdks) {
    const n = node(use.package);
    n.packages.add(use.package);
  }
  for (const id of Array.from(nodes.keys()).sort(compareStrings)) {
    const n = nodes.get(id)!;
    const hosts = sortedSet(n.hosts);
    const attrs: Record<string, string | string[]> = {};
    if (hosts.length) attrs.host = hosts.length === 1 ? hosts[0] : hosts;
    if (n.packages.size) attrs.packages = sortedSet(n.packages);
    emit.node({ id, kind: 'external', name: n.name, attrs });
  }
}

class Resolver {
  private readonly endpoints: readonly Endpoint[];
  private readonly drafts: Draft[] = [];
  private readonly env = new Map<string, Set<string>>();
  private readonly internal = new Map<string, { name: string; host: string; tag: string }>();
  private readonly packageOfNode = new Map<string, string | undefined>();

  constructor(
    private readonly ctx: PackContext,
    private readonly emit: PackEmitter,
    private readonly system: SystemSnapshot,
  ) {
    this.endpoints = system.endpoints;
  }

  private isUnder(nodeId: string, ancestor: string): boolean {
    const seen = new Set<string>();
    for (let id: string | undefined = nodeId; id !== undefined && !seen.has(id); id = this.system.node(id)?.parent) {
      if (id === ancestor) return true;
      seen.add(id);
    }
    return false;
  }

  private packageOf(nodeId: string): string | undefined {
    if (!this.packageOfNode.has(nodeId)) {
      const file = this.system.node(nodeId)?.file;
      this.packageOfNode.set(nodeId, file === undefined ? undefined : (this.ctx.packageFor(file)?.dir ?? ''));
    }
    return this.packageOfNode.get(nodeId);
  }

  call(call: HttpCall, site: Evidence): void {
    for (const alt of call.url) {
      const target = targetOf(alt.parts);
      if (!target) continue;
      const base: Omit<Draft, 'to'> = { kind: 'http', site, inferred: !!alt.inferred, via: call.lib };
      if (call.method) base.method = call.method;
      if (target.path) base.path = target.path;
      if (target.kind === 'public') this.publicHost(base, target);
      else if (target.kind === 'internal') this.internalHost(base, target);
      else if (target.kind === 'env') this.envPrefixed(base, target, alt);
      else this.relative(base, target.path);
    }
  }

  private toEndpoint(base: Omit<Draft, 'to'>, path: string | undefined, candidates: readonly Endpoint[], declared: boolean): boolean {
    if (!path) return false;
    const { matches } = matchEndpoints(candidates, path, base.method);
    if (matches.length !== 1) {
      if (matches.length > 1) this.ctx.log(`${base.site.file}:${base.site.line}: ${path} matches ${matches.length} endpoints; not linked`);
      return false;
    }
    const [{ endpoint, literal }] = matches;
    this.drafts.push({ ...base, path, to: endpoint.nodeId, inferred: base.inferred || !declared || !literal });
    return true;
  }

  private publicHost(base: Omit<Draft, 'to'>, target: Extract<Target, { kind: 'public' }>): void {
    const hosted = this.endpoints.filter((e) => e.host?.toLowerCase() === target.host);
    if (hosted.length && this.toEndpoint(base, target.path, hosted, true)) return;
    this.drafts.push({ ...base, to: serviceIdFor(target.host) });
  }

  private internalHost(base: Omit<Draft, 'to'>, target: Extract<Target, { kind: 'internal' }>): void {
    const service = isLocalHost(target.host)
      ? undefined
      : this.system.nodes.find((n) => n.pack === 'compose' && n.kind !== 'system' && n.name === target.host);
    const open = this.endpoints.filter((e) => !e.host || e.host.toLowerCase() === target.host);
    const own = service ? open.filter((e) => this.isUnder(e.nodeId, service.id)) : [];
    // a local or compose host is this codebase, but which server answers is an assumption
    if (this.toEndpoint(base, target.path, own.length ? own : open, false)) return;
    if (service) {
      this.drafts.push({ ...base, to: service.id });
      return;
    }
    const host = target.port ? `${target.host}:${target.port}` : target.host;
    const id = serviceIdFor(host);
    this.internal.set(id, { name: host, host: target.host, tag: isLocalHost(target.host) ? 'local' : 'internal' });
    this.drafts.push({ ...base, to: id });
  }

  private envPrefixed(base: Omit<Draft, 'to'>, target: Extract<Target, { kind: 'env' }>, alt: Alt): void {
    const draft = { ...base, env: target.env };
    const binding = this.system.envBindings.get(target.env);
    const declaring = this.endpoints.filter((e) => e.baseEnv?.includes(target.env));
    if (declaring.length && this.toEndpoint(draft, target.path, declaring, true)) return;
    const reachable = binding
      ? this.endpoints.filter((e) => !e.baseEnv && this.isUnder(e.nodeId, binding.nodeId))
      : this.endpoints.filter((e) => !e.baseEnv && !e.host);
    if (this.toEndpoint(draft, target.path, reachable, !!binding)) return;
    if (binding) {
      this.drafts.push({ ...draft, to: binding.nodeId });
      return;
    }
    const fallback = alt.fallback ? targetOf(alt.fallback) : undefined;
    // `process.env.API_BASE ?? 'https://api.stripe.com'`: the written default is the best evidence
    if (fallback?.kind === 'public') {
      const to = serviceIdFor(fallback.host);
      if (!this.system.node(to)) this.emit.node({ ...serviceNode(fallback.host) });
      this.drafts.push({ ...draft, to, inferred: true });
      return;
    }
    const to = `http:env:${target.env}`;
    let defaults = this.env.get(to);
    if (!defaults) this.env.set(to, (defaults = new Set()));
    // the default of the variable is where the URL starts, not the whole URL of this call
    const fallbackUrl = alt.fallback ? keyOf(alt.fallback) : '';
    const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/i.exec(fallbackUrl)?.[0];
    if (origin) defaults.add(origin);
    this.drafts.push({ ...draft, to });
  }

  private relative(base: Omit<Draft, 'to'>, path: string): void {
    const pkg = this.ctx.packageFor(base.site.file)?.dir ?? '';
    const open = this.endpoints.filter((e) => !e.host);
    const same = open.filter((e) => this.packageOf(e.nodeId) === pkg);
    const near = matchEndpoints(same, path, base.method);
    if (near.matches.length) {
      this.toEndpoint(base, path, same, true);
      return;
    }
    const far = matchEndpoints(open, path, base.method);
    if (far.matches.length) {
      if (!near.wrongMethod && this.toEndpoint(base, path, open, false)) return;
      if (!near.wrongMethod) return;
    }
    if (!same.length || !path.startsWith('/api/')) return;
    if (!near.wrongMethod && !far.wrongMethod && couldServe(open, path)) return;
    const wrong = near.wrongMethod || far.wrongMethod;
    this.emit.issue({
      kind: 'http/unknown-endpoint',
      severity: 'warn',
      message: wrong ? `No ${base.method} handler for ${path}: the path is served with another method only` : `Nothing serves ${base.method ? `${base.method} ` : ''}${path}`,
      ...base.site,
      target: path,
    });
  }

  private emitNodes(): void {
    for (const id of Array.from(this.internal.keys()).sort(compareStrings)) {
      const n = this.internal.get(id)!;
      this.emit.node({ id, kind: 'external', name: n.name, attrs: { host: n.host }, tags: [n.tag] });
    }
    for (const id of Array.from(this.env.keys()).sort(compareStrings)) {
      const name = id.slice('http:env:'.length);
      const defaults = sortedSet(this.env.get(id)!);
      const attrs: Record<string, string> = { env: name };
      if (defaults.length === 1) attrs.default = defaults[0];
      this.emit.node({ id, kind: 'external', name: `$${name}`, attrs, tags: ['unbound'] });
    }
  }

  finish(sdks: State['sdks']): void {
    for (const s of sdks) this.drafts.push({ kind: 'uses', to: s.to, site: s.site, inferred: false, package: s.package });
    this.emitNodes();
    const ownerOf = ownerKeys(this.ctx, this.system);
    const groups = new Map<string, Draft[]>();
    for (const d of this.drafts) {
      const key = `${d.kind}\u0000${d.to}\u0000${ownerOf(d.site)}`;
      const list = groups.get(key);
      if (list) list.push(d);
      else groups.set(key, [d]);
    }
    for (const list of groups.values()) {
      const attrs: Record<string, string | string[]> = {};
      if (list[0].kind === 'http') {
        for (const k of ['method', 'path', 'env', 'via'] as const) {
          const v = uniform(list.map((d) => d[k]));
          if (v !== undefined) attrs[k] = v;
        }
        const requests = sortedSet(list.map((d) => `${d.method ?? '*'} ${d.path ?? '?'}`));
        if (requests.length > 1) attrs.requests = requests;
      } else attrs.packages = sortedSet(list.map((d) => d.package!));
      for (const d of list) {
        this.emit.linkFromSite({
          kind: d.kind,
          to: d.to,
          site: d.site,
          evidence: [d.site],
          confidence: d.inferred ? 'inferred' : 'declared',
          ...(Object.keys(attrs).length ? { attrs } : {}),
        });
      }
    }
  }
}

export default definePack({
  name: 'http',
  version: '1.0.0',
  description: 'Outbound HTTP calls and third-party SDKs: the services and endpoints the code talks to',

  detect(ctx) {
    const sources = new Sources(ctx);
    const finder = new CallFinder(sources);
    for (const rel of sourcesOf(ctx)) {
      // the text test is only a prefilter: a call or a client construction has to be found
      const text = ctx.readText(rel);
      const calls = !!text && CALL_HINT.test(text);
      const sdks = !!text && SDK_HINT.test(text);
      const file = calls || sdks ? sources.file(rel) : undefined;
      if (!file) continue;
      if (calls && finder.find(file).length) return { applies: true, reason: `outbound calls, e.g. in ${rel}` };
      if (sdks && findSdkUses(sources, file).length) return { applies: true, reason: `service SDK, e.g. in ${rel}` };
    }
    return { applies: false, reason: 'no outbound call or service SDK in the code' };
  },

  extract(ctx, emit) {
    const state = collect(ctx);
    states.set(ctx, state);
    emitServices(emit, state);
  },

  finalize(ctx, emit, system) {
    const state = states.get(ctx);
    if (!state) return;
    const resolver = new Resolver(ctx, emit, system);
    for (const { call, site } of state.calls) resolver.call(call, site);
    resolver.finish(state.sdks);
    states.delete(ctx);
  },
});

export { serviceFor, serviceIdFor, serviceNode };
