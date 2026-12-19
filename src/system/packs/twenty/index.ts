/**
 * The twenty pack: Twenty CRM apps as a running system.
 *  - 'system' nodes "Twenty" and "Twenty data"; one 'app' per app package;
 *  - 'function' per logic function with its triggers: route -> 'endpoint' (served at "/s<path>"),
 *    cron, database event, install hooks; front components;
 *  - 'object' nodes (standard, app-defined, extended) with 'reads' / 'writes' links from the code
 *    that touches records, 'defines' and 'extends' from apps;
 *  - inbound webhooks from third-party services (inferred), calls between apps' routes;
 *  - issues: unknown-object, unknown-event-object, duplicate-route, function-without-trigger.
 * Data access in shared lib files belongs to the app node: there is no call-graph attribution.
 */
import { parse } from 'yaml';
import { compareEvidence, compareStrings } from '../../../model/types.js';
import { DETAIL_ATTR, encodeDetail } from '../../access-detail.js';
import { type AttrValue, type Evidence, type PackContext, type PackEmitter, type PackageInfo, definePack } from '../../types.js';
import { serviceIdFor, serviceNode } from '../../runtime/services.js';
import { DataScanner, type FileFacts, TWENTY_ENV } from './data.js';
import { type Definitions, type ExtensionDef, type FunctionDef, emptyDefinitions, readDefinitions } from './manifest.js';
import { ObjectRegistry, pluralOf } from './names.js';
import { type Reached, reach } from './reach.js';
import { Resolver } from './resolve.js';
import { SERVICES, SIGNATURE_HEADERS, authorizedServices, servicesInPath } from './webhooks.js';

export const RUNTIME_ID = 'twenty:system:runtime';
export const DATA_ID = 'twenty:system:data';
export const CRON_ID = 'twenty:scheduler:cron';
const objectId = (name: string) => `twenty:object:${name}`;

const SDK_DEPENDENCIES = ['twenty-sdk', 'twenty-client-sdk'];
/** Packages of the Twenty monorepo itself: their sources and templates are not apps. */
const MONOREPO = new Set([
  'create-twenty-app',
  'twenty-cli',
  'twenty-client-sdk',
  'twenty-docs',
  'twenty-emails',
  'twenty-front',
  'twenty-sdk',
  'twenty-server',
  'twenty-shared',
  'twenty-ui',
  'twenty-utils',
  'twenty-website',
  'twenty-zapier',
]);
/** Tests, build output of `twenty app:build` and type declarations repeat or fake what the sources say. */
const SKIPPED = /(^|\/)(__tests__|__mocks__|__fixtures__|test|tests|e2e|\.twenty)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;

const isMonorepoPackage = (p: PackageInfo | undefined): boolean => !!p?.name && MONOREPO.has(p.name) && p.dir === `packages/${p.name}`;
const sdkUsers = (ctx: PackContext): PackageInfo[] => ctx.packages.filter((p) => !isMonorepoPackage(p) && SDK_DEPENDENCIES.some((d) => p.deps.includes(d)));
const manifestPath = (dir: string) => (dir ? `${dir}/package.json` : 'package.json');

/** Nearest package.json that describes a package, not a bare `{"type":"module"}` marker. */
function manifestOf(ctx: PackContext, rel: string): PackageInfo | undefined {
  let pkg = ctx.packageFor(rel);
  while (pkg && pkg.name === undefined && !pkg.deps.length) pkg = pkg.dir === '' ? undefined : ctx.packageFor(pkg.dir);
  return pkg;
}

interface Route {
  id: string;
  functionId: string;
  method: string;
  served: string;
  public: boolean;
  site: Evidence;
  headers: Array<{ name: string; site: Evidence }>;
  /** Files that may hold the authorization check. */
  files: string[];
}

interface State {
  routes: Route[];
  /** Per function id: the code it reaches, for crediting outbound calls in `finalize`. */
  regions: Map<string, Reached[]>;
}

const states = new WeakMap<PackContext, State>();

/** Standard objects as the server declares them, when its source is part of the scan. */
function serverObjects(ctx: PackContext, registry: ObjectRegistry): string[] {
  const t = ctx.ts;
  const found = new Set<string>();
  const files = ctx.glob([
    '**/twenty-standard-application/utils/object-metadata/create-standard-flat-object-metadata.util.ts',
    '**/twenty-server/src/modules/**/*.workspace-entity.ts',
  ]);
  for (const rel of files) {
    const sf = ctx.ast(rel);
    if (!sf) continue;
    const add = (nameSingular: string, namePlural: string, node: import('typescript').Node) => {
      const at = ctx.evidenceAt(sf, node);
      registry.add({ nameSingular, namePlural, standard: true, file: rel, line: at.line });
      found.add(nameSingular);
    };
    ctx.walk(sf, (node) => {
      if (t.isObjectLiteralExpression(node)) {
        const literal = (key: string) => {
          for (const p of node.properties) {
            if (t.isPropertyAssignment(p) && t.isIdentifier(p.name) && p.name.text === key && t.isStringLiteralLike(p.initializer)) return p.initializer.text;
          }
          return undefined;
        };
        const singular = literal('nameSingular');
        const plural = literal('namePlural');
        if (singular && plural) add(singular, plural, node);
      } else if (t.isClassDeclaration(node) && node.name?.text.endsWith('WorkspaceEntity')) {
        for (const dec of t.getDecorators(node) ?? []) {
          const call = dec.expression;
          if (!t.isCallExpression(call) || ctx.calleeText(call) !== 'WorkspaceEntity') continue;
          const arg = call.arguments[0];
          if (!arg || !t.isObjectLiteralExpression(arg)) continue;
          for (const p of arg.properties) {
            if (t.isPropertyAssignment(p) && t.isIdentifier(p.name) && p.name.text === 'namePlural' && t.isStringLiteralLike(p.initializer)) {
              const stem = node.name.text.slice(0, -'WorkspaceEntity'.length);
              add(stem[0].toLowerCase() + stem.slice(1), p.initializer.text, dec);
            }
          }
        }
      }
    });
  }
  return Array.from(found);
}

/** Does `call` reach the route pattern? Route parameters (`:id`) take any value. */
function reaches(pattern: string, path: string): boolean {
  const want = pattern.split('/').filter(Boolean);
  const got = path.split('/').filter(Boolean);
  return want.length === got.length && want.every((w, i) => w.startsWith(':') || w === got[i]);
}

class Extraction {
  private readonly resolver: Resolver;
  private readonly registry = new ObjectRegistry();
  private readonly defs: Definitions = emptyDefinitions();
  private readonly files: string[];
  private readonly appKeys = new Map<string, string>();
  private readonly referenced = new Set<string>();
  private readonly routes: Route[] = [];
  private readonly reaches: Array<{ id: string; rel: string; reached: Reached[] }> = [];
  private hasCron = false;

  constructor(
    private readonly ctx: PackContext,
    private readonly emit: PackEmitter,
  ) {
    this.resolver = new Resolver(ctx);
    this.files = ctx.sourceFiles.filter((rel) => !SKIPPED.test(rel) && !isMonorepoPackage(manifestOf(ctx, rel)));
  }

  private dirOf(rel: string): string {
    return manifestOf(this.ctx, rel)?.dir ?? '';
  }

  private appId(dir: string): string {
    return `twenty:app:${this.appKeys.get(dir)!}`;
  }

  private read(): void {
    for (const rel of this.files) {
      if (this.ctx.readText(rel)?.includes('twenty-sdk')) readDefinitions(this.ctx, this.resolver, rel, this.defs);
    }
    for (const o of this.defs.objects) {
      this.registry.add({
        nameSingular: o.nameSingular,
        namePlural: o.namePlural ?? pluralOf(o.nameSingular),
        standard: false,
        universalIdentifier: o.universalIdentifier,
        label: o.label,
        file: o.rel,
        line: o.site.line,
      });
    }
  }

  private runtime(): void {
    const users = sdkUsers(this.ctx);
    const server = this.ctx.packages.find((p) => p.name === 'twenty-server');
    const home = server ?? users[0];
    this.emit.node({ id: RUNTIME_ID, kind: 'system', name: 'Twenty', ...(home ? { file: manifestPath(home.dir), line: 1 } : {}) });
  }

  private apps(): void {
    const d = this.defs;
    const dirs = Array.from(new Set([...d.apps, ...d.functions, ...d.objects, ...d.extensions, ...d.components].map((x) => this.dirOf(x.rel)))).sort(compareStrings);
    const names = new Map<string, string | undefined>(dirs.map((dir) => [dir, this.ctx.packages.find((p) => p.dir === dir)?.name]));
    for (const dir of dirs) {
      const name = names.get(dir);
      const unique = name !== undefined && dirs.filter((other) => names.get(other) === name).length === 1;
      this.appKeys.set(dir, unique ? name : dir || 'root');
    }
    const entities = new Set(this.ctx.model.entities.map((e) => e.id));
    for (const dir of dirs) {
      const def = d.apps.find((a) => this.dirOf(a.rel) === dir);
      const name = names.get(dir);
      const attrs: Record<string, AttrValue> = {};
      if (def?.displayName) attrs.displayName = def.displayName;
      if (def?.universalIdentifier) attrs.universalIdentifier = def.universalIdentifier;
      if (def?.variables.length) attrs.variables = def.variables;
      if (name) attrs.package = name;
      const entity = dir === '' ? 'project:.' : (['package:', 'chunk:'].map((p) => p + dir).find((e) => entities.has(e)) ?? `package:${dir}`);
      this.emit.node({
        id: this.appId(dir),
        kind: 'app',
        name: def?.displayName ?? name ?? (dir.slice(dir.lastIndexOf('/') + 1) || this.ctx.rootName),
        parent: RUNTIME_ID,
        file: def?.rel ?? manifestPath(dir),
        line: def?.site.line ?? 1,
        entity,
        attrs,
      });
    }
  }

  private route(fn: FunctionDef, functionId: string, dir: string, t: FunctionDef['triggers'][number]): void {
    if (t.path === undefined) return;
    const declared = t.path.startsWith('/') ? t.path : `/${t.path}`;
    const served = `/s${declared}`;
    const method = t.method ?? '*';
    const id = `twenty:endpoint:${this.appKeys.get(dir)!}/${method} ${served}`;
    const attrs: Record<string, AttrValue> = { method, path: declared, servedPath: served };
    if (t.auth !== undefined) attrs.auth = t.auth;
    if (t.headers?.length) attrs.forwardedHeaders = t.headers.map((h) => h.name);
    this.emit.node({ id, kind: 'endpoint', name: `${method} ${served}`, parent: this.appId(dir), file: t.site.file, line: t.site.line, attrs });
    this.emit.link({ kind: 'webhook', from: id, to: functionId, evidence: [t.site] });
    // twice: once for any caller, once so that `${TWENTY_API_URL}/s/...` matches however that variable is bound
    this.emit.endpoint({ nodeId: id, method, path: served });
    this.emit.endpoint({ nodeId: id, method, path: served, baseEnv: TWENTY_ENV });
    this.routes.push({
      id,
      functionId,
      method,
      served,
      public: t.auth !== true,
      site: t.site,
      headers: t.headers ?? [],
      files: fn.handlerRel && !SKIPPED.test(fn.handlerRel) ? [fn.rel, fn.handlerRel] : [fn.rel],
    });
  }

  private functions(): void {
    const taken = new Set<string>();
    for (const fn of this.defs.functions) {
      const dir = this.dirOf(fn.rel);
      let key = `${this.appKeys.get(dir)!}/${fn.name}`;
      if (taken.has(key)) key = `${key}@${fn.rel}`;
      taken.add(key);
      const id = `twenty:function:${key}`;
      const attrs: Record<string, AttrValue> = {};
      if (fn.universalIdentifier) attrs.universalIdentifier = fn.universalIdentifier;
      if (fn.timeoutSeconds !== undefined) attrs.timeoutSeconds = fn.timeoutSeconds;
      const types = Array.from(new Set(fn.triggers.map((t) => t.type))).sort(compareStrings);
      if (types.length) attrs.triggers = types;
      const handler = fn.handlerRel && fn.handlerRel !== fn.rel && !SKIPPED.test(fn.handlerRel) ? [fn.handlerRel] : [];
      const { reached, notFollowed } = reach(this.ctx, this.resolver, [fn.rel, ...handler]);
      this.reaches.push({ id, rel: fn.rel, reached });
      const unfollowed = Array.from(new Set(notFollowed.map((n) => n.name))).sort(compareStrings);
      if (unfollowed.length) attrs.notFollowed = unfollowed;
      this.emit.node({ id, kind: 'function', name: fn.name, parent: this.appId(dir), file: fn.rel, line: fn.site.line, entity: `file:${fn.rel}`, attrs });
      if (!types.length) {
        this.emit.issue({
          kind: 'function-without-trigger',
          severity: 'info',
          message: `Function "${fn.name}" declares no trigger: only code or the Twenty UI can run it`,
          ...fn.site,
          node: id,
          target: fn.name,
        });
      }
      const cron: Array<{ pattern: string; site: Evidence }> = [];
      const events = new Map<string, { events: Set<string>; fields: Set<string>; sites: Evidence[] }>();
      for (const t of fn.triggers) {
        if (t.type === 'route') this.route(fn, id, dir, t);
        else if (t.type === 'cron' && t.pattern !== undefined) cron.push({ pattern: t.pattern, site: t.site });
        else if (t.type === 'databaseEvent' && t.event !== undefined) {
          const [raw] = t.event.split('.');
          if (!raw || raw === '*') continue;
          const object = this.registry.singular(raw);
          let e = events.get(object);
          if (!e) events.set(object, (e = { events: new Set(), fields: new Set(), sites: [] }));
          e.events.add(t.event);
          for (const f of t.updatedFields ?? []) e.fields.add(f);
          e.sites.push(t.site);
        } else if (t.type === 'postInstall' || t.type === 'preInstall') {
          this.emit.link({ kind: 'triggers', from: this.appId(dir), to: id, evidence: [t.site], attrs: { on: t.type === 'postInstall' ? 'post-install' : 'pre-install' } });
        }
      }
      if (cron.length) {
        this.hasCron = true;
        const patterns = Array.from(new Set(cron.map((c) => c.pattern))).sort(compareStrings);
        this.emit.link({ kind: 'triggers', from: CRON_ID, to: id, evidence: cron.map((c) => c.site), attrs: { schedule: patterns.length === 1 ? patterns[0] : patterns } });
      }
      for (const object of Array.from(events.keys()).sort(compareStrings)) {
        const e = events.get(object)!;
        const list = Array.from(e.events).sort(compareStrings);
        const attrs: Record<string, AttrValue> = { event: list.length === 1 ? list[0] : list };
        if (e.fields.size) attrs.updatedFields = Array.from(e.fields).sort(compareStrings);
        this.referenced.add(object);
        this.emit.link({ kind: 'triggers', from: objectId(object), to: id, evidence: e.sites, attrs });
        if (!this.registry.get(object)) {
          this.emit.issue({
            kind: 'unknown-event-object',
            severity: 'warn',
            message: `${list.join(', ')}: object "${object}" is not defined in scanned code (it may exist only in the live workspace)`,
            ...e.sites[0],
            node: id,
            target: object,
          });
        }
      }
    }
    if (this.hasCron) this.emit.node({ id: CRON_ID, kind: 'scheduler', name: 'cron', parent: RUNTIME_ID });
  }

  private duplicateRoutes(): void {
    const groups = new Map<string, Route[]>();
    for (const r of this.routes) {
      // the server looks a route up across all apps and parameters have no names at match time
      const key = `${r.method} ${r.served.replace(/:[^/]+/g, ':')}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    for (const key of Array.from(groups.keys()).sort(compareStrings)) {
      const [first, ...rest] = groups.get(key)!.sort((a, b) => compareEvidence(a.site, b.site));
      for (const r of rest) {
        this.emit.issue({
          kind: 'duplicate-route',
          severity: 'error',
          message: `${r.method} ${r.served} is also declared in ${first.site.file}:${first.site.line}; only one of the two functions is reachable`,
          ...r.site,
          node: r.functionId,
          target: `${r.method} ${r.served}`,
        });
      }
    }
  }

  private components(): void {
    for (const c of this.defs.components) {
      const dir = this.dirOf(c.rel);
      const attrs: Record<string, AttrValue> = {};
      if (c.universalIdentifier) attrs.universalIdentifier = c.universalIdentifier;
      const commands = this.defs.commands
        .filter((m) => c.universalIdentifier && m.frontComponentUniversalIdentifier === c.universalIdentifier)
        .map((m) => m.label)
        .sort(compareStrings);
      if (commands.length) attrs.commands = commands;
      this.emit.node({
        id: `twenty:component:${this.appKeys.get(dir)!}/${c.name}`,
        kind: 'component',
        name: c.name,
        parent: this.appId(dir),
        file: c.rel,
        line: c.site.line,
        entity: `file:${c.sourceRel}`,
        attrs,
      });
    }
  }

  private targetName(e: ExtensionDef): string | undefined {
    if (e.target.standard) return e.target.standard;
    if (e.target.name) return this.registry.singular(e.target.name);
    return e.target.universalIdentifier ? this.registry.byId(e.target.universalIdentifier) : undefined;
  }

  private declarations(): void {
    const own = new Set<string>();
    for (const o of this.defs.objects) {
      const dir = this.dirOf(o.rel);
      own.add(`${dir}\u0000${o.nameSingular}`);
      this.referenced.add(o.nameSingular);
      this.emit.link({ kind: 'defines', from: this.appId(dir), to: objectId(o.nameSingular), evidence: [o.site] });
    }
    const extensions = new Map<string, { dir: string; object: string; fields: Set<string>; sites: Evidence[] }>();
    for (const e of this.defs.extensions) {
      const dir = this.dirOf(e.rel);
      const object = this.targetName(e);
      if (!object) {
        this.ctx.log(`${e.rel}:${e.site.line}: extended object ${e.target.universalIdentifier ?? '?'} is not defined in scanned code`);
        continue;
      }
      // a field added to the app's own object is part of its definition
      if (own.has(`${dir}\u0000${object}`)) continue;
      const key = `${dir}\u0000${object}`;
      let x = extensions.get(key);
      if (!x) extensions.set(key, (x = { dir, object, fields: new Set(), sites: [] }));
      for (const f of e.fields) x.fields.add(f);
      x.sites.push(e.site);
    }
    for (const key of Array.from(extensions.keys()).sort(compareStrings)) {
      const x = extensions.get(key)!;
      this.referenced.add(x.object);
      const fields = Array.from(x.fields).sort(compareStrings);
      this.emit.link({ kind: 'extends', from: this.appId(x.dir), to: objectId(x.object), evidence: x.sites, ...(fields.length ? { attrs: { fields } } : {}) });
    }
  }

  private dataAccess(): void {
    const appDirs = new Set(this.appKeys.keys());
    const sdkDirs = new Set(sdkUsers(this.ctx).map((p) => p.dir));
    const scanner = new DataScanner(this.ctx, this.resolver, this.registry);
    const envUses = new Map<string, Evidence>();
    const unknown = new Set<string>();
    const factsOf = new Map<string, FileFacts>();
    const scanOnce = (rel: string): FileFacts => {
      let facts = factsOf.get(rel);
      if (!facts) factsOf.set(rel, (facts = scanner.scan(rel)));
      return facts;
    };
    for (const rel of this.files) {
      const dir = manifestOf(this.ctx, rel)?.dir;
      if (!(dir !== undefined && (appDirs.has(dir) || sdkDirs.has(dir))) && !/TWENTY_(API_)?URL/.test(this.ctx.readText(rel) ?? '')) continue;
      const facts = scanOnce(rel);
      for (const a of facts.accesses.sort((x, y) => compareEvidence(x.site, y.site))) {
        const object = this.registry.singular(a.name);
        this.referenced.add(object);
        const attrs = a.detail && { [DETAIL_ATTR]: [encodeDetail({ file: a.site.file, line: a.site.line, ...a.detail })] };
        this.emit.linkFromSite({ kind: a.mode === 'write' ? 'writes' : 'reads', to: objectId(object), site: a.site, evidence: [a.site], ...(attrs ? { attrs } : {}) });
        if (this.registry.get(object) || unknown.has(`${rel}\u0000${object}`)) continue;
        unknown.add(`${rel}\u0000${object}`);
        this.emit.issue({
          kind: 'unknown-object',
          severity: 'warn',
          message: `Object "${object}" is ${a.mode === 'write' ? 'written' : 'read'} here but is not defined in scanned code (it may exist only in the live workspace)`,
          ...a.site,
          target: object,
        });
      }
      for (const call of facts.routeCalls) {
        const hits = this.routes.filter((r) => reaches(r.served, call.path) && (!call.method || r.method === '*' || r.method === call.method));
        if (new Set(hits.map((r) => r.id)).size !== 1) continue;
        const attrs: Record<string, AttrValue> = { path: call.path };
        if (call.method) attrs.method = call.method;
        this.emit.linkFromSite({ kind: 'http', to: hits[0].id, site: call.site, evidence: [call.site], attrs });
      }
      for (const use of facts.envUses) if (!envUses.has(use.name)) envUses.set(use.name, use.site);
    }
    this.creditHelpers(scanOnce);
    const api = envUses.size ? apiTarget(this.ctx) : RUNTIME_ID;
    for (const name of Array.from(envUses.keys()).sort(compareStrings)) this.emit.bindEnv(name, api, envUses.get(name));
  }

  /**
   * A function is credited with what its helpers do. The owner rule credits a site to the node that
   * holds it, so a read or write inside a shared helper belongs to the app; here it also reaches the
   * function that calls the helper, through the repository's own calls (see reach.ts). A function's
   * own file is credited by the owner rule already.
   */
  private creditHelpers(scanOnce: (rel: string) => FileFacts): void {
    for (const { id, rel: own, reached } of this.reaches) {
      for (const r of reached) {
        if (r.rel === own && r.via.length === 0) continue;
        for (const a of scanOnce(r.rel).accesses) {
          if (a.site.file !== r.rel || a.site.line < r.startLine || a.site.line > r.endLine) continue;
          const object = this.registry.singular(a.name);
          this.referenced.add(object);
          const detail = a.detail && { [DETAIL_ATTR]: [encodeDetail({ file: a.site.file, line: a.site.line, ...a.detail, ...(r.via.length ? { via: r.via } : {}) })] };
          this.emit.link({
            kind: a.mode === 'write' ? 'writes' : 'reads',
            from: id,
            to: objectId(object),
            evidence: [a.site],
            confidence: r.via.length ? 'inferred' : 'declared',
            ...(detail ? { attrs: detail } : {}),
          });
        }
      }
    }
  }

  private objects(standard: string[]): void {
    const names = new Set([...this.referenced, ...standard]);
    if (!names.size) return;
    this.emit.node({ id: DATA_ID, kind: 'system', name: 'Twenty data', parent: RUNTIME_ID });
    for (const name of Array.from(names).sort(compareStrings)) {
      const info = this.registry.get(name);
      const attrs: Record<string, AttrValue> = {};
      if (info) {
        attrs.namePlural = info.namePlural;
        attrs.standard = info.standard;
        if (info.universalIdentifier) attrs.universalIdentifier = info.universalIdentifier;
        if (info.label) attrs.label = info.label;
      }
      this.emit.node({
        id: objectId(name),
        kind: 'object',
        name,
        parent: DATA_ID,
        ...(info?.file ? { file: info.file, line: info.line, entity: `file:${info.file}` } : {}),
        attrs,
        tags: info ? (info.standard ? ['standard'] : []) : ['undeclared'],
      });
    }
  }

  run(): State {
    const standard = serverObjects(this.ctx, this.registry);
    this.read();
    this.runtime();
    this.apps();
    this.functions();
    this.duplicateRoutes();
    this.components();
    this.declarations();
    this.dataAccess();
    this.objects(standard);
    return { routes: this.routes, regions: new Map(this.reaches.map((r) => [r.id, r.reached])) };
  }
}

/** A Twenty container of a compose file: named twenty-server/worker, or server/worker running the Twenty image. */
function isContainer(name: string, image: unknown, roles = 'server|worker'): boolean {
  if (new RegExp(`^twenty-(${roles})$`).test(name)) return true;
  return new RegExp(`^(${roles})$`).test(name) && typeof image === 'string' && /(^|\/)twentycrm\/twenty(:|$)/.test(image);
}

/**
 * Node the API env vars of the apps point at: the server container when exactly one compose project
 * declares it (under the id the compose pack gives it), otherwise the Twenty system.
 */
function apiTarget(ctx: PackContext): string {
  const found: string[] = [];
  for (const rel of ctx.glob(['**/{docker-compose,compose}.{yml,yaml}'])) {
    let doc: unknown;
    try {
      doc = parse(ctx.readText(rel) ?? '', { merge: true });
    } catch {
      continue;
    }
    const services = (doc as { services?: Record<string, { image?: unknown } | null> } | null)?.services;
    for (const [name, service] of Object.entries(services ?? {})) {
      if (isContainer(name, service?.image, 'server')) found.push(`compose:service:${rel.slice(0, rel.lastIndexOf('/') + 1)}${name}`);
    }
  }
  return found.length === 1 ? found[0]! : RUNTIME_ID;
}

export default definePack({
  name: 'twenty',
  version: '1.0.0',
  description: 'Twenty CRM apps: functions, triggers, routes, objects and the records the code reads and writes',
  after: ['compose', 'http'],

  detect(ctx) {
    const users = sdkUsers(ctx);
    if (users.length) {
      const shown = users.slice(0, 3).map((p) => p.dir || '.');
      return { applies: true, reason: `twenty-sdk or twenty-client-sdk used by ${shown.join(', ')}${users.length > 3 ? ` and ${users.length - 3} more` : ''}` };
    }
    const server = ctx.packages.find((p) => p.name === 'twenty-server');
    if (server) return { applies: true, reason: `Twenty monorepo (${server.dir || '.'})` };
    return { applies: false, reason: 'no twenty-sdk or twenty-client-sdk dependency' };
  },

  extract(ctx, emit) {
    states.set(ctx, new Extraction(ctx, emit).run());
  },

  finalize(ctx, emit, system) {
    // the Twenty containers of a compose project
    for (const n of system.nodes) {
      if (n.pack !== 'compose' || n.kind === 'system' || n.file === undefined || n.line === undefined) continue;
      if (!isContainer(n.name, n.attrs?.image)) continue;
      emit.link({ kind: 'contains', from: RUNTIME_ID, to: n.id, evidence: [ctx.evidenceAtLine(n.file, n.line)] });
    }

    // an outbound call made inside a helper is also the function's
    const state = states.get(ctx);
    for (const [fnId, regions] of state?.regions ?? []) {
      for (const l of system.links) {
        if (l.kind !== 'http' || l.from === fnId) continue;
        for (const r of regions) {
          const hit = l.evidence.find((e) => e.file === r.rel && e.line >= r.startLine && e.line <= r.endLine);
          if (!hit) continue;
          emit.link({
            kind: 'http',
            from: fnId,
            to: l.to,
            evidence: [hit],
            confidence: r.via.length ? 'inferred' : 'declared',
            attrs: { ...(l.attrs ?? {}), ...(r.via.length ? { through: r.via } : {}) },
          });
          break;
        }
      }
    }

    // third parties that call public routes
    for (const route of state?.routes ?? []) {
      if (!route.public) continue;
      const signals = new Map<string, Evidence[]>();
      const add = (slug: string, site: Evidence) => signals.set(slug, [...(signals.get(slug) ?? []), site]);
      for (const slug of servicesInPath(route.served)) add(slug, route.site);
      for (const header of route.headers) {
        const slug = SIGNATURE_HEADERS.get(header.name.toLowerCase());
        if (slug) add(slug, header.site);
      }
      for (const file of route.files) for (const use of authorizedServices(ctx, file)) add(use.slug, use.site);
      for (const slug of Array.from(signals.keys()).sort(compareStrings)) {
        const id = serviceIdFor(slug);
        if (!system.node(id)) {
          const input = serviceNode(slug);
          emit.node({ ...input, name: input.name === slug ? (SERVICES.get(slug) ?? slug) : input.name });
        }
        emit.link({ kind: 'webhook', from: id, to: route.id, evidence: signals.get(slug)!, confidence: 'inferred' });
      }
    }
    states.delete(ctx);
  },
});
