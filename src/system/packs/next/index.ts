/**
 * Next.js pack (app router and pages router): one "system" node per app package, "screen" nodes for
 * pages, "layout" nodes that parent them, "endpoint" nodes for route handlers and pages/api, and
 * "navigates" links from next/link <Link>, the router hooks, redirect() and permanentRedirect().
 * A static href that nothing serves is a next/unknown-route.
 *
 * Paths that work without a page are not reported: next.config redirects and rewrites (literal
 * redirects are followed), files under public/, metadata files, paths the middleware compares against.
 * With a middleware that rewrites, unknown routes are warnings: a rewrite can serve them.
 *
 * Not seen: wrapped navigation (a project Link component, next-intl createNavigation) and data-driven
 * hrefs (<Link href={item.href}>).
 */
import ts from 'typescript';
import { compareStrings } from '../../../model/types.js';
import { definePack, type IssueSeverity, type PackContext, type PackEmitter } from '../../types.js';
import {
  type App,
  HTTP_METHODS,
  appFiles,
  appName,
  appsWith,
  baseName,
  defaultExportLine,
  dirName,
  emitEndpoints,
  exportedNames,
  fileEntity,
  isTestFile,
  join,
  navigate,
  packageAnchor,
  under,
} from '../expo-router/common.js';
import { type NavSpec, navigationSites, unwrap } from '../expo-router/hrefs.js';
import { RouteTable, type Segment, groupedPath, groupsOf, parseSegment, routePath, sourceSegments } from '../expo-router/routes.js';

const SPEC: NavSpec = {
  routerHooks: [
    { module: 'next/navigation', name: 'useRouter' },
    { module: 'next/router', name: 'useRouter' },
  ],
  routerObjects: [{ module: 'next/router', name: 'default' }],
  methods: ['push', 'replace'],
  jsx: [{ module: 'next/link', name: 'default', attr: 'href' }],
  calls: [
    { module: 'next/navigation', name: 'redirect' },
    { module: 'next/navigation', name: 'permanentRedirect' },
  ],
};

const DEFAULT_EXTENSIONS = ['tsx', 'ts', 'jsx', 'js'];
const CODE = /\.(tsx|ts|jsx|js|mjs|cjs|mts)$/;

// ---------------------------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------------------------

interface Redirect {
  source: string;
  destination: string;
  /** Has "has"/"missing" conditions, so it does not always apply. */
  conditional: boolean;
}

interface NextConfig {
  basePath: string;
  extensions: string[];
  redirects: Redirect[];
}

function propertyName(p: ts.ObjectLiteralElementLike): string | undefined {
  return p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : undefined;
}

const literal = (e: ts.Expression): string | undefined => {
  const u = unwrap(e);
  return ts.isStringLiteral(u) || ts.isNoSubstitutionTemplateLiteral(u) ? u.text : undefined;
};

function relativeModule(ctx: PackContext, from: string, spec: string): string | undefined {
  if (!spec.startsWith('.')) return undefined;
  const parts = dirName(from).split('/').filter(Boolean);
  for (const seg of spec.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  const base = parts.join('/');
  const candidates = [base, ...['.js', '.mjs', '.cjs', '.ts'].map((x) => base + x), ...['.js', '.mjs', '.ts'].map((x) => `${base}/index${x}`)];
  return candidates.find((c) => CODE.test(c) && ctx.readText(c) !== undefined);
}

/** Read next.config and the local modules it imports, statically: nothing is executed. */
function readConfig(ctx: PackContext, app: App): NextConfig {
  const out: NextConfig = { basePath: '', extensions: DEFAULT_EXTENSIONS, redirects: [] };
  const main = ['js', 'mjs', 'ts', 'cjs', 'mts'].map((x) => join(app.dir, `next.config.${x}`)).find((f) => ctx.readText(f) !== undefined);
  if (!main) return out;
  const queue: Array<[string, number]> = [[main, 0]];
  const seen = new Set<string>([main]);
  const follow = (from: string, spec: string, depth: number) => {
    const next = depth < 2 ? relativeModule(ctx, from, spec) : undefined;
    if (next && !seen.has(next)) {
      seen.add(next);
      queue.push([next, depth + 1]);
    }
  };
  for (let i = 0; i < queue.length; i++) {
    const [file, depth] = queue[i];
    const sf = ctx.ast(file);
    if (!sf) continue;
    const pairs = /redirect|rewrite/i.test(baseName(file)) && file !== main;
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) follow(file, node.moduleSpecifier.text, depth);
      if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) {
        const callee = node.expression;
        if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) follow(file, node.arguments[0].text, depth);
      }
      if (ts.isObjectLiteralExpression(node)) {
        const props = new Map<string, ts.Expression>();
        for (const p of node.properties) {
          const name = propertyName(p);
          if (name && ts.isPropertyAssignment(p)) props.set(name, p.initializer);
        }
        const source = props.has('source') ? literal(props.get('source')!) : undefined;
        const destination = props.has('destination') ? literal(props.get('destination')!) : undefined;
        if (source?.startsWith('/') && props.has('destination')) {
          out.redirects.push({ source, destination: destination ?? '', conditional: props.has('has') || props.has('missing') });
        }
        const base = file === main && props.has('basePath') ? literal(props.get('basePath')!) : undefined;
        if (base?.startsWith('/')) out.basePath = base.replace(/\/$/, '');
        const extensions = file === main ? props.get('pageExtensions') : undefined;
        if (extensions && ts.isArrayLiteralExpression(extensions)) {
          const list = extensions.elements.map(literal).filter((e): e is string => !!e);
          if (list.length) out.extensions = list;
        }
      }
      // redirect tables written as ['/from', '/to'] pairs
      if (pairs && ts.isArrayLiteralExpression(node) && node.elements.length === 2) {
        const [source, destination] = node.elements.map(literal);
        if (source?.startsWith('/') && destination !== undefined) out.redirects.push({ source, destination, conditional: false });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}

interface Middleware {
  rewrites: boolean;
  /** String literals it compares a value against: paths it handles itself. */
  paths: string[];
}

function readMiddleware(ctx: PackContext, app: App): Middleware {
  const out: Middleware = { rewrites: false, paths: [] };
  for (const name of ['middleware', 'proxy', 'src/middleware', 'src/proxy']) {
    for (const ext of ['ts', 'js', 'mjs']) {
      const file = join(app.dir, `${name}.${ext}`);
      const sf = ctx.ast(file);
      if (!sf) continue;
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
          const callee = node.expression;
          const called = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
          if (called === 'rewrite' || /^create(I18n)?Middleware$/.test(called)) out.rewrites = true;
        }
        if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken || node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken)) {
          for (const side of [node.left, node.right]) {
            const text = literal(side);
            if (text?.startsWith('/')) out.paths.push(text);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------

interface Found {
  app: App;
  appDir?: string;
  pagesDir?: string;
  config: NextConfig;
  routes: Route[];
}

interface Route {
  kind: 'screen' | 'layout' | 'api';
  file: string;
  router: 'app' | 'pages';
  /** Raw directory names below the router root (app router): what layouts nest by. */
  dirs: string[];
  /** URL segments as written, groups included. */
  parts: string[];
  /** Parallel-route slot: an extra view of its parent's URL. */
  slot: boolean;
  notFound: boolean;
}

const INTERCEPT = /^\(\.{1,3}\)/;

function routeSegments(parts: readonly string[]): Segment[] {
  return parts.map((p) => parseSegment(p.replace(/^%5F/i, '_')));
}

function discover(ctx: PackContext, appDir: string | undefined, pagesDir: string | undefined, extensions: readonly string[]): Route[] {
  const files = ctx.glob('**/*').filter((f) => !f.endsWith('.d.ts'));
  const extensionOf = (name: string) => [...extensions].sort((a, b) => b.length - a.length).find((x) => name.endsWith('.' + x));
  const out: Route[] = [];
  for (const file of files) {
    for (const [router, dir] of [['app', appDir], ['pages', pagesDir]] as const) {
      if (!dir || !under(file, dir)) continue;
      const rel = file.slice(dir.length + 1);
      if (isTestFile(rel)) continue;
      const dirs = rel.split('/');
      const last = dirs.pop()!;
      const ext = extensionOf(last);
      if (!ext) continue;
      const name = last.slice(0, -(ext.length + 1));
      if (router === 'app') {
        if (name !== 'page' && name !== 'layout' && name !== 'route') continue;
        if (dirs.some((d) => d.startsWith('_') || INTERCEPT.test(d))) continue;
        out.push({
          kind: name === 'page' ? 'screen' : name === 'layout' ? 'layout' : 'api',
          file,
          router,
          dirs,
          parts: dirs.filter((d) => !d.startsWith('@')),
          slot: dirs.some((d) => d.startsWith('@')),
          notFound: false,
        });
      } else {
        if (!dirs.length && /^_(app|document|error)$/.test(name)) continue;
        const parts = name === 'index' ? [...dirs] : [...dirs, name];
        out.push({
          kind: dirs[0] === 'api' ? 'api' : 'screen',
          file,
          router,
          dirs,
          parts,
          slot: false,
          notFound: !dirs.length && (name === '404' || name === '500'),
        });
      }
    }
  }
  return out.sort((a, b) => compareStrings(a.file, b.file));
}

function findApps(ctx: PackContext): Found[] {
  const out: Found[] = [];
  const all = ctx.glob('**/*');
  const exists = (dir: string) => all.some((f) => under(f, dir));
  for (const app of appsWith(ctx, 'next')) {
    const config = readConfig(ctx, app);
    // a root app/ or pages/ wins over src/
    const appDir = [join(app.dir, 'app'), join(app.dir, 'src/app')].find(exists);
    const pagesDir = [join(app.dir, 'pages'), join(app.dir, 'src/pages')].find(exists);
    const routes = discover(ctx, appDir, pagesDir, config.extensions);
    if (routes.length) out.push({ app, appDir, pagesDir, config, routes });
  }
  return out;
}

/** Files the app router turns into URLs without being pages. */
function addMetadataPaths(ctx: PackContext, table: RouteTable, appDir: string): void {
  const served: Record<string, string> = { sitemap: 'sitemap.xml', robots: 'robots.txt', manifest: 'manifest.webmanifest' };
  for (const file of ctx.glob('**/*')) {
    if (!under(file, appDir)) continue;
    const name = baseName(file);
    const stem = name.slice(0, name.indexOf('.'));
    const prefix = routePath(routeSegments(dirName(file.slice(appDir.length + 1)).split('/').filter(Boolean))).replace(/\/$/, '');
    if (served[stem]) {
      table.addKnownPath(`${prefix}/${served[stem]}`);
      table.addKnownPath(`${prefix}/${name}`);
    } else if (/^(favicon|icon|apple-icon|opengraph-image|twitter-image)\d*$/.test(stem)) {
      table.addKnownPath(`${prefix}/${CODE.test(name) ? stem : name}`);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------------------------

function handlersOf(ctx: PackContext, route: Route): Array<{ method: string; node?: ts.Node }> {
  const sf = route.router === 'app' ? ctx.ast(route.file) : undefined;
  const found = sf
    ? exportedNames(sf)
        .filter((e) => HTTP_METHODS.includes(e.name))
        .map((e) => ({ method: e.name, node: e.node }))
    : [];
  return found.length ? found : [{ method: '*' }];
}

function extractApp(ctx: PackContext, emit: PackEmitter, found: Found, apps: readonly Found[]): void {
  const { app, config, routes } = found;
  const system = emit.node({
    id: `next:system:${app.dir || '.'}`,
    kind: 'system',
    name: `Next app ${appName(ctx, app)}`,
    file: join(app.dir, 'package.json'),
    line: 1,
    entity: packageAnchor(ctx, app.dir),
    attrs: {
      framework: 'next',
      routers: [...(routes.some((r) => r.router === 'app') ? ['app'] : []), ...(routes.some((r) => r.router === 'pages') ? ['pages'] : [])],
      ...(config.basePath ? { basePath: config.basePath } : {}),
    },
  });
  const served = (path: string) => (config.basePath && path === '/' ? config.basePath : config.basePath + path);

  const table = new RouteTable();
  const middleware = readMiddleware(ctx, app);
  for (const path of middleware.paths) table.tolerate(path);
  for (const r of config.redirects) {
    const segments = sourceSegments(r.source);
    const exact = segments.every((s) => s.kind === 'static');
    if (exact && !r.conditional && r.destination) table.addRedirect(r.source, r.destination);
    else if (segments.some((s) => s.kind === 'static')) table.addKnown(segments);
  }
  const publicDir = join(app.dir, 'public');
  for (const file of ctx.glob('**/*')) if (under(file, publicDir)) table.addKnownPath(file.slice(publicDir.length));
  if (found.appDir) addMetadataPaths(ctx, table, found.appDir);

  const layouts = new Map<string, string>();
  const parentAt = (dirs: readonly string[], depth: number): string => {
    for (let i = depth; i >= 0; i--) {
      const hit = layouts.get(dirs.slice(0, i).join('/'));
      if (hit) return hit;
    }
    return system;
  };
  const byFile = new Map<string, Route>();
  for (const route of routes) byFile.set(route.file, route);

  const layoutRoutes = routes.filter((r) => r.kind === 'layout').sort((a, b) => a.dirs.length - b.dirs.length || compareStrings(a.file, b.file));
  for (const route of layoutRoutes) {
    const segments = routeSegments(route.dirs);
    const grouped = groupedPath(segments);
    const id = emit.node({
      id: `next:layout:${app.keyPrefix}${grouped}`,
      kind: 'layout',
      name: `layout ${grouped}`,
      file: route.file,
      line: defaultExportLine(ctx, route.file),
      entity: fileEntity(ctx, route.file),
      parent: parentAt(route.dirs, route.dirs.length - 1),
      attrs: { route: served(routePath(routeSegments(route.parts))) },
    });
    layouts.set(route.dirs.join('/'), id);
  }

  const screens = routes.filter((r) => r.kind === 'screen');
  const shared = new Map<string, number>();
  for (const r of screens) {
    const path = routePath(routeSegments(r.parts));
    shared.set(path, (shared.get(path) ?? 0) + 1);
  }
  const used = new Set<string>();
  // main pages take the plain path; parallel-route slots are named by their folders
  for (const route of [...screens].sort((a, b) => Number(a.slot) - Number(b.slot) || compareStrings(a.file, b.file))) {
    const segments = routeSegments(route.parts);
    const path = routePath(segments);
    let key = shared.get(path)! > 1 && (route.slot || groupsOf(segments).length) ? groupedPath(routeSegments(route.slot ? route.dirs : route.parts)) : path;
    if (used.has(key)) key = `${key} [${route.file.slice(app.dir ? app.dir.length + 1 : 0)}]`;
    used.add(key);
    const id = emit.node({
      id: `next:screen:${app.keyPrefix}${key}`,
      kind: 'screen',
      name: key,
      file: route.file,
      line: defaultExportLine(ctx, route.file),
      entity: fileEntity(ctx, route.file),
      parent: route.router === 'app' ? parentAt(route.dirs, route.dirs.length) : system,
      attrs: { route: served(path), router: route.router, ...(route.notFound ? { notFound: true } : {}) },
    });
    if (!route.notFound) table.add(segments, id, route.slot ? 1 : 0);
  }

  for (const route of routes.filter((r) => r.kind === 'api')) {
    const segments = routeSegments(route.parts);
    const path = routePath(segments);
    const ids = emitEndpoints(ctx, emit, {
      pack: 'next',
      app,
      file: route.file,
      route: path,
      servedPath: served(path),
      handlers: handlersOf(ctx, route),
      parent: system,
    });
    table.add(segments, ids[0]);
  }

  const severity: IssueSeverity = middleware.rewrites ? 'warn' : 'error';
  for (const file of appFiles(ctx.sourceFiles, app, apps.map((a) => a.app))) {
    if (!/['"]next\/(link|router|navigation)['"]/.test(ctx.readText(file) ?? '')) continue;
    const sf = ctx.ast(file);
    if (!sf) continue;
    const own = byFile.get(file);
    for (const site of navigationSites(sf, SPEC)) {
      navigate(emit, {
        site: ctx.evidenceAt(sf, site.node),
        via: site.via,
        values: site.values,
        table,
        severity,
        fromGroups: own ? groupsOf(routeSegments(own.parts)) : [],
      });
    }
  }
}

export default definePack({
  name: 'next',
  version: '1.0.0',
  description: 'Pages, layouts, route handlers and navigation of Next.js apps',
  detect(ctx) {
    const apps = findApps(ctx);
    return apps.length
      ? { applies: true, reason: `next with routes in ${apps.flatMap((a) => [a.appDir, a.pagesDir]).filter(Boolean).join(', ')}` }
      : { applies: false, reason: 'no package with a next dependency and an app/ or pages/ directory' };
  },
  extract(ctx, emit) {
    const apps = findApps(ctx);
    for (const found of apps) extractApp(ctx, emit, found, apps);
  },
});
