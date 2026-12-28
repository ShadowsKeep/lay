/**
 * React Router on lay's system map: a node for every page, layout and loader or action route, and the
 * links of <Link>, <NavLink>, navigate() and redirect() between them. A link that no route serves is
 * a react-router/unknown-route.
 */
import type ts from 'typescript';
import { HOLE, RouteTable } from '../../src/system/packs/expo-router/routes.js';
import type { LayPack, PackContext, PackEmitter } from '../../src/system/types.js';
import { fileEntity, filesWith, imports, join, props, under } from '../shared/ast.js';
import { type RouterApp, isRouterPackage, reactRouterApps, routeNodes } from '../shared/react-router.js';

const LIBRARIES = ['react-router', 'react-router-dom', '@remix-run/react', '@remix-run/node'];

function emitRoutes(ctx: PackContext, emit: PackEmitter, app: RouterApp): RouteTable {
  const { dir } = app;
  const entity = (dir ? [`package:${dir}`, `chunk:${dir}`] : ['project:.']).find((id) => ctx.model.entities.some((e) => e.id === id));
  const system = emit.node({
    id: `react-router:system:${dir || '.'}`,
    kind: 'system',
    name: `React Router app ${app.pkg.name ?? (dir ? dir.split('/').pop() : ctx.rootName)}`,
    file: join(dir, 'package.json'),
    line: 1,
    entity,
    attrs: { mode: app.framework ? 'framework' : 'library' },
  });
  const table = new RouteTable();
  const publicDir = join(dir, 'public');
  for (const file of ctx.glob(`${publicDir}/**/*`)) table.addKnownPath(file.slice(publicDir.length));

  const nodes = routeNodes(app);
  app.routes.forEach((route, i) => {
    let parent = route.parent;
    // a parent that is an endpoint is no layout
    while (parent !== undefined && nodes[parent][0]?.kind !== 'layout') parent = app.routes[parent].parent;
    for (const node of nodes[i]) {
      emit.node({
        id: node.id,
        kind: node.kind,
        name: node.name,
        file: route.file,
        line: route.line,
        entity: route.own ? fileEntity(ctx, route.file) : undefined,
        parent: parent === undefined ? system : nodes[parent][0].id,
        attrs: node.kind === 'endpoint' ? { method: node.name.split(' ')[0], path: route.path, servedPath: route.path } : { route: route.path },
      });
      for (const method of node.methods) emit.endpoint({ nodeId: node.id, method, path: route.path });
      if (node.kind === 'screen') table.add(route.segments, node.id);
      else if (node.kind === 'layout') table.addFallback(route.segments, node.id);
      else table.add(route.segments, node.id, 1);
    }
  });
  return table;
}

interface Target {
  href: string;
  template: boolean;
}

/** The address a link is written with; nothing when it is decided at run time. */
function targets(ctx: PackContext, expr: ts.Node | undefined): Target[] {
  const { ts } = ctx;
  if (!expr) return [];
  if (ts.isJsxExpression(expr)) return targets(ctx, expr.expression);
  if (ts.isStringLiteralLike(expr)) return [{ href: expr.text, template: false }];
  if (ts.isTemplateExpression(expr)) return [{ href: expr.head.text + expr.templateSpans.map((s) => HOLE + s.literal.text).join(''), template: true }];
  if (ts.isConditionalExpression(expr)) return [...targets(ctx, expr.whenTrue), ...targets(ctx, expr.whenFalse)];
  if (ts.isObjectLiteralExpression(expr)) return targets(ctx, props(ctx, expr).get('pathname'));
  return [];
}

function navigation(ctx: PackContext, emit: PackEmitter, table: RouteTable, rel: string): void {
  const { ts } = ctx;
  const sf = ctx.ast(rel);
  if (!sf) return;
  const bound = imports(ctx, sf);
  const from = (node: ts.Node, ...names: string[]): boolean => {
    const b = ts.isIdentifier(node) ? bound.get(node.text) : undefined;
    return !!b && LIBRARIES.includes(b.module) && names.includes(b.name);
  };
  const navigators = new Set<string>();
  ctx.walk(sf, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer) && from(node.initializer.expression, 'useNavigate')) {
      navigators.add(node.name.text);
    }
  });

  const go = (at: ts.Node, via: string, value: ts.Node | undefined, report: boolean) => {
    for (const { href, template } of targets(ctx, value)) {
      if (!href.startsWith('/') || href.startsWith('//')) continue;
      const found = table.resolve(href, template);
      const site = ctx.evidenceAt(sf, at);
      if (found.kind === 'match') {
        for (const to of found.ids) emit.linkFromSite({ kind: 'navigates', to, site, evidence: [site], confidence: found.inferred || !report ? 'inferred' : 'declared' });
      } else if (found.kind === 'unknown' && report) {
        const target = found.target;
        emit.issue({ kind: 'react-router/unknown-route', severity: 'warn', message: `${via} to "${href.split(HOLE).join('${…}')}" matches no route`, target, ...site });
      }
    }
  };

  ctx.walk(sf, (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const called = node.expression.text;
      if (navigators.has(called)) go(node, 'navigate', node.arguments[0], true);
      else if (from(node.expression, 'redirect')) go(node, 'redirect', node.arguments[0], true);
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      const link = from(node.tagName, 'Link', 'NavLink');
      // plain anchors and Polaris web components may point outside the router: linked, never reported
      const plain = /^(a|s-link|s-button|s-clickable)$/.test(tag);
      if (!link && !plain) return;
      for (const a of node.attributes.properties) {
        if (ts.isJsxAttribute(a) && a.name.getText(sf) === (link ? 'to' : 'href')) go(a, `<${tag}>`, a.initializer, link);
      }
    }
  });
}

const pack: LayPack = {
  name: 'react-router',
  detect(ctx) {
    const pkg = ctx.packages.find(isRouterPackage);
    return pkg
      ? { applies: true, reason: `react-router in ${pkg.dir ? `${pkg.dir}/` : ''}package.json` }
      : { applies: false, reason: 'no package depends on react-router' };
  },
  extract(ctx, emit) {
    const apps = reactRouterApps(ctx);
    for (const app of apps) {
      const table = emitRoutes(ctx, emit, app);
      const nested = apps.filter((other) => other !== app && under(other.dir, app.dir)).map((other) => other.dir);
      for (const rel of filesWith(ctx, /react-router|@remix-run|<a\s|<s-/)) {
        if (under(rel, app.dir) && !nested.some((n) => under(rel, n))) navigation(ctx, emit, table, rel);
      }
    }
  },
};

export default pack;
