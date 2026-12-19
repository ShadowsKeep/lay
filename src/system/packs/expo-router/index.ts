/**
 * Expo Router pack: one "system" node per app package, a "screen" per route file, "layout" nodes that
 * parent them, "endpoint" nodes for +api routes, and "navigates" links from router calls, <Link> and
 * <Redirect> with static hrefs. A static href that no route can serve is an expo-router/unknown-route.
 *
 * Navigation in a route file belongs to its screen or layout. Navigation in shared components or lib
 * code belongs to whatever owns that code (the app node unless another pack claims it): which screen
 * triggers it is not knowable from the call site.
 *
 * The router root, redirects and rewrites come from app.json and app.config.ts|js, read and not run.
 */
import { compareStrings } from '../../../model/types.js';
import { definePack, type PackContext, type PackEmitter } from '../../types.js';
import { type ConfigValue, readExpoConfig } from '../../runtime/expo-config.js';
import {
  type App,
  HTTP_METHODS,
  appFiles,
  appName,
  appsWith,
  defaultExportLine,
  emitEndpoints,
  exportedNames,
  fileEntity,
  isTestFile,
  join,
  navigate,
  packageAnchor,
  under,
} from './common.js';
import { type NavSpec, navigationSites } from './hrefs.js';
import { RouteTable, type Segment, groupedPath, groupsOf, hrefSegments, parseSegment, routePath } from './routes.js';

const SPEC: NavSpec = {
  routerHooks: [{ module: 'expo-router', name: 'useRouter' }],
  routerObjects: [{ module: 'expo-router', name: 'router' }],
  methods: ['push', 'replace', 'navigate', 'dismissTo'],
  jsx: [
    { module: 'expo-router', name: 'Link', attr: 'href' },
    { module: 'expo-router', name: 'Redirect', attr: 'href' },
  ],
  calls: [],
};

const ROUTE_EXT = /\.(tsx|ts|jsx|js)$/;
const PLATFORM = /\.(ios|android|web|native)$/;

interface AppConfig {
  name?: string;
  root?: string;
  /** Redirects and rewrites; `to` only when written. */
  redirects: Array<{ from: string; to?: string }>;
  /** Some redirects cannot be seen: an href no route serves may still work. */
  quiet: boolean;
  /** The config file that decides, for evidence. */
  file?: string;
}

const writtenText = (value: ConfigValue | undefined): string | undefined => (value?.kind === 'written' ? value.value : undefined);

function appConfig(ctx: PackContext, app: App): AppConfig {
  const config = readExpoConfig(ctx, app.dir);
  const out: AppConfig = { redirects: [], quiet: config.router.unreadable, file: config.files[config.files.length - 1] };
  const name = writtenText(config.name);
  const root = writtenText(config.router.root);
  if (name !== undefined) out.name = name;
  if (root !== undefined) out.root = root;
  for (const redirect of config.router.redirects) {
    const from = writtenText(redirect.source);
    if (from === undefined) out.quiet = true;
    else out.redirects.push({ from, to: writtenText(redirect.destination) });
  }
  return out;
}

/** A redirect out of the app: the app goes to that host. */
function linkRedirect(ctx: PackContext, emit: PackEmitter, system: string, file: string | undefined, to: string): void {
  const host = /^https?:\/\/([^/?#:]+)/i.exec(to)?.[1];
  if (!host || !file) return;
  const line = (ctx.readText(file)?.split('\n').findIndex((l) => l.includes(to)) ?? -1) + 1;
  const id = emit.node(ctx.service(host.toLowerCase()));
  emit.link({ kind: 'navigates', from: system, to: id, evidence: [ctx.evidenceAtLine(file, line || 1)], confidence: 'declared' });
}

/** The router directory: the configured one, else src/app, else app (as Expo CLI picks it). */
function routerRoot(files: readonly string[], app: App, configured: string | undefined): string | undefined {
  const candidates = configured ? [configured.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')] : ['src/app', 'app'];
  return candidates.map((c) => join(app.dir, c)).find((dir) => files.some((f) => under(f, dir)));
}

interface Found {
  app: App;
  root: string;
  config: AppConfig;
}

function findApps(ctx: PackContext): Found[] {
  const files = ctx.glob('**/*.{tsx,ts,jsx,js}');
  const out: Found[] = [];
  for (const app of appsWith(ctx, 'expo-router')) {
    const config = appConfig(ctx, app);
    const root = routerRoot(files, app, config.root);
    if (root !== undefined) out.push({ app, root, config });
  }
  return out;
}

interface Route {
  kind: 'screen' | 'layout' | 'api';
  /** Primary file first, then platform variants. */
  files: string[];
  platforms: string[];
  /** Directory segments below the router root, as written. */
  dirs: string[];
  /** URL segments as written (dirs plus the file name unless it is index or _layout). */
  parts: string[];
  notFound: boolean;
}

function discoverRoutes(ctx: PackContext, root: string): Route[] {
  const routes = new Map<string, Route>();
  for (const file of ctx.glob('**/*.{tsx,ts,jsx,js}')) {
    if (!under(file, root) || file.endsWith('.d.ts')) continue;
    const rel = file.slice(root.length + 1);
    if (isTestFile(rel)) continue;
    const dirs = rel.split('/');
    let name = dirs.pop()!.replace(ROUTE_EXT, '');
    const platform = PLATFORM.exec(name)?.[1];
    if (platform) name = name.slice(0, -(platform.length + 1));
    const api = name.endsWith('+api');
    // Expo does not serve a platform variant of an API route
    if (api && platform) continue;
    if (api) name = name.slice(0, -4);
    if (!api && name.startsWith('+') && name !== '+not-found') continue;
    const kind = api ? 'api' : name === '_layout' ? 'layout' : 'screen';
    const key = `${kind}:${[...dirs, name].join('/')}`;
    let route = routes.get(key);
    if (!route) {
      const parts = kind === 'layout' || name === 'index' ? [...dirs] : [...dirs, name];
      routes.set(key, (route = { kind, files: [], platforms: [], dirs, parts, notFound: name === '+not-found' }));
    }
    if (platform) {
      route.platforms.push(platform);
      route.files.push(file);
    } else route.files.unshift(file);
  }
  return Array.from(routes.values()).sort((a, b) => compareStrings(a.files[0], b.files[0]));
}

/** "(a,b)" puts a route in both groups. */
function variants(parts: readonly string[]): Segment[][] {
  let out: string[][] = [[]];
  for (const part of parts) {
    const list = /^\([^()]*,[^()]*\)$/.test(part) ? part.slice(1, -1).split(',').map((g) => `(${g.trim()})`) : [part];
    out = out.flatMap((prefix) => list.map((p) => [...prefix, p]));
  }
  return out.map((p) => p.map((s) => parseSegment(s, true)));
}

const segmentsOf = (parts: readonly string[]): Segment[] => parts.map((s) => parseSegment(s, true));

function extractApp(ctx: PackContext, emit: PackEmitter, found: Found, apps: readonly Found[]): void {
  const { app, root, config } = found;
  const routes = discoverRoutes(ctx, root);
  if (!routes.length) return;

  const manifest = join(app.dir, 'package.json');
  const system = emit.node({
    id: `expo-router:system:${app.dir || '.'}`,
    kind: 'system',
    name: `Expo app ${config.name ?? appName(ctx, app)}`,
    file: manifest,
    line: 1,
    entity: packageAnchor(ctx, app.dir),
    attrs: { framework: 'expo-router', routerRoot: root },
  });

  const table = new RouteTable();
  table.addKnown(segmentsOf(['_sitemap']));
  for (const { from, to } of config.redirects) {
    table.addKnown(segmentsOf(hrefSegments(from)));
    if (to === undefined) continue;
    if (to.startsWith('/') && !to.startsWith('//') && !`${from}${to}`.includes('[')) table.addRedirect(from, to);
    else linkRedirect(ctx, emit, system, config.file, to);
  }
  if (config.quiet) ctx.log(`${app.dir || '.'}: redirects are computed; unknown routes are not reported for this app`);
  const publicDir = join(app.dir, 'public');
  for (const file of ctx.glob('**/*')) if (under(file, publicDir)) table.addKnownPath(file.slice(publicDir.length));

  // layouts first: screens hang under the nearest one
  const layouts = new Map<string, string>();
  const layoutRoutes = routes.filter((r) => r.kind === 'layout').sort((a, b) => a.dirs.length - b.dirs.length || compareStrings(a.files[0], b.files[0]));
  const parentAt = (dirs: readonly string[], depth: number): string => {
    for (let i = depth; i >= 0; i--) {
      const hit = layouts.get(dirs.slice(0, i).join('/'));
      if (hit) return hit;
    }
    return system;
  };
  /** Route file -> what it is, for navigation inside it. */
  const byFile = new Map<string, { route: Route; id: string }>();
  const remember = (route: Route, id: string) => route.files.forEach((f) => byFile.set(f, { route, id }));
  const attrsOf = (route: Route, path: string): Record<string, string | boolean | string[]> => ({
    route: path,
    ...(route.platforms.length ? { platforms: [...route.platforms].sort(compareStrings) } : {}),
    ...(route.notFound ? { notFound: true } : {}),
  });

  for (const route of layoutRoutes) {
    const segments = segmentsOf(route.dirs);
    const grouped = groupedPath(segments);
    const file = route.files[0];
    const id = emit.node({
      id: `expo-router:layout:${app.keyPrefix}${grouped}`,
      kind: 'layout',
      name: `layout ${grouped}`,
      file,
      line: defaultExportLine(ctx, file),
      entity: fileEntity(ctx, file),
      parent: parentAt(route.dirs, route.dirs.length - 1),
      attrs: attrsOf(route, routePath(segments)),
    });
    layouts.set(route.dirs.join('/'), id);
    remember(route, id);
    for (const v of variants(route.dirs)) table.addFallback(v, id);
  }

  const screens = routes.filter((r) => r.kind === 'screen');
  const shared = new Map<string, number>();
  for (const r of screens) {
    const path = routePath(segmentsOf(r.parts));
    shared.set(path, (shared.get(path) ?? 0) + 1);
  }
  const used = new Set<string>();
  for (const route of screens) {
    const segments = segmentsOf(route.parts);
    const path = routePath(segments);
    // two files can serve one path ("index" and "(tabs)/index"): then the groups tell them apart
    let key = shared.get(path)! > 1 && groupsOf(segments).length ? groupedPath(segments) : path;
    if (used.has(key)) key = `${key} [${route.files[0].slice(root.length + 1)}]`;
    used.add(key);
    const file = route.files[0];
    const id = emit.node({
      id: `expo-router:screen:${app.keyPrefix}${key}`,
      kind: 'screen',
      name: key,
      file,
      line: defaultExportLine(ctx, file),
      entity: fileEntity(ctx, file),
      parent: parentAt(route.dirs, route.dirs.length),
      attrs: attrsOf(route, path),
    });
    remember(route, id);
    // nothing navigates to +not-found on purpose: a path only it would catch is broken
    if (!route.notFound) for (const v of variants(route.parts)) table.add(v, id);
  }

  for (const route of routes.filter((r) => r.kind === 'api')) {
    const file = route.files[0];
    const sf = ctx.ast(file);
    const handlers = sf
      ? exportedNames(sf)
          .filter((e) => HTTP_METHODS.includes(e.name))
          .map((e) => ({ method: e.name, node: e.node }))
      : [];
    const path = routePath(segmentsOf(route.parts));
    const ids = emitEndpoints(ctx, emit, {
      pack: 'expo-router',
      app,
      file,
      route: path,
      servedPath: path,
      handlers: handlers.length ? handlers : [{ method: '*' }],
      parent: system,
    });
    for (const v of variants(route.parts)) table.add(v, ids[0], 1);
  }

  const allApps = apps.map((a) => a.app);
  for (const file of appFiles(ctx.sourceFiles, app, allApps)) {
    if (!ctx.readText(file)?.includes('expo-router')) continue;
    const sf = ctx.ast(file);
    if (!sf) continue;
    const own = byFile.get(file);
    const fromGroups = own ? groupsOf(segmentsOf(own.route.parts)) : [];
    for (const site of navigationSites(sf, SPEC)) {
      navigate(emit, {
        site: ctx.evidenceAt(sf, site.node),
        via: site.via,
        values: site.values,
        table,
        severity: 'error',
        quiet: config.quiet,
        // a platform variant is not the node's anchor, so name the source
        from: own && own.route.files[0] !== file ? own.id : undefined,
        fromGroups,
        relativeTo: own?.route.kind === 'screen' ? '/' + own.route.dirs.join('/') : undefined,
      });
    }
  }
}

export default definePack({
  name: 'expo-router',
  version: '1.0.0',
  description: 'Screens, layouts, API routes and navigation of Expo Router apps',
  detect(ctx) {
    const apps = findApps(ctx);
    return apps.length
      ? { applies: true, reason: `expo-router with route files in ${apps.map((a) => a.root).join(', ')}` }
      : { applies: false, reason: 'no package with an expo-router dependency and a router directory' };
  },
  extract(ctx, emit) {
    const apps = findApps(ctx);
    for (const found of apps) extractApp(ctx, emit, found, apps);
  },
});
