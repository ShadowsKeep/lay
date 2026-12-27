/**
 * A request written in a helper, drawn at the code that asks for it: `api.widgets()` -> `request(path)`
 * -> `fetch`. Callees are resolved by name with the parser only, and their arguments are put into the
 * URL. A "request function" makes a request in its own body: itself, or through another one.
 */
import type ts from 'typescript';
import type { CallFinder, Client, HttpCall } from './calls.js';
import type { FileScope, Sources } from './sources.js';
import { type Scope, type Self, scopeOf } from './values.js';

/** Functions between a call and the request it stands for. */
const MAX_FUNCTIONS = 4;
/** Calls looked at for one call site, so that helpers calling helpers cannot blow up. */
const MAX_VISITS = 300;
/** Rounds of "whoever calls a request function is one too". */
const ROUNDS = 3;
/** Exports a framework calls by itself, in a route folder. */
const HANDLERS = ['default', 'GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

interface Target {
  fn: ts.FunctionLikeDeclaration;
  file: FileScope;
  self?: Self;
}

type Member = Target | { expr: ts.Expression; scope: Scope };

/** What `x` in `x.name` stands for. `self` is absent for a class used by its name (static members). */
type Holder =
  | { t: 'object'; node: ts.ObjectLiteralExpression; scope: Scope }
  | { t: 'class'; cls: ts.ClassLikeDeclaration; file: FileScope; self?: Self }
  | { t: 'module'; rel: string };

interface Found {
  call: HttpCall;
  /** The request as written. */
  origin: ts.CallExpression;
  through: string[];
}

interface Budget {
  left: number;
  /** How often following stopped short of what it was asked. */
  cuts: number;
}

/** The same object or class, built from the same written arguments. */
const same = (a: Holder, b: Holder): boolean => nodeOf(a) === nodeOf(b) && builtWith(a) === builtWith(b);

const nodeOf = (holder: Holder): ts.Node | string => (holder.t === 'object' ? holder.node : holder.t === 'class' ? holder.cls : holder.rel);

const builtWith = (holder: Holder): string => {
  const args = holder.t === 'object' ? holder.scope.args : holder.t === 'class' ? holder.self?.args : undefined;
  return JSON.stringify([...(args?.values() ?? [])].map((a) => a.expr.getText()));
};

export class Follower {
  /** Requests whose path a caller supplies: their own report reaches no route. */
  readonly unrouted = new Set<ts.CallExpression>();
  /** Requests a helper keeps to itself (a token refresh): never drawn anywhere else. */
  readonly held = new Set<ts.CallExpression>();
  /** Callee name -> the function it was resolved to. */
  private readonly uses = new Map<ts.Node, ts.FunctionLikeDeclaration>();

  private readonly names = new Set<string>();
  private readonly owners = new Set<ts.Node>();
  private readonly aliasCache = new Map<string, { at: number; names: Set<string> }>();
  /** The functions each file imports, under their names there. */
  private readonly importCache = new Map<string, Array<{ name: string; fn: ts.Node }>>();
  private readonly rawCache = new Map<ts.Node, Found[]>();
  private defaults: (rel: string) => Client | undefined = () => undefined;
  private prepared = false;
  private readonly relOf: ReadonlyMap<ts.SourceFile, string>;

  constructor(
    private readonly finder: CallFinder,
    private readonly direct: ReadonlyArray<{ file: FileScope; call: HttpCall }>,
    private readonly files: readonly FileScope[],
  ) {
    this.relOf = new Map(files.map((f) => [f.sf, f.rel]));
  }

  private get sources(): Sources {
    return this.finder.sources;
  }

  private get ts() {
    return this.sources.ts;
  }

  /** Requests reached through repo functions; `node` is the call in `file`, `through` the function names. */
  follow(file: FileScope, defaults: (rel: string) => Client | undefined): HttpCall[] {
    this.defaults = defaults;
    this.prepare();
    const { ts } = this;
    const out: HttpCall[] = [];
    this.sources.ctx.walk(file.sf, (node) => {
      if (!ts.isCallExpression(node) || !this.mayFollow(file, node)) return;
      const scope = scopeOf(file);
      // what the call itself requests is reported already
      const found = this.at(scope, node, 0, false, { left: MAX_VISITS, cuts: 0 }).filter((f) => !(f.origin === node && !f.through.length));
      for (const f of found) {
        // the enclosing function only hands its own parameter on: there is no request to show yet
        if (f.call.supplied?.some((p) => contains(p.parent, node))) continue;
        out.push({ ...f.call, node, origin: f.origin, through: f.through, url: f.call.url.map((a) => ({ ...a, inferred: true })) });
      }
      if (found.length) this.markUnrouted(scope, node);
    });
    return out;
  }

  /**
   * Whether the request function around a node may keep quiet: every use of it, in all the files, is a
   * call that was followed. Ask only after every file was followed. When unsure, the answer is no.
   */
  covered(): (site: ts.Node) => boolean {
    const candidates = new Set<ts.FunctionLikeDeclaration>();
    // recursion is not a use
    for (const [name, fn] of this.uses) if (!contains(fn, name)) candidates.add(fn);
    for (const fn of candidates) if (this.isEntry(fn)) candidates.delete(fn);
    if (candidates.size) this.dropEscaped(candidates);
    return (site) => {
      const fn = this.ownerOf(site);
      return !!fn && candidates.has(fn);
    };
  }

  private isEntry(fn: ts.FunctionLikeDeclaration): boolean {
    const rel = this.relOf.get(fn.getSourceFile());
    if (!rel || !/(^|\/)(app|pages)\//.test(rel)) return false;
    return HANDLERS.some((name) => {
      const decl = this.sources.exported(rel, name);
      return decl?.kind === 'function' && decl.fn === fn;
    });
  }

  /** Removes what is also used in another way than by calling it. */
  private dropEscaped(candidates: Set<ts.FunctionLikeDeclaration>): void {
    const { ts } = this;
    // the objects and classes that hold a candidate
    const holders = new Map<ts.Node, ts.FunctionLikeDeclaration[]>();
    const names = new Set<string>();
    const holderNames = new Set<string>();
    for (const fn of candidates) {
      const holder = this.holderOfFunction(fn);
      if (holder === 'unnamed') {
        candidates.delete(fn);
        continue;
      }
      const own = this.nameOf(fn);
      if (own) names.add(own);
      if (!holder) continue;
      holders.set(holder.node, [...(holders.get(holder.node) ?? []), fn]);
      if (holder.name) holderNames.add(holder.name);
    }
    const drop = (held: ts.Node) => {
      for (const fn of holders.get(held) ?? []) candidates.delete(fn);
    };
    const nodeOf = (holder: Holder | undefined): ts.Node | undefined => (holder?.t === 'object' ? holder.node : holder?.t === 'class' ? holder.cls : undefined);

    for (const file of this.files) {
      const scope = scopeOf(file);
      const local = new Set<string>();
      const modules = new Map<string, string>();
      // the names candidates and their holders go by in this file
      this.sources.ctx.walk(file.sf, (n) => {
        if (ts.isImportDeclaration(n) && n.importClause) {
          const bindings: ts.Identifier[] = n.importClause.name ? [n.importClause.name] : [];
          const named = n.importClause.namedBindings;
          if (named && ts.isNamedImports(named)) bindings.push(...named.elements.map((el) => el.name));
          for (const id of bindings) {
            const target = this.resolve(scope, id);
            const held = nodeOf(this.holder(scope, id, 0));
            if ((target && candidates.has(target.fn)) || (held && holders.has(held))) local.add(id.text);
          }
          if (named && ts.isNamespaceImport(named) && ts.isStringLiteralLike(n.moduleSpecifier)) {
            const rel = this.sources.resolveModule(file.rel, n.moduleSpecifier.text);
            if (rel) modules.set(named.name.text, rel);
          }
        } else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isNewExpression(this.sources.unwrap(n.initializer))) {
          const held = nodeOf(this.holder(scope, n.name, 0));
          if (held && holders.has(held)) local.add(n.name.text);
        }
      });
      this.sources.ctx.walk(file.sf, (n) => {
        if (!ts.isIdentifier(n)) return;
        const module = modules.get(n.text);
        if (module && !this.isDeclarationName(n) && !memberAccessed(ts, n)) {
          // the whole module is handed on, and with it everything it exports
          for (const fn of candidates) {
            const name = this.nameOf(fn);
            const decl = name ? this.sources.exported(module, name) : undefined;
            if (decl?.kind === 'function' && decl.fn === fn) candidates.delete(fn);
          }
          for (const held of holders.keys()) {
            if (held.getSourceFile() === this.sources.file(module)?.sf) drop(held);
          }
        }
        if (!names.has(n.text) && !holderNames.has(n.text) && !local.has(n.text)) return;
        const parent = n.parent;
        const property = ts.isPropertyAccessExpression(parent) && parent.name === n;
        if (!property && this.isDeclarationName(n)) return;
        const expr = property ? parent : n;
        const target = this.resolve(scope, expr);
        if (target && candidates.has(target.fn)) {
          if (!contains(target.fn, n) && this.uses.get(n) !== target.fn) candidates.delete(target.fn);
          return;
        }
        const held = nodeOf(this.holder(scope, expr, 0));
        if (held && holders.has(held) && !memberAccessed(ts, expr)) drop(held);
      });
    }
  }

  /** The object literal or class `fn` is a member of; 'unnamed' when nothing names that object. */
  private holderOfFunction(fn: ts.FunctionLikeDeclaration): { node: ts.Node; name?: string } | 'unnamed' | undefined {
    const { ts } = this;
    const parent = fn.parent;
    const cls = ts.isClassLike(parent) ? parent : ts.isPropertyDeclaration(parent) && ts.isClassLike(parent.parent) ? parent.parent : undefined;
    if (cls) return { node: cls, name: cls.name?.text };
    let at: ts.Node = fn;
    let object: ts.ObjectLiteralExpression | undefined;
    for (;;) {
      const up: ts.Node = at.parent;
      if (ts.isPropertyAssignment(up)) object = up.parent;
      else if (ts.isMethodDeclaration(at) && ts.isObjectLiteralExpression(up)) object = up;
      else break;
      at = object;
      while (isWrapper(ts, at.parent)) at = at.parent;
    }
    if (!object) return undefined;
    if (ts.isVariableDeclaration(at.parent) && ts.isIdentifier(at.parent.name)) return { node: object, name: at.parent.name.text };
    return ts.isExportAssignment(at.parent) ? { node: object } : 'unnamed';
  }

  /** A name being declared, imported, exported or used as a type: not a use of the value. */
  private isDeclarationName(id: ts.Identifier): boolean {
    const { ts } = this;
    const p = id.parent;
    if (ts.isImportClause(p) || ts.isImportSpecifier(p) || ts.isNamespaceImport(p) || ts.isExportSpecifier(p) || ts.isExportAssignment(p)) return true;
    if (
      (ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassDeclaration(p) || ts.isMethodDeclaration(p) ||
        ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p) || ts.isPropertySignature(p) || ts.isMethodSignature(p)) &&
      p.name === id
    )
      return true;
    for (let n: ts.Node = p; n && !ts.isStatement(n); n = n.parent) if (ts.isTypeNode(n)) return true;
    return false;
  }

  private nameNode(callee: ts.Expression): ts.Node | undefined {
    const e = this.sources.unwrap(callee);
    if (this.ts.isIdentifier(e)) return e;
    return this.ts.isPropertyAccessExpression(e) ? e.name : undefined;
  }

  private mayFollow(file: FileScope, call: ts.CallExpression): boolean {
    return this.leads(file, call.expression) || this.namedQueries(call).some((q) => this.leads(file, q));
  }

  /** The requests one call expression makes, seen from `scope`. */
  private at(scope: Scope, node: ts.CallExpression, depth: number, raw: boolean, budget: Budget): Found[] {
    const out: Found[] = [];
    const into = (callee: ts.Expression, args: readonly ts.Expression[]) => {
      const target = this.leads(scope.file, callee) ? this.resolve(scope, callee) : undefined;
      if (!target) return;
      const label = this.label(callee);
      const cuts = budget.cuts;
      for (const f of this.requests(target, scope, args, depth + 1, raw, budget)) out.push({ ...f, through: [label, ...f.through] });
      // cut short, part of what it requests is drawn nowhere else: the report inside has to stay
      const name = this.nameNode(callee);
      if (name && budget.cuts === cuts) this.uses.set(name, target.fn);
    };
    // `queryFn: api.widgets` is a call the library makes
    for (const named of this.namedQueries(node)) into(named, []);
    const own = this.finder.matchIn(scope, node, this.defaults(scope.file.rel));
    if (own) out.push({ call: own, origin: node, through: [] });
    else into(node.expression, node.arguments);
    return out;
  }

  /** The requests of calling `target` with `args`. `raw`: nothing is held back. */
  private requests(target: Target, caller: Scope, args: readonly ts.Expression[], depth: number, raw: boolean, budget: Budget): Found[] {
    const { fn, file } = target;
    if (!fn.body || caller.within?.has(fn)) return [];
    if (depth > MAX_FUNCTIONS) {
      budget.cuts++;
      return [];
    }
    const scope: Scope = { ...this.finder.evaluator.bind(caller, fn, file, args), self: target.self };
    // a function that takes the path: what it does without any parameter is its own business
    const holds = !raw && this.supplies(target).size > 0;
    const out: Found[] = [];
    this.ownCalls(fn, (node) => {
      if (--budget.left < 0) {
        budget.cuts++;
        return;
      }
      const found = this.at(scope, node, depth, raw, budget);
      if (!holds || this.usesParameter(fn, file, node)) out.push(...found);
      else for (const f of found) this.held.add(f.origin);
    });
    return out;
  }

  /** What `target` requests with no arguments given. */
  private raw(target: Target): Found[] {
    let found = this.rawCache.get(target.fn);
    if (!found) {
      this.rawCache.set(target.fn, []);
      found = this.requests(target, { ...scopeOf(target.file), self: target.self }, [], 1, true, { left: MAX_VISITS, cuts: 0 });
      this.rawCache.set(target.fn, found);
    }
    return found;
  }

  /** The parameters of `target` that give a request its path. */
  private supplies(target: Target): Set<ts.ParameterDeclaration> {
    const own = new Set<ts.ParameterDeclaration>(target.fn.parameters);
    return new Set(this.raw(target).flatMap((f) => f.call.supplied ?? []).filter((p) => own.has(p)));
  }

  private markUnrouted(scope: Scope, node: ts.CallExpression): void {
    const target = this.resolve(scope, node.expression);
    if (!target) return;
    const params = this.supplies(target);
    const given = [...params].some((p) => {
      const arg = node.arguments[target.fn.parameters.indexOf(p)];
      return !!arg && this.finder.evaluator.eval(scope, arg).some((a) => a.parts[0]?.t === 'lit' && a.parts[0].v.startsWith('/'));
    });
    if (!given) return;
    for (const f of this.raw(target)) if (f.call.supplied?.some((p) => params.has(p))) this.unrouted.add(f.origin);
  }

  private usesParameter(fn: ts.FunctionLikeDeclaration, file: FileScope, node: ts.Node): boolean {
    const { ts } = this;
    const params = new Set<ts.Node>(fn.parameters);
    const seen = new Set<ts.Node>();
    const uses = (n: ts.Node): true | undefined => {
      if (!ts.isIdentifier(n)) return ts.forEachChild(n, uses);
      const parent = n.parent;
      if ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === n) return undefined;
      const decl = this.sources.resolve(file, n);
      if (decl?.kind === 'param') return params.has(decl.param) || undefined;
      // `const url = base + path; fetch(url)`
      if ((decl?.kind === 'const' || decl?.kind === 'prop') && decl.file.rel === file.rel && contains(fn, decl.init) && !seen.has(decl.init)) {
        seen.add(decl.init);
        return uses(decl.init);
      }
      return undefined;
    };
    return !!uses(node);
  }

  // -------------------------------------------------------------------------------------------
  // Which names can lead to a request
  // -------------------------------------------------------------------------------------------

  private prepare(): void {
    if (this.prepared) return;
    this.prepared = true;
    for (const { call } of this.direct) this.own(call.node);
    for (let round = 0; round < ROUNDS; round++) {
      const before = this.owners.size;
      for (const file of this.files) {
        this.sources.ctx.walk(file.sf, (node) => {
          if (this.ts.isCallExpression(node) && this.mayFollow(file, node)) this.own(node);
        });
      }
      if (this.owners.size === before) break;
    }
  }

  /** The function a request belongs to is a request function. */
  private own(node: ts.Node): void {
    const fn = this.ownerOf(node);
    if (!fn) return;
    this.owners.add(fn);
    const name = this.nameOf(fn);
    if (name) this.names.add(name);
  }

  /** The function a node runs in: callbacks passed on belong to the function that passes them. */
  private ownerOf(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
    let fn = this.enclosing(node);
    while (fn && this.runsHere(fn)) fn = this.enclosing(fn);
    return fn;
  }

  private enclosing(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
    for (let n = node.parent; n; n = n.parent) if (this.ts.isFunctionLike(n) && 'body' in n) return n as ts.FunctionLikeDeclaration;
    return undefined;
  }

  /** Passed to a call (also inside its options) or run at once, rather than returned or stored. */
  private runsHere(fn: ts.Node): boolean {
    const { ts } = this;
    for (let p = fn.parent; p; p = p.parent) {
      if (ts.isCallExpression(p) || ts.isNewExpression(p)) return true;
      const through =
        ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p) || ts.isNonNullExpression(p) ||
        ts.isObjectLiteralExpression(p) || ts.isPropertyAssignment(p) || ts.isArrayLiteralExpression(p) || ts.isSpreadElement(p) ||
        ts.isSpreadAssignment(p) || ts.isConditionalExpression(p) || ts.isBinaryExpression(p);
      if (!through) return false;
    }
    return false;
  }

  private nameOf(fn: ts.FunctionLikeDeclaration): string | undefined {
    const { ts } = this;
    const own = (fn as { name?: ts.PropertyName }).name;
    if (own && (ts.isIdentifier(own) || ts.isStringLiteralLike(own))) return own.text;
    const parent = fn.parent;
    if ((ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) && ts.isIdentifier(parent.name)) return parent.name.text;
    return undefined;
  }

  private imported(file: FileScope): Array<{ name: string; fn: ts.Node }> {
    let found = this.importCache.get(file.rel);
    if (!found) {
      const { ts } = this;
      found = [];
      for (const st of file.sf.statements) {
        if (!ts.isImportDeclaration(st) || !st.importClause) continue;
        const bindings: ts.Identifier[] = st.importClause.name ? [st.importClause.name] : [];
        const named = st.importClause.namedBindings;
        if (named && ts.isNamedImports(named)) bindings.push(...named.elements.map((el) => el.name));
        for (const id of bindings) {
          const decl = this.sources.resolve(file, id);
          if (decl?.kind === 'function') found.push({ name: id.text, fn: decl.fn });
        }
      }
      this.importCache.set(file.rel, found);
    }
    return found;
  }

  /** Local names of this file that stand for a request function under another name. */
  private aliases(file: FileScope): Set<string> {
    const cached = this.aliasCache.get(file.rel);
    if (cached?.at === this.owners.size) return cached.names;
    const { ts } = this;
    const names = new Set<string>();
    for (const { name, fn } of this.imported(file)) if (this.owners.has(fn)) names.add(name);
    for (const st of file.sf.statements) {
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          const init = d.initializer && this.sources.unwrap(d.initializer);
          if (!ts.isIdentifier(d.name) || !init) continue;
          if ((ts.isIdentifier(init) && this.names.has(init.text)) || (ts.isPropertyAccessExpression(init) && this.names.has(init.name.text))) names.add(d.name.text);
        }
      }
    }
    this.aliasCache.set(file.rel, { at: this.owners.size, names });
    return names;
  }

  private leads(file: FileScope, callee: ts.Expression): boolean {
    const { ts, sources } = this;
    let e = sources.unwrap(callee);
    const last = ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : undefined;
    if (last === undefined) return false;
    while (ts.isPropertyAccessExpression(e)) e = sources.unwrap(e.expression);
    const first = ts.isIdentifier(e) ? e.text : undefined;
    const aliases = this.aliases(file);
    return [first, last].some((n) => n !== undefined && (this.names.has(n) || aliases.has(n)));
  }

  private label(callee: ts.Expression): string {
    const { ts, sources } = this;
    const e = sources.unwrap(callee);
    if (ts.isIdentifier(e)) return e.text;
    if (!ts.isPropertyAccessExpression(e)) return 'call';
    const base = sources.unwrap(e.expression);
    return ts.isIdentifier(base) ? `${base.text}.${e.name.text}` : e.name.text;
  }

  /** `queryFn` / `mutationFn` given by name in the arguments of a call. */
  private namedQueries(call: ts.CallExpression): ts.Expression[] {
    const { ts } = this;
    const out: ts.Expression[] = [];
    for (const arg of call.arguments) {
      if (!ts.isObjectLiteralExpression(arg)) continue;
      for (const p of arg.properties) {
        const name = p.name && ts.isIdentifier(p.name) ? p.name.text : undefined;
        if (name !== 'queryFn' && name !== 'mutationFn') continue;
        if (ts.isShorthandPropertyAssignment(p)) out.push(p.name);
        else if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.initializer) || ts.isPropertyAccessExpression(p.initializer))) out.push(p.initializer);
      }
    }
    return out;
  }

  /** Calls made by the body of `fn` itself, callbacks it passes on included. */
  private ownCalls(fn: ts.FunctionLikeDeclaration, visit: (call: ts.CallExpression) => void): void {
    const { ts } = this;
    const walk = (n: ts.Node): void => {
      if (ts.isFunctionLike(n) && !this.runsHere(n)) return;
      if (ts.isCallExpression(n)) visit(n);
      ts.forEachChild(n, walk);
    };
    if (fn.body) walk(fn.body);
  }

  // -------------------------------------------------------------------------------------------
  // Which function a callee is
  // -------------------------------------------------------------------------------------------

  private resolve(scope: Scope, expr: ts.Expression, depth = 0): Target | undefined {
    const { ts, sources } = this;
    if (depth > 8) return undefined;
    const e = sources.unwrap(expr);
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { fn: e, file: scope.file, self: scope.self };
    if (ts.isPropertyAccessExpression(e)) {
      const holder = this.holder(scope, e.expression, depth + 1);
      return holder && this.target(this.member(holder, e.name.text, depth + 1), depth + 1);
    }
    if (!ts.isIdentifier(e)) return undefined;
    const decl = sources.resolve(scope.file, e);
    if (decl?.kind === 'function') return { fn: decl.fn, file: decl.file };
    if (decl?.kind === 'const') return this.resolve(within(scope, decl.file), decl.init, depth + 1);
    if (decl?.kind === 'prop') {
      const holder = this.holder(within(scope, decl.file), decl.init, depth + 1);
      return holder && this.target(this.member(holder, decl.prop, depth + 1), depth + 1);
    }
    if (decl?.kind === 'param' && decl.prop === undefined) {
      const bound = scope.args.get(decl.param);
      return bound && this.resolve(bound.scope, bound.expr, depth + 1);
    }
    return undefined;
  }

  private target(member: Member | undefined, depth: number): Target | undefined {
    if (!member) return undefined;
    return 'fn' in member ? member : this.resolve(member.scope, member.expr, depth + 1);
  }

  private holderOfMember(member: Member | undefined, depth: number): Holder | undefined {
    return member && 'expr' in member ? this.holder(member.scope, member.expr, depth + 1) : undefined;
  }

  private holder(scope: Scope, expr: ts.Expression, depth: number): Holder | undefined {
    const { ts, sources } = this;
    if (depth > 8) return undefined;
    const e = sources.unwrap(expr);
    if (e.kind === ts.SyntaxKind.ThisKeyword) {
      if (scope.self) return { t: 'class', cls: scope.self.cls, file: scope.file, self: scope.self };
      for (let n: ts.Node | undefined = e.parent; n; n = n.parent) {
        if (ts.isClassLike(n)) return { t: 'class', cls: n, file: scope.file, self: { cls: n, args: new Map() } };
        if (ts.isObjectLiteralExpression(n)) return { t: 'object', node: n, scope };
      }
      return undefined;
    }
    if (ts.isObjectLiteralExpression(e)) return { t: 'object', node: e, scope };
    if (ts.isNewExpression(e)) {
      const found = this.classOf(scope, e.expression);
      if (!found) return undefined;
      const args: Scope['args'] = new Map();
      const constructor = found.cls.members.find(ts.isConstructorDeclaration);
      constructor?.parameters.forEach((p, i) => {
        const arg = e.arguments?.[i];
        if (arg) args.set(p, { expr: arg, scope });
      });
      return { t: 'class', cls: found.cls, file: found.file, self: { cls: found.cls, args } };
    }
    if (ts.isPropertyAccessExpression(e)) {
      const holder = this.holder(scope, e.expression, depth + 1);
      return holder && this.holderOfMember(this.member(holder, e.name.text, depth + 1), depth);
    }
    if (ts.isCallExpression(e)) {
      let only: Holder | undefined;
      for (const returned of this.finder.evaluator.inline(scope, e, 0)) {
        // `return null` gives nothing to call
        if (returned.expr.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(returned.expr) && returned.expr.text === 'undefined')) continue;
        const holder = this.holder(returned.scope, returned.expr, depth + 1);
        if (!holder || (only && !same(only, holder))) return undefined;
        only = holder;
      }
      return only;
    }
    if (!ts.isIdentifier(e)) return undefined;
    const decl = sources.resolve(scope.file, e);
    if (decl?.kind === 'const') return this.holder(within(scope, decl.file), decl.init, depth + 1);
    if (decl?.kind === 'class') return { t: 'class', cls: decl.node, file: decl.file };
    if (decl?.kind === 'import' && decl.imported === '*') {
      const rel = sources.resolveModule(decl.file.rel, decl.spec);
      return rel ? { t: 'module', rel } : undefined;
    }
    if (decl?.kind === 'prop') {
      const holder = this.holder(within(scope, decl.file), decl.init, depth + 1);
      return holder && this.holderOfMember(this.member(holder, decl.prop, depth + 1), depth);
    }
    if (decl?.kind === 'param' && decl.prop === undefined) {
      const bound = scope.args.get(decl.param);
      return bound && this.holder(bound.scope, bound.expr, depth + 1);
    }
    return undefined;
  }

  private classOf(scope: Scope, expr: ts.Expression): { cls: ts.ClassLikeDeclaration; file: FileScope } | undefined {
    const e = this.sources.unwrap(expr);
    const decl = this.ts.isIdentifier(e) ? this.sources.resolve(scope.file, e) : undefined;
    return decl?.kind === 'class' ? { cls: decl.node, file: decl.file } : undefined;
  }

  private member(holder: Holder, name: string, depth: number): Member | undefined {
    const { ts } = this;
    if (depth > 8) return undefined;
    const named = (n: ts.PropertyName | undefined): boolean => !!n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && n.text === name;
    if (holder.t === 'module') {
      const decl = this.sources.exported(holder.rel, name);
      if (decl?.kind === 'function') return { fn: decl.fn, file: decl.file };
      return decl?.kind === 'const' ? { expr: decl.init, scope: scopeOf(decl.file) } : undefined;
    }
    if (holder.t === 'object') {
      let out: Member | undefined;
      for (const p of holder.node.properties) {
        if (ts.isSpreadAssignment(p)) {
          const spread = this.holder(holder.scope, p.expression, depth + 1);
          out = (spread && this.member(spread, name, depth + 1)) ?? out;
        } else if (!named(p.name)) continue;
        else if (ts.isPropertyAssignment(p)) out = { expr: p.initializer, scope: holder.scope };
        else if (ts.isShorthandPropertyAssignment(p)) out = { expr: p.name, scope: holder.scope };
        else if (ts.isMethodDeclaration(p)) out = { fn: p, file: holder.scope.file };
      }
      return out;
    }
    const { cls, file, self } = holder;
    for (const m of cls.members) {
      if (!named(m.name)) continue;
      const isStatic = ts.canHaveModifiers(m) && !!ts.getModifiers(m)?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword);
      if (isStatic === !!self) continue;
      if (ts.isMethodDeclaration(m) && m.body) return { fn: m, file, self };
      if (ts.isPropertyDeclaration(m) && m.initializer) return { expr: m.initializer, scope: { ...scopeOf(file), ...(self ? { args: self.args, self } : {}) } };
    }
    const parent = cls.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
    const found = parent && this.classOf(scopeOf(file), parent.expression);
    return found && this.member({ t: 'class', cls: found.cls, file: found.file, self }, name, depth + 1);
  }
}

const isWrapper = (api: typeof import('typescript'), n: ts.Node): boolean =>
  api.isParenthesizedExpression(n) || api.isAsExpression(n) || api.isSatisfiesExpression(n) || api.isNonNullExpression(n);

/** Is the value only read for one of its members: `x.name`, `x['name']`, `new X().name`, `const x = new X()`? */
function memberAccessed(api: typeof import('typescript'), expr: ts.Node): boolean {
  let at = expr;
  while (isWrapper(api, at.parent)) at = at.parent;
  const p = at.parent;
  if (api.isPropertyAccessExpression(p)) return p.expression === at;
  if (api.isElementAccessExpression(p)) return p.expression === at && api.isStringLiteralLike(p.argumentExpression);
  // `new Client()` is the instance: what matters is how that is used
  if (api.isNewExpression(p) && p.expression === at) {
    let made: ts.Node = p;
    while (isWrapper(api, made.parent)) made = made.parent;
    return api.isVariableDeclaration(made.parent) || (api.isPropertyAccessExpression(made.parent) && made.parent.expression === made);
  }
  return false;
}

const within = (scope: Scope, file: FileScope): Scope => (file.rel === scope.file.rel ? scope : scopeOf(file));

const contains = (outer: ts.Node, inner: ts.Node): boolean => outer.getSourceFile() === inner.getSourceFile() && inner.pos >= outer.pos && inner.end <= outer.end;
