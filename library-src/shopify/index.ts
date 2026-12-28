/**
 * Shopify apps on lay's system map, from shopify.app*.toml and the code:
 *  - the address the app is served at, so that a call to it reaches the app instead of a stranger;
 *  - the webhooks Shopify sends, linked to the routes that answer them (or a shopify/unknown-webhook);
 *  - the extensions, and what the Admin GraphQL queries and mutations read and write.
 * Routes come from the "react-router" pack; this one reads the same list, so it works without it too.
 */
import type { Evidence } from '../../src/model/types.js';
import { RouteTable } from '../../src/system/packs/expo-router/routes.js';
import type { LayPack, PackContext, PackEmitter, PackageInfo } from '../../src/system/types.js';
import { baseName, dirName, filesWith, folderEntity, join, under } from '../shared/ast.js';
import { type RouterApp, reactRouterApps, routeNodes } from '../shared/react-router.js';
import { type Entry, readToml } from './toml.js';

interface Config {
  file: string;
  entries: Entry[];
}

interface App {
  dir: string;
  configs: Config[];
  system: string;
  /** Host name -> the line that says the app is served there. */
  hosts: Map<string, Evidence>;
}

const isShopify = (pkg: PackageInfo): boolean => pkg.deps.some((d) => /^@shopify\/(shopify-app-|shopify-api|admin-api-client)/.test(d));
const configFiles = (ctx: PackContext): string[] => ctx.glob(['**/shopify.app.toml', '**/shopify.app.*.toml']);

function hostOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return /^https?:$/.test(parsed.protocol) && host.includes('.') && !/(^|\.)(example\.(com|org)|shopify\.dev)$|^127\.|^0\./.test(host) ? host : undefined;
  } catch {
    return undefined;
  }
}

const first = (config: Config, table: string, key: string): Entry | undefined => config.entries.find((e) => e.table === table && e.key === key);

function emitApps(ctx: PackContext, emit: PackEmitter): App[] {
  const byDir = new Map<string, Config[]>();
  for (const file of configFiles(ctx)) {
    const list = byDir.get(dirName(file)) ?? [];
    list.push({ file, entries: readToml(ctx.readText(file) ?? '') });
    byDir.set(dirName(file), list);
  }
  return [...byDir].map(([dir, configs]) => {
    configs.sort((a, b) => Number(baseName(b.file) === 'shopify.app.toml') - Number(baseName(a.file) === 'shopify.app.toml') || (a.file < b.file ? -1 : 1));
    const hosts = new Map<string, Evidence>();
    for (const config of configs) {
      const url = first(config, '', 'application_url');
      const host = url && hostOf(url.values[0]);
      if (host && !hosts.has(host)) hosts.set(host, ctx.evidenceAtLine(config.file, url.line));
    }
    const names = configs.map((c) => first(c, '', 'name')?.values[0]).filter(Boolean);
    const name = names[0] ?? (dir ? baseName(dir) : ctx.rootName);
    const system = emit.node({
      id: `shopify:system:${dir || '.'}`,
      kind: 'system',
      name: `Shopify app ${name}`,
      file: configs[0].file,
      line: 1,
      attrs: { configs: configs.length, ...(hosts.size ? { hosts: [...hosts.keys()].sort() } : {}) },
    });
    return { dir, configs, system, hosts };
  });
}

/** The routes of the app: their nodes (the same ids the react-router pack makes) and a table to look paths up in. */
function appRoutes(emit: PackEmitter, app: App, routers: readonly RouterApp[]): { table: RouteTable; served: boolean } {
  const table = new RouteTable();
  let served = false;
  for (const router of routers.filter((r) => under(r.dir, app.dir))) {
    const nodes = routeNodes(router);
    router.routes.forEach((route, i) => {
      for (const node of nodes[i]) {
        served = true;
        emit.node({
          id: node.id,
          kind: node.kind,
          name: node.name,
          file: route.file,
          line: route.line,
          parent: app.system,
          attrs: node.kind === 'endpoint' ? { method: node.name.split(' ')[0], path: route.path, servedPath: route.path } : { route: route.path },
        });
        if (node.kind !== 'layout' && node.methods.includes('POST')) table.add(route.segments, node.id);
        // at the app's own address; the unhosted registration stays for calls through a variable
        for (const host of app.hosts.keys()) for (const method of node.methods) emit.endpoint({ nodeId: node.id, method, path: route.path, host });
      }
    });
  }
  return { table, served };
}

function webhooks(ctx: PackContext, emit: PackEmitter, app: App, table: RouteTable, served: boolean): void {
  const seen = new Map<string, { topics: Set<string>; site: Evidence }>();
  for (const config of app.configs) {
    for (const uri of config.entries.filter((e) => e.table === 'webhooks.subscriptions' && e.key === 'uri')) {
      let path = uri.values[0];
      if (/^https?:\/\//.test(path)) {
        const host = hostOf(path);
        if (!host || !app.hosts.has(host)) continue;
        path = new URL(path).pathname;
      }
      // pubsub:// and arn: addresses leave the app
      if (!path.startsWith('/')) continue;
      const topics = config.entries.filter((e) => e.block === uri.block && /^(compliance_)?topics$/.test(e.key)).flatMap((e) => e.values);
      const known = seen.get(path) ?? { topics: new Set<string>(), site: ctx.evidenceAtLine(config.file, uri.line) };
      topics.forEach((t) => known.topics.add(t));
      seen.set(path, known);
    }
  }
  if (!seen.size) return;
  const shopify = emit.node(ctx.service('@shopify/shopify-api'));
  for (const [path, hook] of seen) {
    const topics = [...hook.topics].sort();
    const found = table.resolve(path, false);
    if (found.kind === 'match') {
      for (const to of found.ids) emit.link({ kind: 'webhook', from: shopify, to, evidence: [hook.site], ...(topics.length ? { attrs: { topics, path } } : { attrs: { path } }) });
    } else if (found.kind === 'unknown' && served) {
      emit.issue({ kind: 'shopify/unknown-webhook', severity: 'warn', message: `The webhook ${topics.join(', ') || path} is sent to ${path}, which no route answers`, target: path, node: app.system, ...hook.site });
    }
  }
}

function extensions(ctx: PackContext, emit: PackEmitter, app: App): void {
  for (const file of ctx.glob(join(app.dir, 'extensions/*/shopify*.toml'))) {
    const config = { file, entries: readToml(ctx.readText(file) ?? '') };
    const value = (key: string) => config.entries.find((e) => e.key === key && /^(extensions)?$/.test(e.table))?.values[0];
    const folder = dirName(file);
    emit.node({
      id: `shopify:extension:${folder}`,
      kind: 'app',
      name: `extension ${value('handle') ?? value('name') ?? baseName(folder)}`,
      parent: app.system,
      file,
      line: 1,
      entity: folderEntity(ctx, folder),
      ...(value('type') ? { attrs: { type: value('type')! } } : {}),
    });
  }
}

/** "query Name($a: ID!) { products(first: 1) {…" -> reads products. */
function operation(text: string): { write: boolean; field: string; name?: string } | undefined {
  const source = text.replace(/#[^\n]*/g, '').trim();
  const head = /^(query|mutation)\b\s*([A-Za-z_]\w*)?\s*(\([^)]*\))?[^{]*\{|^\{/.exec(source);
  if (!head) return undefined;
  const field = /^\s*(?:[A-Za-z_]\w*\s*:\s*)?([A-Za-z_]\w*)/.exec(source.slice(head[0].length))?.[1];
  return field ? { write: head[1] === 'mutation', field, ...(head[2] ? { name: head[2] } : {}) } : undefined;
}

function graphql(ctx: PackContext, emit: PackEmitter, rel: string): void {
  const { ts } = ctx;
  const sf = ctx.ast(rel);
  if (!sf) return;
  let shopify: string | undefined;
  ctx.walk(sf, (node) => {
    if (!ts.isStringLiteralLike(node) && !ts.isTemplateExpression(node)) return;
    const text = ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map((s) => s.literal.text).join(' ') : node.text;
    const call = node.parent && ts.isCallExpression(node.parent) && node.parent.arguments[0] === node ? node.parent : undefined;
    const sent = !!call && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'graphql';
    if (!sent && !/^\s*#graphql\b/.test(text)) return;
    const found = operation(text);
    if (!found) return;
    shopify ??= emit.node(ctx.service('@shopify/shopify-api'));
    const object = emit.node({ id: `shopify:object:${found.field}`, kind: 'object', name: found.field, parent: shopify });
    const site = ctx.evidenceAt(sf, node);
    emit.linkFromSite({ kind: found.write ? 'writes' : 'reads', to: object, site, evidence: [site], ...(found.name ? { attrs: { operation: found.name } } : {}) });
  });
}

const found = new WeakMap<PackContext, App[]>();

const pack: LayPack = {
  name: 'shopify',
  after: ['react-router'],
  detect(ctx) {
    const config = configFiles(ctx)[0];
    if (config) return { applies: true, reason: config };
    const pkg = ctx.packages.find(isShopify);
    return pkg ? { applies: true, reason: `a Shopify package in ${pkg.dir ? `${pkg.dir}/` : ''}package.json` } : { applies: false, reason: 'no shopify.app.toml and no Shopify package' };
  },
  extract(ctx, emit) {
    const apps = emitApps(ctx, emit);
    const routers = apps.length ? reactRouterApps(ctx) : [];
    for (const app of apps) {
      const { table, served } = appRoutes(emit, app, routers);
      webhooks(ctx, emit, app, table, served);
      extensions(ctx, emit, app);
    }
    const dirs = [...apps.map((a) => a.dir), ...ctx.packages.filter(isShopify).map((p) => p.dir)];
    for (const rel of filesWith(ctx, /graphql/)) if (dirs.some((dir) => under(rel, dir))) graphql(ctx, emit, rel);
    found.set(ctx, apps);
  },
  finalize(ctx, emit, system) {
    // a call to the app's address that no route matched: the stranger it was drawn to is the app itself
    for (const app of found.get(ctx) ?? []) {
      for (const [host, site] of app.hosts) {
        const external = ctx.service(host).id;
        if (system.node(external)) emit.link({ kind: 'connects', from: external, to: app.system, evidence: [site] });
      }
    }
    found.delete(ctx);
  },
};

export default pack;
