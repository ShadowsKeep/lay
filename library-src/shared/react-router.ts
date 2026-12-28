/**
 * The routes of React Router apps, read without running them. Framework mode: app/routes.ts, written
 * out or by the file names of flatRoutes(). Library mode: <Route> elements and createBrowserRouter().
 * The Shopify pack reads the same list, to say which of them an app's public address serves.
 */
import type ts from 'typescript';
import { type Segment, parseSegment, routePath } from '../../src/system/packs/expo-router/routes.js';
import type { PackContext, PackageInfo } from '../../src/system/types.js';
import { baseName, dirName, filesWith, imports, isTestFile, join, literal, nameOf, props, resolveFile, under } from './ast.js';

export interface Route {
  /** The module of the route, or the file that writes it when its component is in no file of its own. */
  file: string;
  line: number;
  /** The file is the route's own: code in it belongs to the route. */
  own: boolean;
  segments: Segment[];
  /** URL path with [parameters]. */
  path: string;
  /** Index into the app's routes. */
  parent?: number;
  layout: boolean;
  /** It draws something. A route that only loads or acts is an HTTP endpoint. */
  page: boolean;
  methods: Array<'GET' | 'POST'>;
}

export interface RouterApp {
  pkg: PackageInfo;
  dir: string;
  keyPrefix: string;
  framework: boolean;
  routes: Route[];
}

const CODE = /\.(tsx|ts|jsx|js)$/;
const LIBRARIES = ['react-router', 'react-router-dom', '@remix-run/react', '@remix-run/node'];

const depends = (pkg: PackageInfo, name: string): boolean => pkg.deps.includes(name);
export const isRouterPackage = (pkg: PackageInfo): boolean =>
  !/(^|\/)(__tests__|__fixtures__|fixtures)(\/|$)/.test(pkg.dir) && ['react-router', 'react-router-dom', '@react-router/dev'].some((name) => depends(pkg, name));

/** "$id" -> "[id]", ":id" -> "[id]", "*" -> a catch-all. */
function segment(written: string): Segment {
  if (written === '*' || written === '$') return parseSegment('[[...splat]]');
  const optional = written.endsWith('?');
  const bare = optional ? written.slice(0, -1) : written;
  if (bare.startsWith(':') || bare.startsWith('$')) return parseSegment(optional ? `[[...${bare.slice(1)}]]` : `[${bare.slice(1)}]`);
  return optional ? { kind: 'group', value: `(${bare})` } : { kind: 'static', value: bare };
}

const segmentsOf = (path: string): Segment[] => path.split('/').filter(Boolean).map(segment);

function exportsOf(ctx: PackContext, file: string): { page: boolean; methods: Route['methods']; line: number } {
  const { ts } = ctx;
  const sf = ctx.ast(file);
  const names = new Set<string>();
  let line = 1;
  for (const st of sf?.statements ?? []) {
    const modifiers = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
    const exported = !!modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isExportAssignment(st) || modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) {
      names.add('default');
      line = ctx.evidenceAt(sf!, st).line;
    } else if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause)) {
      for (const el of st.exportClause.elements) names.add(el.name.text);
    } else if (exported && ts.isFunctionDeclaration(st) && st.name) names.add(st.name.text);
    else if (exported && ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) names.add(d.name.text);
        else for (const el of d.name.elements) if (!ts.isOmittedExpression(el) && ts.isIdentifier(el.name)) names.add(el.name.text);
      }
    }
  }
  const methods: Route['methods'] = [...(names.has('loader') ? ['GET' as const] : []), ...(names.has('action') ? ['POST' as const] : [])];
  return { page: names.has('default') || !methods.length, methods, line };
}

function route(ctx: PackContext, file: string, segments: Segment[], parent: number | undefined): Route {
  return { file, own: true, segments, path: routePath(segments), parent, layout: false, ...exportsOf(ctx, file) };
}

/** "app.products.$id" split at the dots that are not in "[.]". */
function nameParts(name: string): string[] {
  return name.match(/(\[[^\]]*\]|[^.[\]])+/g) ?? [];
}

/** The file names of @react-router/fs-routes: dots nest, "$" is a parameter, "_x" is not in the URL. */
function flatRoutes(ctx: PackContext, appDir: string, folder: string, out: Route[], parent: number | undefined, prefix: Segment[]): void {
  const root = join(appDir, folder);
  const found = new Map<string, string>();
  for (const file of ctx.glob(`${root}/**/*`)) {
    const rel = file.slice(root.length + 1).split('/');
    if (!CODE.test(file) || file.endsWith('.d.ts') || isTestFile(file)) continue;
    if (rel.length === 1) found.set(rel[0].replace(CODE, ''), file);
    else if (rel.length === 2 && /^(route|index)\.(tsx|ts|jsx|js)$/.test(rel[1])) found.set(rel[0], file);
  }
  const names = [...found.keys()].sort((a, b) => nameParts(a).length - nameParts(b).length || (a < b ? -1 : 1));
  const made = new Map<string, number>();
  for (const name of names) {
    const parts = nameParts(name);
    let above: number | undefined;
    for (let i = parts.length - 1; i > 0 && above === undefined; i--) above = made.get(parts.slice(0, i).join('.'));
    const segments = parts.flatMap((part): Segment[] => {
      if (part.startsWith('_')) return [];
      const written = part.replace(/_$/, '');
      const escaped = /^\[(.*)\]$/.exec(written);
      if (escaped) return [{ kind: 'static', value: escaped[1] }];
      const optional = /^\((.*)\)$/.exec(written);
      return [segment(optional ? `${optional[1]}?` : written.replace(/\[(.*?)\]/g, '$1'))];
    });
    made.set(name, out.length);
    out.push(route(ctx, found.get(name)!, [...prefix, ...segments], above ?? parent));
  }
}

/** The calls of app/routes.ts: route(), index(), layout(), prefix(), flatRoutes(). */
function configRoutes(ctx: PackContext, appDir: string, config: string, out: Route[]): void {
  const { ts } = ctx;
  const sf = ctx.ast(config);
  if (!sf) return;
  const bound = imports(ctx, sf);
  const consts = new Map<string, ts.Expression>();
  for (const st of sf.statements) {
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) consts.set(d.name.text, d.initializer);
  }
  const seen = new Set<ts.Node>();
  const read = (expr: ts.Expression, prefix: Segment[], parent: number | undefined): void => {
    if (ts.isAwaitExpression(expr) || ts.isParenthesizedExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isAsExpression(expr)) return read(expr.expression, prefix, parent);
    if (ts.isSpreadElement(expr)) return read(expr.expression, prefix, parent);
    if (ts.isArrayLiteralExpression(expr)) return expr.elements.forEach((e) => read(e, prefix, parent));
    if (ts.isIdentifier(expr)) {
      const value = consts.get(expr.text);
      if (value && !seen.has(value)) {
        seen.add(value);
        read(value, prefix, parent);
      }
      return;
    }
    if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression)) return;
    const from = bound.get(expr.expression.text);
    const [a, b, c] = expr.arguments;
    if (from?.module === '@react-router/fs-routes') {
      const folder = literal(ctx, props(ctx, a).get('rootDirectory')) ?? 'routes';
      return flatRoutes(ctx, appDir, folder, out, parent, prefix);
    }
    if (from?.module !== '@react-router/dev/routes') return;
    const add = (spec: ts.Expression | undefined, segments: Segment[]): number | undefined => {
      const written = literal(ctx, spec);
      const file = written === undefined ? undefined : join(appDir, written.replace(/^\.\//, ''));
      if (!file || ctx.readText(file) === undefined) return undefined;
      out.push(route(ctx, file, segments, parent));
      return out.length - 1;
    };
    if (from.name === 'index') add(a, prefix);
    else if (from.name === 'prefix') {
      const path = literal(ctx, a);
      if (path !== undefined && b) read(b, [...prefix, ...segmentsOf(path)], parent);
    } else if (from.name === 'layout') {
      const made = add(a, prefix);
      const children = b && ts.isArrayLiteralExpression(b) ? b : c;
      if (children) read(children, prefix, made ?? parent);
    } else if (from.name === 'route') {
      const path = literal(ctx, a);
      const segments = [...prefix, ...segmentsOf(path ?? '')];
      const made = add(b, segments);
      const children = expr.arguments.slice(2).find((x) => ts.isArrayLiteralExpression(x));
      if (children) read(children, segments, made ?? parent);
    }
  };
  for (const st of sf.statements) if (ts.isExportAssignment(st)) read(st.expression, [], undefined);
}

/** The file a component of this module lives in: imported, or loaded with lazy(). */
function componentFiles(ctx: PackContext, sf: ts.SourceFile, file: string): Map<string, string> {
  const { ts } = ctx;
  const out = new Map<string, string>();
  for (const [local, binding] of imports(ctx, sf)) {
    const target = resolveFile(ctx, file, binding.module);
    if (target) out.set(local, target);
  }
  ctx.walk(sf, (node) => {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return;
    const loaded = /\blazy\s*\([\s\S]*?\bimport\s*\(\s*['"]([^'"]+)['"]/.exec(node.initializer.getText(sf));
    const target = loaded && resolveFile(ctx, file, loaded[1]);
    if (target) out.set(node.name.text, target);
  });
  return out;
}

/** <Route path element> and route objects, in any file of the app. */
function libraryRoutes(ctx: PackContext, file: string, out: Route[]): void {
  const { ts } = ctx;
  const sf = ctx.ast(file);
  if (!sf) return;
  const bound = imports(ctx, sf);
  const from = (local: string, name: string) => {
    const b = bound.get(local);
    return !!b && LIBRARIES.includes(b.module) && b.name === name;
  };
  const files = componentFiles(ctx, sf, file);

  /** The component drawn by element={…} or Component={…}: the innermost one that has a file. */
  const drawn = (expr: ts.Node | undefined): string | undefined => {
    if (!expr) return undefined;
    if (ts.isIdentifier(expr)) return files.get(expr.text);
    const tags: string[] = [];
    const visit = (node: ts.Node): void => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) tags.push(node.tagName.text);
      ts.forEachChild(node, visit);
    };
    visit(expr);
    return tags.reverse().map((t) => files.get(t)).find(Boolean);
  };

  const add = (at: ts.Node, component: ts.Node | undefined, path: string | undefined, prefix: Segment[], parent: number | undefined, children: boolean): { index: number; segments: Segment[] } => {
    const segments = path === undefined ? prefix : path.startsWith('/') ? segmentsOf(path) : [...prefix, ...segmentsOf(path)];
    const target = drawn(component);
    out.push({
      file: target ?? file,
      line: target ? 1 : ctx.evidenceAt(sf, at).line,
      own: !!target,
      segments,
      path: routePath(segments),
      parent,
      layout: children,
      page: true,
      methods: [],
    });
    return { index: out.length - 1, segments };
  };

  const objects = (list: ts.Node, prefix: Segment[], parent: number | undefined): void => {
    if (!ts.isArrayLiteralExpression(list)) return;
    for (const item of list.elements) {
      const p = props(ctx, item);
      if (!p.size) continue;
      const nested = p.get('children');
      const made = add(item, p.get('element') ?? p.get('Component') ?? p.get('lazy'), literal(ctx, p.get('path')), prefix, parent, !!nested);
      if (nested) objects(nested, made.segments, made.index);
    }
  };

  const visit = (node: ts.Node, prefix: Segment[], parent: number | undefined): void => {
    const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
    if (opening && ts.isIdentifier(opening.tagName) && from(opening.tagName.text, 'Route')) {
      const attrs = new Map<string, ts.Node | undefined>();
      for (const a of opening.attributes.properties) {
        if (!ts.isJsxAttribute(a)) continue;
        const value = a.initializer && ts.isJsxExpression(a.initializer) ? a.initializer.expression : a.initializer;
        attrs.set(a.name.getText(sf), value);
      }
      const children = ts.isJsxElement(node) && node.children.some((child) => ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child));
      const made = add(opening, attrs.get('element') ?? attrs.get('Component'), literal(ctx, attrs.get('path')), prefix, parent, children);
      ts.forEachChild(node, (child) => visit(child, made.segments, made.index));
      return;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ['createBrowserRouter', 'createHashRouter', 'createMemoryRouter', 'useRoutes'].some((n) => from((node.expression as ts.Identifier).text, n))) {
      const [first] = node.arguments;
      if (first && ts.isArrayLiteralExpression(first)) return objects(first, prefix, parent);
      const name = first && ts.isIdentifier(first) ? nameOf(ctx, first) : undefined;
      const declared = name ? sf.statements.flatMap((st) => (ts.isVariableStatement(st) ? [...st.declarationList.declarations] : [])).find((d) => d.name.getText(sf) === name) : undefined;
      if (declared?.initializer) return objects(declared.initializer, prefix, parent);
    }
    ts.forEachChild(node, (child) => visit(child, prefix, parent));
  };
  visit(sf, [], undefined);
}

export function reactRouterApps(ctx: PackContext): RouterApp[] {
  const out: RouterApp[] = [];
  const packages = ctx.packages.filter(isRouterPackage);
  for (const pkg of packages) {
    const { dir } = pkg;
    const config = ctx.readText(join(dir, 'react-router.config.ts')) ?? '';
    const appDir = join(dir, /\bappDirectory\s*:\s*['"]([^'"]+)['"]/.exec(config)?.[1].replace(/^\.\//, '') ?? 'app');
    const routesFile = ['ts', 'js'].map((x) => join(appDir, `routes.${x}`)).find((f) => ctx.readText(f) !== undefined);
    const routes: Route[] = [];
    const framework = depends(pkg, '@react-router/dev') && !!routesFile;
    if (framework) configRoutes(ctx, appDir, routesFile!, routes);
    else {
      const nested = packages.filter((p) => p !== pkg && under(p.dir, dir)).map((p) => p.dir);
      for (const file of filesWith(ctx, /<Route\b|create(Browser|Hash|Memory)Router|useRoutes/)) {
        if (under(file, dir) && !nested.some((n) => under(file, n))) libraryRoutes(ctx, file, routes);
      }
    }
    if (!routes.length) continue;
    routes.forEach((r) => {
      if (r.parent !== undefined) routes[r.parent].layout = true;
    });
    out.push({ pkg, dir, keyPrefix: dir ? `${dir}:` : '', framework, routes });
  }
  return out;
}

export interface RouteNode {
  id: string;
  kind: 'screen' | 'layout' | 'endpoint';
  name: string;
  /** What an HTTP call reaches it with. */
  methods: string[];
}

/** The nodes of every route, in the order of the app's routes. An endpoint route can have two. */
export function routeNodes(app: RouterApp): RouteNode[][] {
  const used = new Set<string>();
  const take = (id: string, file: string): string => {
    const free = used.has(id) ? `${id} [${file.slice(app.dir ? app.dir.length + 1 : 0)}]` : id;
    used.add(free);
    return free;
  };
  return app.routes.map((r): RouteNode[] => {
    const answers = (method: string) => (method === 'POST' ? ['POST', 'PUT', 'PATCH', 'DELETE'] : ['GET']);
    if (!r.page) {
      return r.methods.map((method) => ({
        id: take(`react-router:endpoint:${app.keyPrefix}${method} ${r.path}`, r.file),
        kind: 'endpoint',
        name: `${method} ${r.path}`,
        methods: answers(method),
      }));
    }
    const kind = r.layout ? 'layout' : 'screen';
    const name = r.layout ? `layout ${r.path === '/' && r.parent === undefined ? baseName(dirName(r.file)) === 'app' ? '/' : baseName(r.file) : r.path}` : r.path;
    return [{ id: take(`react-router:${kind}:${app.keyPrefix}${r.path}`, r.file), kind, name, methods: r.methods.flatMap(answers) }];
  });
}
