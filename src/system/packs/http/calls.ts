/**
 * Outbound HTTP calls of one file: fetch, axios, ky, got, ofetch/$fetch, superagent, undici and node
 * http(s). A callee only counts when it resolves to that library (an import, require, an instance
 * made from it, or the global fetch), never by its name alone.
 */
import type ts from 'typescript';
import { type Alt, Evaluator, type Scope, concat, isOpen, isUnknown, keyOf, scopeOf, supplying } from './values.js';
import type { FileScope, Sources } from './sources.js';

export type Lib = 'fetch' | 'axios' | 'ky' | 'got' | 'ofetch' | 'superagent' | 'undici' | 'http';

export interface HttpCall {
  node: ts.CallExpression;
  lib: Lib;
  /** Upper case; undefined when it is decided at run time. */
  method?: string;
  /** The URL alternatives, base URL applied. */
  url: Alt[];
  /** Its client gets a base address at run time: an interceptor, or `.defaults.baseURL`. */
  laterBase?: boolean;
  /** Parameters nobody bound that give the URL its path. */
  supplied?: ts.ParameterDeclaration[];
  /** The functions between `node` and the request, when it was followed. */
  through?: string[];
  /** A caller supplies the path: this report, as written, reaches no route. */
  unrouted?: boolean;
  /** The request as written, when `node` is a caller of it. */
  origin?: ts.CallExpression;
  /** Drawn at the callers instead: no link here, only the warning it raises. */
  linkless?: boolean;
}

export interface Client {
  lib: Lib;
  base?: Alt[];
  /** A base URL is set, but what it is cannot be known. */
  baseUnknown?: boolean;
  laterBase?: boolean;
}

const CLIENT_MODULES: Record<string, Lib> = { axios: 'axios', ky: 'ky', 'ky-universal': 'ky', got: 'got', ofetch: 'ofetch', superagent: 'superagent' };
const FETCH_MODULES = new Set(['node-fetch', 'cross-fetch', 'isomorphic-fetch', 'isomorphic-unfetch', 'undici', 'expo/fetch', 'whatwg-fetch', 'make-fetch-happen']);
const NODE_HTTP: Record<string, 'http' | 'https'> = { http: 'http', 'node:http': 'http', https: 'https', 'node:https': 'https' };
const BASE_KEYS: Partial<Record<Lib, readonly string[]>> = { axios: ['baseURL'], ofetch: ['baseURL'], ky: ['prefixUrl', 'prefix', 'baseUrl'], got: ['prefixUrl'] };
const VERBS = new Map([
  ['get', 'GET'],
  ['post', 'POST'],
  ['put', 'PUT'],
  ['patch', 'PATCH'],
  ['delete', 'DELETE'],
  ['del', 'DELETE'],
  ['head', 'HEAD'],
  ['options', 'OPTIONS'],
  ['postForm', 'POST'],
  ['putForm', 'PUT'],
  ['patchForm', 'PATCH'],
]);
/** axios.post(url, data, config): the config is the third argument. */
/** A file that gives its client a base address after building it. */
const LATER_BASE = /\.interceptors\.request\.use\s*\(|\.defaults\.baseURL\s*=(?!=)/;

const WITH_BODY = new Set(['post', 'put', 'patch', 'postForm', 'putForm', 'patchForm']);

/** Words one of which a file must contain for any call to be found in it. */
export const CALL_HINT = /\bfetch\b|\$fetch\b|\baxios\b|\bofetch\b|AxiosInstance|['"](?:ky|ky-universal|got|superagent|undici|node-fetch|node:https?|https?)['"]/;

/** The default written for `name` in a parameter, also inside `{ name = fetch }: Options`. */
function defaultOf(api: typeof import('typescript'), param: ts.ParameterDeclaration, name: string): ts.Expression | undefined {
  if (api.isIdentifier(param.name)) return param.initializer;
  return param.name.elements.map((el) => (!api.isOmittedExpression(el) && api.isIdentifier(el.name) && el.name.text === name ? el.initializer : undefined)).find(Boolean);
}

const startsAbsolute = (a: Alt): boolean => {
  const head = a.parts[0];
  return head?.t === 'env' || (head?.t === 'lit' && /^([a-z][a-z0-9+.-]*:\/\/|\/\/)/i.test(head.v));
};

/** Of the URL argument as written, before any base. */
const suppliedBy = (alts: readonly Alt[]): { supplied?: ts.ParameterDeclaration[] } => {
  const supplied = alts.flatMap((a) => supplying(a.parts));
  return supplied.length ? { supplied } : {};
};

/** axios/ky/got/ofetch: an absolute URL wins, anything else is appended to the base. */
function combine(base: Alt[] | undefined, url: Alt[]): Alt[] {
  if (!base) return url;
  return url.flatMap((u) => {
    if (startsAbsolute(u)) return [u];
    const empty = u.parts.length === 0;
    const trimmed = base.map((b) => {
      const strip = (parts: Alt['parts']) => {
        const last = parts[parts.length - 1];
        return !empty && last?.t === 'lit' ? [...parts.slice(0, -1), { t: 'lit' as const, v: last.v.replace(/\/+$/, '') }] : parts;
      };
      return { ...b, parts: strip(b.parts), ...(b.fallback ? { fallback: strip(b.fallback) } : {}) };
    });
    if (empty) return trimmed;
    const head = u.parts[0];
    const tail: Alt = { ...u, parts: head.t === 'lit' ? [{ t: 'lit', v: head.v.replace(/^\/+/, '') }, ...u.parts.slice(1)] : u.parts };
    const joined = concat(concat(trimmed, [{ parts: [{ t: 'lit', v: '/' }] }]), [tail]);
    // an unknown URL could be absolute (a "next page" link), so the base is only probably its host
    return isUnknown(u) ? joined.map((a) => ({ ...a, inferred: true })) : joined;
  });
}

export class CallFinder {
  readonly evaluator: Evaluator;

  constructor(readonly sources: Sources) {
    this.evaluator = new Evaluator(sources);
  }

  private get ts() {
    return this.sources.ts;
  }

  find(file: FileScope, defaultAxiosBase?: Client): HttpCall[] {
    const { ts } = this;
    const out: HttpCall[] = [];
    this.sources.ctx.walk(file.sf, (node) => {
      if (!ts.isCallExpression(node)) return;
      const call = this.matchIn(scopeOf(file), node, defaultAxiosBase);
      if (call) out.push(call);
    });
    return out;
  }

  /** `axios.defaults.baseURL = x` in a file: the base every default-instance call of its package uses. */
  axiosDefaults(file: FileScope): Alt[][] {
    const { ts } = this;
    const out: Alt[][] = [];
    this.sources.ctx.walk(file.sf, (node) => {
      if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
      const left = node.left;
      if (!ts.isPropertyAccessExpression(left) || left.name.text !== 'baseURL') return;
      const defaults = left.expression;
      if (!ts.isPropertyAccessExpression(defaults) || defaults.name.text !== 'defaults' || !ts.isIdentifier(defaults.expression)) return;
      const decl = this.sources.resolve(file, defaults.expression);
      if (decl?.kind === 'import' && decl.spec === 'axios') out.push(this.evaluator.eval(scopeOf(file), node.right));
    });
    return out;
  }

  /** The request `call` makes by itself, its URL worked out in `scope`. */
  matchIn(scope: Scope, call: ts.CallExpression, defaults?: Client): HttpCall | undefined {
    const { ts, sources } = this;
    const callee = sources.unwrap(call.expression);
    const [a0, a1] = call.arguments;
    if (ts.isIdentifier(callee)) {
      const decl = sources.resolve(scope.file, callee);
      if (this.isFetch(scope, callee)) return this.fetch(scope, call);
      if (decl?.kind === 'import') {
        if (decl.spec === 'undici' && decl.imported === 'request') return this.simple(scope, call, 'undici', a0, this.method(scope, a1, 'GET'));
        const node = NODE_HTTP[decl.spec];
        if (node && (decl.imported === 'request' || decl.imported === 'get')) return this.nodeHttp(scope, call, node, decl.imported);
      }
      const client = this.client(scope, callee);
      if (!client || !a0) return undefined;
      if (client.lib === 'superagent') {
        const verb = this.literal(scope, a0);
        return verb && a1 ? this.request(scope, call, this.withDefaults(client, callee, scope, defaults), a1, undefined, verb.toUpperCase()) : undefined;
      }
      const configured = this.evaluator.objects(scope, a0);
      const effective = this.withDefaults(client, callee, scope, defaults);
      if (client.lib === 'axios' && configured.length) return this.configCall(scope, call, effective, a0);
      return this.request(scope, call, effective, a0, a1, this.method(scope, a1, 'GET'));
    }
    if (!ts.isPropertyAccessExpression(callee)) return undefined;
    const name = callee.name.text;
    const target = sources.unwrap(callee.expression);
    if (name === 'fetch' && ts.isIdentifier(target) && ['window', 'globalThis', 'self'].includes(target.text) && !sources.resolve(scope.file, target)) {
      return this.fetch(scope, call);
    }
    if (ts.isIdentifier(target)) {
      const decl = sources.resolve(scope.file, target);
      if (decl?.kind === 'import' && (decl.imported === 'default' || decl.imported === '*')) {
        const node = NODE_HTTP[decl.spec];
        if (node) return name === 'request' || name === 'get' ? this.nodeHttp(scope, call, node, name) : undefined;
        if (decl.spec === 'undici') {
          if (name === 'fetch') return this.fetch(scope, call);
          return name === 'request' ? this.simple(scope, call, 'undici', a0, this.method(scope, a1, 'GET')) : undefined;
        }
      }
    }
    if (!VERBS.has(name) && name !== 'request' && name !== 'raw') return undefined;
    const client = this.client(scope, target);
    if (!client || !a0) return undefined;
    const effective = this.withDefaults(client, target, scope, defaults);
    if (name === 'request') return client.lib === 'axios' ? this.configCall(scope, call, effective, a0) : undefined;
    if (name === 'raw') return client.lib === 'ofetch' ? this.request(scope, call, effective, a0, a1, this.method(scope, a1, 'GET')) : undefined;
    const config = client.lib === 'axios' && WITH_BODY.has(name) ? call.arguments[2] : a1;
    return this.request(scope, call, effective, a0, client.lib === 'superagent' ? undefined : config, VERBS.get(name));
  }

  private withDefaults(client: Client, target: ts.Expression, scope: Scope, defaults?: Client): Client {
    if (!defaults || client.lib !== 'axios' || client.base || client.baseUnknown || !this.ts.isIdentifier(target)) return client;
    const decl = this.sources.resolve(scope.file, target);
    return decl?.kind === 'import' && decl.spec === 'axios' ? defaults : client;
  }

  private isFetch(scope: Scope, id: ts.Identifier, depth = 0): boolean {
    const { ts, sources } = this;
    const decl = sources.resolve(scope.file, id);
    if (!decl) return id.text === 'fetch';
    if (decl.kind === 'import') return FETCH_MODULES.has(decl.spec) && (decl.imported === 'fetch' || decl.imported === 'default');
    // an injected fetch is still fetch, also under another name: `fetchImpl: typeof fetch = fetch`
    if (decl.kind === 'param') return id.text === 'fetch' || this.isGlobalFetch(scopeOf(decl.file), defaultOf(ts, decl.param, id.text));
    if (decl.kind === 'const' && id.text !== 'fetch') return this.isGlobalFetch(scopeOf(decl.file), decl.init);
    if (decl.kind === 'const' && depth < 3) {
      const init = sources.unwrap(decl.init);
      if (ts.isPropertyAccessExpression(init)) return init.name.text === 'fetch';
      if (ts.isBinaryExpression(init)) return true;
      return ts.isIdentifier(init) && this.isFetch(scopeOf(decl.file), init, depth + 1);
    }
    return false;
  }

  /** `fetch`, `globalThis.fetch`, `fetch.bind(x)` or `x ?? fetch`: the global fetch itself. */
  private isGlobalFetch(scope: Scope, expr: ts.Expression | undefined): boolean {
    const { ts, sources } = this;
    if (!expr) return false;
    const e = sources.unwrap(expr);
    const isGlobal = (node: ts.Expression, names: string[]) => ts.isIdentifier(node) && names.includes(node.text) && !sources.resolve(scope.file, node);
    if (isGlobal(e, ['fetch'])) return true;
    if (ts.isPropertyAccessExpression(e)) return e.name.text === 'fetch' && isGlobal(e.expression, ['window', 'globalThis', 'self']);
    if (ts.isCallExpression(e)) {
      const callee = e.expression;
      return ts.isPropertyAccessExpression(callee) && callee.name.text === 'bind' && this.isGlobalFetch(scope, callee.expression);
    }
    if (!ts.isBinaryExpression(e)) return false;
    const op = e.operatorToken.kind;
    return (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) && this.isGlobalFetch(scope, e.right);
  }

  private literal(scope: Scope, expr: ts.Expression | undefined): string | undefined {
    if (!expr) return undefined;
    const alts = this.evaluator.eval(scope, expr);
    return alts.length === 1 && alts[0].parts.length === 1 && alts[0].parts[0].t === 'lit' ? alts[0].parts[0].v : undefined;
  }

  /** An options parameter the followed call passed nothing for. */
  private notGiven(scope: Scope, expr: ts.Expression): boolean {
    const e = this.sources.unwrap(expr);
    if (!this.ts.isIdentifier(e)) return false;
    const decl = this.sources.resolve(scope.file, e);
    return decl?.kind === 'param' && decl.prop === undefined && !decl.param.initializer && !!scope.absent?.has(decl.param);
  }

  /** The `method` of an options object: the fallback when it says nothing, undefined when it cannot be known. */
  private method(scope: Scope, options: ts.Expression | undefined, fallback: string): string | undefined {
    const { ts } = this;
    if (!options || ts.isArrowFunction(options) || ts.isFunctionExpression(options) || this.notGiven(scope, options)) return fallback;
    const objects = this.evaluator.objects(scope, options);
    if (objects.length !== 1) return undefined;
    const lookup = (object: ts.ObjectLiteralExpression, at: Scope, depth: number): { value?: string } | undefined => {
      let result: { value?: string } | undefined;
      for (const p of object.properties) {
        if (ts.isSpreadAssignment(p)) {
          if (this.notGiven(at, p.expression)) continue;
          const spread = depth < 3 ? this.evaluator.objects(at, p.expression) : [];
          if (spread.length === 1) result = lookup(spread[0].node, spread[0].scope, depth + 1) ?? result;
          // `...(cond ? { body } : {})` cannot change the method unless one side names it
          else if (spread.length > 1) {
            if (spread.some((s) => this.evaluator.member(s.node, 'method'))) result = {};
          } else result = {};
          continue;
        }
        if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === 'method') {
          result = { value: this.literal(at, ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : undefined) };
        }
      }
      return result;
    };
    const found = lookup(objects[0].node, objects[0].scope, 0);
    return found ? found.value?.toUpperCase() : fallback;
  }

  private fetch(scope: Scope, call: ts.CallExpression): HttpCall | undefined {
    const { ts, sources } = this;
    let [url, options] = call.arguments;
    if (!url) return undefined;
    const request = sources.unwrap(url);
    if (ts.isNewExpression(request) && ts.isIdentifier(request.expression) && request.expression.text === 'Request' && request.arguments?.[0]) {
      url = request.arguments[0];
      options = options ?? request.arguments[1];
    }
    return this.simple(scope, call, 'fetch', url, this.method(scope, options, 'GET'));
  }

  private simple(scope: Scope, call: ts.CallExpression, lib: Lib, url: ts.Expression | undefined, method: string | undefined): HttpCall | undefined {
    if (!url) return undefined;
    const alts = this.urlOf(scope, url);
    return { node: call, lib, url: alts, ...(method ? { method } : {}), ...suppliedBy(alts) };
  }

  /** The URL argument as written, before any base; `open` where a parameter may supply its path. */
  private urlOf(scope: Scope, url: ts.Expression): Alt[] {
    return this.evaluator.eval(scope, url).map((a) => (isOpen(a.parts) ? { ...a, open: true } : a));
  }

  private request(
    scope: Scope,
    call: ts.CallExpression,
    client: Client,
    url: ts.Expression,
    config: ts.Expression | undefined,
    method: string | undefined,
  ): HttpCall | undefined {
    const override = config ? this.baseFrom(scope, client.lib, config) : undefined;
    const base = override?.base ? override : client;
    let alts = this.urlOf(scope, url);
    const supplied = suppliedBy(alts);
    if (base.baseUnknown) alts = alts.filter(startsAbsolute);
    else alts = combine(base.base, alts);
    return alts.length ? { node: call, lib: client.lib, url: alts, ...(method ? { method } : {}), ...(client.laterBase ? { laterBase: true } : {}), ...supplied } : undefined;
  }

  /** axios(config) / axios.request(config). */
  private configCall(scope: Scope, call: ts.CallExpression, client: Client, config: ts.Expression): HttpCall | undefined {
    const [object] = this.evaluator.objects(scope, config);
    const url = object && this.evaluator.member(object.node, 'url');
    if (!url) return undefined;
    return this.request(object.scope, call, client, url, config, this.method(scope, config, 'GET'));
  }

  private nodeHttp(scope: Scope, call: ts.CallExpression, protocol: 'http' | 'https', fn: string): HttpCall | undefined {
    const { ts } = this;
    const [a0, a1] = call.arguments;
    if (!a0) return undefined;
    const fallback = fn === 'get' ? 'GET' : undefined;
    const [options] = this.evaluator.objects(scope, a0);
    if (!options) {
      const second = a1 && !ts.isArrowFunction(a1) && !ts.isFunctionExpression(a1) && this.evaluator.objects(scope, a1).length ? a1 : undefined;
      return this.simple(scope, call, 'http', a0, fallback ?? this.method(scope, second, 'GET'));
    }
    const value = (key: string): Alt[] | undefined => {
      const expr = this.evaluator.member(options.node, key);
      return expr ? this.evaluator.eval(options.scope, expr) : undefined;
    };
    const host = value('hostname') ?? value('host');
    if (!host) return undefined;
    const scheme = this.evaluator.member(options.node, 'protocol');
    const lit = (v: string): Alt[] => [{ parts: [{ t: 'lit', v }] }];
    let url = concat(lit(`${(scheme && this.literal(options.scope, scheme)) ?? `${protocol}:`}//`), host);
    const port = value('port');
    if (port) url = concat(url, concat(lit(':'), port));
    url = concat(url, value('path') ?? lit('/'));
    const method = fallback ?? this.method(scope, a0, 'GET');
    return { node: call, lib: 'http', url, ...(method ? { method } : {}) };
  }

  private baseFrom(scope: Scope, lib: Lib, config: ts.Expression): Client | undefined {
    const { ts } = this;
    const keys = BASE_KEYS[lib];
    if (!keys) return undefined;
    const objects = this.evaluator.objects(scope, config);
    if (!objects.length) return { lib, baseUnknown: true };
    const [{ node, scope: at }] = objects;
    const value = keys.map((k) => this.evaluator.member(node, k)).find(Boolean);
    if (!value) return node.properties.some(ts.isSpreadAssignment) ? { lib, baseUnknown: true } : { lib };
    const alts = this.evaluator.eval(at, value).filter((a) => a.parts.length);
    if (!alts.length) return { lib };
    return alts.every(isUnknown) || alts.every((a) => a.parts[0].t === 'any') ? { lib, baseUnknown: true } : { lib, base: alts };
  }

  /** The HTTP client an expression stands for. */
  private client(scope: Scope, expr: ts.Expression, seen = new Set<ts.Node>()): Client | undefined {
    const { ts, sources } = this;
    const e = sources.unwrap(expr);
    if (seen.has(e) || seen.size > 24) return undefined;
    seen.add(e);
    if (ts.isIdentifier(e)) return this.clientNamed(scope, e, seen);
    if (ts.isPropertyAccessExpression(e)) {
      if (e.expression.kind === ts.SyntaxKind.ThisKeyword) return this.classMember(scope, e, e.name.text, seen);
      for (const o of this.evaluator.objects(scope, e.expression)) {
        const value = this.evaluator.member(o.node, e.name.text);
        if (value) return this.client(o.scope, value, seen);
      }
      return e.name.text === 'default' ? this.client(scope, e.expression, seen) : undefined;
    }
    if (ts.isConditionalExpression(e)) return this.client(scope, e.whenTrue, seen) ?? this.client(scope, e.whenFalse, seen);
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op !== ts.SyntaxKind.QuestionQuestionToken && op !== ts.SyntaxKind.BarBarToken && op !== ts.SyntaxKind.QuestionQuestionEqualsToken) return undefined;
      return this.client(scope, e.left, seen) ?? this.client(scope, e.right, seen);
    }
    if (!ts.isCallExpression(e)) return undefined;
    const callee = sources.unwrap(e.expression);
    if (ts.isPropertyAccessExpression(callee) && ['create', 'extend', 'agent'].includes(callee.name.text)) {
      const parent = this.client(scope, callee.expression, seen);
      if (parent) {
        const config = e.arguments[0];
        const own = config && callee.name.text !== 'agent' ? this.baseFrom(scope, parent.lib, config) : undefined;
        const built = own?.base || own?.baseUnknown ? own : parent;
        return LATER_BASE.test(this.sources.ctx.readText(scope.file.rel) ?? '') ? { ...built, laterBase: true } : built;
      }
    }
    const clients = this.evaluator.inline(scope, e, 0).flatMap((r) => this.client(r.scope, r.expr, seen) ?? []);
    if (!clients.length || clients.some((c) => c.lib !== clients[0].lib)) return undefined;
    const lib = clients[0].lib;
    const later = clients.some((c) => c.laterBase) ? { laterBase: true } : {};
    if (clients.some((c) => c.baseUnknown)) return { lib, baseUnknown: true, ...later };
    const bases = new Map(clients.flatMap((c) => c.base ?? []).map((a) => [keyOf(a.parts), a]));
    return bases.size ? { lib, base: Array.from(bases.values()), ...later } : { lib, ...later };
  }

  private clientNamed(scope: Scope, id: ts.Identifier, seen: Set<ts.Node>): Client | undefined {
    const { ts, sources } = this;
    const decl = sources.resolve(scope.file, id);
    if (!decl) {
      const nuxt = id.text === '$fetch' && sources.ctx.hasDependency(/^(nuxt|nitropack|ofetch|h3)$/);
      return nuxt ? { lib: 'ofetch' } : undefined;
    }
    if (decl.kind === 'import') {
      const lib = CLIENT_MODULES[decl.spec];
      const named = decl.imported === 'default' || decl.imported === '*' || decl.imported === lib || (lib === 'ofetch' && decl.imported === '$fetch');
      return lib && named ? { lib } : undefined;
    }
    if (decl.kind === 'const') return this.client(decl.file.rel === scope.file.rel ? scope : scopeOf(decl.file), decl.init, seen);
    if (decl.kind === 'prop') {
      for (const o of this.evaluator.objects(scope, decl.init)) {
        const value = this.evaluator.member(o.node, decl.prop);
        if (value) return this.client(o.scope, value, seen);
      }
      return undefined;
    }
    if (decl.kind === 'param') {
      const bound = scope.args.get(decl.param);
      if (bound && decl.prop === undefined) return this.client(bound.scope, bound.expr, seen);
      const type = decl.prop === undefined ? decl.param.type?.getText() : undefined;
      if (type && /\bAxios(Instance|Static)\b/.test(type)) return { lib: 'axios', baseUnknown: true };
      return type && /\bKyInstance\b/.test(type) ? { lib: 'ky', baseUnknown: true } : undefined;
    }
    if (decl.kind !== 'opaque') return undefined;
    // `let client; ... client ??= axios.create()`: a lazily built singleton
    for (const value of this.assignments(scope.file.sf).get(id.text) ?? []) {
      const found = this.client(scope, value, seen);
      if (found) return found;
    }
    return undefined;
  }

  private readonly assigned = new WeakMap<ts.SourceFile, Map<string, ts.Expression[]>>();

  /** What is assigned to each name, in source order. Read once: this is asked on every call. */
  private assignments(sf: ts.SourceFile): Map<string, ts.Expression[]> {
    let found = this.assigned.get(sf);
    if (found) return found;
    const { ts } = this;
    const byName = new Map<string, ts.Expression[]>();
    this.assigned.set(sf, (found = byName));
    this.sources.ctx.walk(sf, (n) => {
      if (!ts.isBinaryExpression(n) || !ts.isIdentifier(n.left)) return;
      const op = n.operatorToken.kind;
      if (op !== ts.SyntaxKind.EqualsToken && op !== ts.SyntaxKind.QuestionQuestionEqualsToken && op !== ts.SyntaxKind.BarBarEqualsToken) return;
      const list = byName.get(n.left.text);
      if (list) list.push(n.right);
      else byName.set(n.left.text, [n.right]);
    });
    return found;
  }

  private classMember(scope: Scope, at: ts.Node, name: string, seen: Set<ts.Node>): Client | undefined {
    const { ts } = this;
    let cls: ts.ClassLikeDeclaration | undefined;
    for (let n: ts.Node | undefined = at.parent; n && !cls; n = n.parent) if (ts.isClassLike(n)) cls = n;
    if (!cls) return undefined;
    for (const m of cls.members) {
      if (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === name && m.initializer) return this.client(scope, m.initializer, seen);
    }
    let found: Client | undefined;
    const visit = (n: ts.Node) => {
      if (found) return;
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(n.left) &&
        n.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
        n.left.name.text === name
      ) {
        found = this.client(scope, n.right, seen);
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(cls);
    return found;
  }
}

