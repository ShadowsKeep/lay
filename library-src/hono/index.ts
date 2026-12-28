/**
 * Hono servers on lay's system map: an endpoint for every route, with the prefixes of basePath() and
 * route() in front, so that calls from the rest of the code reach it. A handler that is a function of
 * its own owns what it does.
 */
import type ts from 'typescript';
import type { LayPack, PackContext, PackEmitter } from '../../src/system/types.js';
import { type Binding, filesWith, folderEntity, imports, join, literal, resolveFile, symbolEntity, topName } from '../shared/ast.js';
import { SUPABASE_URL_ENV, edgeFunctionId, edgeFunctionOf } from '../shared/supabase.js';

const MODULE = /^(hono(\/.*)?|@hono\/zod-openapi|npm:(hono|@hono\/zod-openapi)(@[^/]*)?(\/.*)?|jsr:@hono\/hono(@[^/]*)?(\/.*)?|https:\/\/(deno\.land\/x|esm\.sh)\/hono.*)$/;
const CLASSES = new Set(['Hono', 'OpenAPIHono']);
const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'all']);
/** A host no address has: a route under it is reached only through a variable that names its edge function. */
const BEHIND = 'edge.supabase.internal';

interface Route {
  method: string;
  path: string;
  file: string;
  line: number;
  entity?: string;
}

interface Router {
  file: string;
  base: string;
  routes: Route[];
  mounted: Array<{ by: Router; path: string }>;
}

const joinPath = (...parts: string[]): string => `/${parts.join('/').split('/').filter(Boolean).join('/')}`;
/** ":id{[0-9]+}" and ":id?" are one parameter. */
const plain = (path: string): string => path.replace(/\{[^}]*\}/g, '').replace(/\?(?=\/|$)/g, '');

class Reader {
  /** "file#name" of every router, and "file#default" for the exported one. */
  readonly routers = new Map<string, Router>();
  private readonly mounts: Array<{ by: Router; path: string; child: string }> = [];

  constructor(private readonly ctx: PackContext) {}

  private router(key: string, file: string): Router {
    let found = this.routers.get(key);
    if (!found) this.routers.set(key, (found = { file, base: '', routes: [], mounted: [] }));
    return found;
  }

  /** The entity of the function a handler names, here or where it is imported from. */
  private handler(file: string, bound: Map<string, Binding>, expr: ts.Expression | undefined): string | undefined {
    if (!expr || !this.ctx.ts.isIdentifier(expr)) return undefined;
    const from = bound.get(expr.text);
    if (!from) return symbolEntity(this.ctx, file, expr.text);
    const target = resolveFile(this.ctx, file, from.module);
    return target ? symbolEntity(this.ctx, target, from.name === 'default' ? expr.text : from.name) : undefined;
  }

  file(rel: string): void {
    const { ctx } = this;
    const { ts } = ctx;
    const sf = ctx.ast(rel);
    if (!sf) return;
    const bound = imports(ctx, sf);
    const isClass = (name: ts.Node): boolean => {
      if (!ts.isIdentifier(name)) return false;
      const from = bound.get(name.text);
      return !!from && MODULE.test(from.module) && CLASSES.has(from.name);
    };
    const isNew = (node: ts.Node): boolean => ts.isNewExpression(node) && isClass(node.expression);
    /** The start of a chain "new Hono().basePath('/a').get(…)". */
    const startOf = (expr: ts.Expression): ts.Expression => {
      let at = expr;
      while (ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression)) at = at.expression.expression;
      return at;
    };
    const local = new Map<string, Router>();
    const anonymous = new Map<ts.Node, Router>();

    ctx.walk(sf, (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isNew(startOf(node.initializer))) {
        const router = this.router(`${rel}#${node.name.text}`, rel);
        local.set(node.name.text, router);
        anonymous.set(startOf(node.initializer), router);
      } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
        // "const api = app.basePath('/v1')" is another instance, served under the one it comes from
        const call = node.initializer;
        if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'basePath' || !ts.isIdentifier(call.expression.expression)) return;
        const by = local.get(call.expression.expression.text);
        const base = literal(ctx, call.arguments[0]);
        if (!by || base === undefined) return;
        const key = `${rel}#${node.name.text}`;
        const router = this.router(key, rel);
        router.base = joinPath(base);
        local.set(node.name.text, router);
        this.mounts.push({ by, path: '', child: key });
      } else if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.type && ts.isTypeReferenceNode(node.type) && isClass(node.type.typeName)) {
        local.set(node.name.text, this.router(`${rel}#${node.name.text}`, rel));
      }
    });
    for (const st of sf.statements) {
      if (!ts.isExportAssignment(st)) continue;
      const start = startOf(st.expression);
      if (ts.isIdentifier(start) && local.has(start.text)) this.routers.set(`${rel}#default`, local.get(start.text)!);
      else if (isNew(start)) {
        const router = this.router(`${rel}#default`, rel);
        anonymous.set(start, router);
      }
    }
    const routerOf = (expr: ts.Expression): Router | undefined => {
      const start = startOf(expr);
      if (ts.isIdentifier(start)) return local.get(start.text);
      if (!isNew(start)) return undefined;
      let router = anonymous.get(start);
      if (!router) anonymous.set(start, (router = this.router(`${rel}#${topName(ctx, start) ?? `@${anonymous.size}`}`, rel)));
      return router;
    };

    ctx.walk(sf, (node) => {
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
      const method = node.expression.name.text;
      if (!METHODS.has(method) && method !== 'on' && method !== 'route' && method !== 'basePath' && method !== 'openapi') return;
      const router = routerOf(node.expression.expression);
      if (!router) return;
      const [first, second] = node.arguments;
      const line = ctx.evidenceAt(sf, node.expression.name).line;
      const add = (methods: string[], path: string, handler: ts.Expression | undefined) => {
        for (const m of methods) router.routes.push({ method: m === 'all' ? '*' : m.toUpperCase(), path, file: rel, line, entity: this.handler(rel, bound, handler) });
      };
      const path = literal(ctx, first);
      if (method === 'basePath') {
        // only in the chain that makes the router: on one that exists, the result is a new one
        if (path !== undefined && isNew(startOf(node.expression.expression))) router.base = joinPath(router.base, path);
      } else if (method === 'route') {
        if (path === undefined || !second || !ts.isIdentifier(second)) return;
        const from = bound.get(second.text);
        const target = from && resolveFile(ctx, rel, from.module);
        const child = from ? target && `${target}#${from.name}` : `${rel}#${second.text}`;
        if (child) this.mounts.push({ by: router, path, child });
      } else if (method === 'openapi') {
        // app.openapi(createRoute({ method, path }), handler), written in place or as a const
        const def = first && ts.isCallExpression(first) ? first.arguments[0] : undefined;
        if (!def || !ts.isObjectLiteralExpression(def)) return;
        const read = (name: string) => def.properties.flatMap((p) => (ts.isPropertyAssignment(p) && p.name.getText(sf) === name ? [literal(ctx, p.initializer)] : []))[0];
        const m = read('method');
        const p = read('path');
        if (m && p) add([m], p.replace(/\{(\w+)\}/g, ':$1'), second);
      } else if (method === 'on') {
        const list = first && ts.isArrayLiteralExpression(first) ? first.elements.map((e) => literal(ctx, e)) : [path];
        const on = literal(ctx, second);
        if (on !== undefined) add(list.filter((m): m is string => !!m).map((m) => m.toLowerCase()), on, node.arguments[node.arguments.length - 1]);
      } else if (path !== undefined && node.arguments.length > 1) add([method], path, node.arguments[node.arguments.length - 1]);
    });
  }

  /** Where a router is served: what mounts it in front of its own base. */
  prefixes(router: Router, seen = new Set<Router>()): string[] {
    if (!router.mounted.length || seen.has(router)) return [router.base];
    seen.add(router);
    const out = router.mounted.flatMap((m) => this.prefixes(m.by, seen).map((p) => joinPath(p, m.path, router.base)));
    seen.delete(router);
    return out;
  }

  link(): void {
    for (const mount of this.mounts) this.routers.get(mount.child)?.mounted.push({ by: mount.by, path: mount.path });
  }
}

function emitRoutes(ctx: PackContext, emit: PackEmitter, reader: Reader): void {
  const done = new Set<Router>();
  for (const key of [...reader.routers.keys()].sort()) {
    const router = reader.routers.get(key)!;
    if (done.has(router) || !router.routes.length) continue;
    done.add(router);
    const prefixes = reader.prefixes(router);
    for (const route of router.routes) {
      for (const prefix of prefixes) {
        const path = plain(joinPath(prefix, route.path));
        const edge = edgeFunctionOf(route.file);
        const dir = edge ? edge.dir : (ctx.packageFor(route.file)?.dir ?? '');
        // the function itself, also when the supabase pack is not there to make it
        if (edge) emit.node({ id: edgeFunctionId(edge.root, edge.name), kind: 'function', name: edge.name, file: route.file, line: 1, entity: folderEntity(ctx, edge.dir) });
        const system = emit.node({
          id: `hono:system:${dir || '.'}`,
          kind: 'system',
          name: `Hono server ${edge ? edge.name : (ctx.packageFor(route.file)?.name ?? ctx.rootName)}`,
          file: edge ? route.file : join(dir, 'package.json'),
          line: 1,
          ...(edge ? { parent: edgeFunctionId(edge.root, edge.name) } : {}),
        });
        const id = emit.node({
          id: `hono:endpoint:${dir ? `${dir}:` : ''}${route.method} ${path}`,
          kind: 'endpoint',
          name: `${route.method} ${path}`,
          parent: system,
          file: route.file,
          line: route.line,
          entity: route.entity,
          attrs: { method: route.method, path, servedPath: edge ? `/functions/v1${path}` : path },
        });
        if (!edge) emit.endpoint({ nodeId: id, method: route.method, path });
        else {
          // Supabase hands the function "/<name>/…": outside it is /functions/v1/<name>/…
          emit.endpoint({ nodeId: id, method: route.method, path: `/functions/v1${path}`, baseEnv: SUPABASE_URL_ENV });
          const inner = path === `/${edge.name}` || path.startsWith(`/${edge.name}/`) ? path.slice(edge.name.length + 1) || '/' : path;
          emit.endpoint({ nodeId: id, method: route.method, path: inner, host: BEHIND });
        }
      }
    }
  }
}

const uses = (text: string): boolean => /['"](hono|npm:hono|npm:@hono|jsr:@hono|@hono\/zod-openapi|https:\/\/(deno\.land\/x|esm\.sh)\/hono)/.test(text);

const pack: LayPack = {
  name: 'hono',
  after: ['supabase'],
  detect(ctx) {
    const pkg = ctx.packages.find((p) => p.deps.includes('hono') || p.deps.includes('@hono/zod-openapi'));
    if (pkg) return { applies: true, reason: `hono in ${pkg.dir ? `${pkg.dir}/` : ''}package.json` };
    const file = ctx.sourceFiles.find((rel) => edgeFunctionOf(rel) && uses(ctx.readText(rel) ?? ''));
    return file ? { applies: true, reason: `${file} imports hono` } : { applies: false, reason: 'nothing depends on hono' };
  },
  extract(ctx, emit) {
    const reader = new Reader(ctx);
    for (const rel of filesWith(ctx, /Hono\b/)) reader.file(rel);
    reader.link();
    emitRoutes(ctx, emit, reader);
  },
};

export default pack;
