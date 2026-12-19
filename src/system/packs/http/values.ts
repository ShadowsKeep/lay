/**
 * What URL does an expression produce? Follows consts, object literals, env reads, string methods
 * that keep the prefix, `new URL()` and small repo functions that return a URL. Anything else is
 * "any": it is never guessed.
 */
import type ts from 'typescript';
import { readExpoConfig } from '../../runtime/expo-config.js';
import type { Decl, FileScope, Sources } from './sources.js';

/** `param`: the unknown value is a parameter no call has given a value. */
export type Part = { t: 'lit'; v: string } | { t: 'env'; name: string } | { t: 'any'; param?: boolean; of?: ts.ParameterDeclaration };

export interface Alt {
  parts: Part[];
  /** The value rests on a heuristic (a default behind an unknown value, a branch that was not static). */
  inferred?: boolean;
  /** `process.env.X ?? 'http://...'`: the value used when the variable is unset. */
  fallback?: Part[];
  /** An empty value that stands beside one not known at all: `id ?? ''`. */
  maybe?: boolean;
  /** A parameter nobody bound may supply the path, so no route is known to serve it. */
  open?: boolean;
}

export interface Scope {
  file: FileScope;
  /** Arguments of the calls followed so far. */
  args: Map<ts.ParameterDeclaration, { expr: ts.Expression; scope: Scope }>;
  /** Functions being inlined, so recursion is followed once. */
  within?: ReadonlySet<ts.Node>;
  /** The class instance `this` stands for, with its constructor's arguments. */
  self?: Self;
  /** Parameters the followed call passed nothing for. */
  absent?: ReadonlySet<ts.ParameterDeclaration>;
}

export interface Self {
  cls: ts.ClassLikeDeclaration;
  args: Scope['args'];
}

const MAX_DEPTH = 10;
const MAX_ALTS = 4;
/** Expressions one URL may take to work out, so branching code cannot blow up. */
const MAX_STEPS = 2000;

export const scopeOf = (file: FileScope): Scope => ({ file, args: new Map() });
export const unknown = (): Alt[] => [{ parts: [{ t: 'any' }] }];
// an empty string has no parts: it is a value, not an unknown one
const literal = (v: string): Alt[] => [{ parts: v ? [{ t: 'lit', v }] : [] }];
export const isUnknown = (a: Alt): boolean => a.parts.length > 0 && a.parts.every((p) => p.t === 'any');
const parameter = (of: ts.ParameterDeclaration): Alt[] => [{ parts: [{ t: 'any', param: true, of }] }];

/** Does a parameter start the URL, or end its path glued to a word? Then it may be a path of its own. */
export function isOpen(parts: readonly Part[]): boolean {
  const param = (p: Part | undefined) => p?.t === 'any' && !!p.param;
  if (param(parts[0])) {
    const next = parts[1];
    // `${base}/users`: what follows says where the path starts
    return !(next?.t === 'lit' && next.v.startsWith('/'));
  }
  return parts.some((part, i) => {
    if (i === 0 || !param(part)) return false;
    const before = parts[i - 1];
    const after = parts[i + 1];
    if (before.t !== 'lit' || !/[A-Za-z0-9]$/.test(before.v) || keyOf(parts.slice(0, i)).includes('?')) return false;
    return !after || (after.t === 'lit' && /^[?#]/.test(after.v));
  });
}

export function normalize(parts: readonly Part[]): Part[] {
  const out: Part[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (p.t === 'lit') {
      if (p.v === '') continue;
      if (last?.t === 'lit') out[out.length - 1] = { t: 'lit', v: last.v + p.v };
      else out.push(p);
    } else if (p.t === 'any' && last?.t === 'any') {
      if (p.param) out[out.length - 1] = p;
    } else out.push(p);
  }
  return out;
}

export const keyOf = (parts: readonly Part[]): string => parts.map((p) => (p.t === 'lit' ? p.v : p.t === 'env' ? '${' + p.name + '}' : '*')).join('');

function dedupe(alts: Alt[]): Alt[] {
  const seen = new Map<string, Alt>();
  for (const a of alts) {
    const k = `${keyOf(a.parts)}\u0000${a.fallback ? keyOf(a.fallback) : ''}`;
    const first = seen.get(k);
    if (!first) seen.set(k, a);
    else if ((a.maybe && !first.maybe) || (a.open && !first.open)) seen.set(k, { ...first, ...(a.maybe ? { maybe: true } : {}), ...(a.open ? { open: true } : {}) });
  }
  return Array.from(seen.values()).slice(0, MAX_ALTS);
}

/** Alternatives of several possible values: unknown branches are dropped (and the rest marked inferred). */
function union(lists: Alt[][]): Alt[] {
  const all = lists.flat();
  const known = all.filter((a) => !isUnknown(a));
  if (!known.length) return unknown();
  if (known.length === all.length) return dedupe(known);
  return dedupe(known.map((a) => ({ ...a, inferred: true, ...(a.parts.length ? {} : { maybe: true }) })));
}

export function concat(a: Alt[], b: Alt[]): Alt[] {
  const out: Alt[] = [];
  for (const x of a) {
    for (const y of b) {
      const alt: Alt = { parts: normalize([...x.parts, ...y.parts]) };
      if (x.inferred || y.inferred) alt.inferred = true;
      if (!alt.parts.length && (x.maybe || y.maybe)) alt.maybe = true;
      if (x.open || y.open) alt.open = true;
      if (x.fallback || y.fallback) alt.fallback = normalize([...(x.fallback ?? x.parts), ...(y.fallback ?? y.parts)]);
      out.push(alt);
    }
  }
  return dedupe(out);
}

/**
 * `piece` put after `prefix` where `next` is the text that follows ('' at the end, undefined when
 * unknown). An empty value that would leave a whole path segment empty is not one of its values.
 */
function inSegment(prefix: Alt[], piece: Alt[], next: string | undefined): Alt[] {
  const emptied = next !== undefined && (next === '' || /^[/?#]/.test(next)) && prefix.every((a) => {
    const last = a.parts[a.parts.length - 1];
    return last?.t === 'lit' && last.v.endsWith('/');
  });
  if (!emptied) return piece;
  const filled = piece.filter((a) => a.parts.length > 0);
  if (!piece.some((a) => a.maybe)) return filled.length ? filled : piece;
  return filled.length ? [...filled, ...unknown()] : unknown();
}

/** The parameters that give a URL its path: the whole of it, right after the origin, or glued to text. */
export function supplying(parts: readonly Part[]): ts.ParameterDeclaration[] {
  const out: ts.ParameterDeclaration[] = [];
  parts.forEach((part, i) => {
    if (part.t !== 'any' || !part.of) return;
    const after = parts[i + 1];
    if (i === 0) {
      if (!after || (after.t === 'lit' && /^[?#]/.test(after.v))) out.push(part.of);
      return;
    }
    const before = keyOf(parts.slice(0, i));
    if (/[?#]/.test(before)) return;
    const last = parts[i - 1];
    const base = parts[0].t === 'env' || (parts[0].t === 'any' && parts[0].param);
    const origin = (base && (i === 1 || (i === 2 && last.t === 'lit' && last.v === '/'))) || /^(?:(?:[a-z][a-z0-9+.-]*:)?\/\/[^/]+)?\/?$/i.test(before);
    if (origin || (last.t === 'lit' && !last.v.endsWith('/'))) out.push(part.of);
  });
  return out;
}

export class Evaluator {
  private steps = 0;

  constructor(readonly sources: Sources) {}

  private get ts() {
    return this.sources.ts;
  }

  eval(scope: Scope, expr: ts.Expression, depth = 0): Alt[] {
    const { ts, sources } = this;
    if (depth === 0) this.steps = 0;
    if (depth > MAX_DEPTH || ++this.steps > MAX_STEPS) return unknown();
    const e = sources.unwrap(expr);
    if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e)) return literal(e.text);
    const env = this.envName(scope, e, depth);
    if (env !== undefined) return [{ parts: [{ t: 'env', name: env }] }];
    const configured = this.fromAppConfig(scope, e);
    if (configured) return configured;
    if (ts.isTemplateExpression(e)) {
      let out = literal(e.head.text);
      e.templateSpans.forEach((span, i) => {
        const text = span.literal.text;
        const next = text !== '' || i === e.templateSpans.length - 1 ? text : undefined;
        out = concat(concat(out, inSegment(out, this.eval(scope, span.expression, depth + 1), next)), literal(text));
      });
      return out;
    }
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken) return this.sum(scope, e, depth);
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
        return this.withFallback(this.eval(scope, e.left, depth + 1), this.eval(scope, e.right, depth + 1));
      }
      return unknown();
    }
    if (ts.isConditionalExpression(e)) {
      const yes = this.eval(scope, e.whenTrue, depth + 1);
      const no = this.eval(scope, e.whenFalse, depth + 1);
      return this.ensuredSuffix(e.condition, yes, no) ?? union([yes, no]);
    }
    if (ts.isIdentifier(e)) return this.identifier(scope, e, depth);
    if (ts.isPropertyAccessExpression(e)) {
      if (e.expression.kind === ts.SyntaxKind.ThisKeyword && scope.self) return this.thisMember(scope, scope.self, e.name.text, depth);
      if (e.name.text === 'href') return this.eval(scope, e.expression, depth + 1);
      return this.property(scope, e.expression, e.name.text, depth);
    }
    if (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression)) {
      return this.property(scope, e.expression, e.argumentExpression.text, depth);
    }
    if (ts.isNewExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'URL') return this.url(scope, e.arguments ?? [], depth);
    if (ts.isCallExpression(e)) return this.call(scope, e, depth);
    return unknown();
  }

  /** process.env / import.meta.env, also through `const env = process.env`. */
  isEnvObject(scope: Scope, expr: ts.Expression, depth = 0): boolean {
    const { ts, sources } = this;
    const e = sources.unwrap(expr);
    if (ts.isPropertyAccessExpression(e) && e.name.text === 'env') {
      const base = sources.unwrap(e.expression);
      if (ts.isIdentifier(base)) return base.text === 'process' || base.text === 'Bun';
      return ts.isMetaProperty(base) && base.name.text === 'meta';
    }
    if (ts.isIdentifier(e) && depth < 4) {
      const decl = sources.resolve(scope.file, e);
      if (decl?.kind === 'const') return this.isEnvObject(scopeOf(decl.file), decl.init, depth + 1);
      if (decl?.kind === 'param' && decl.prop === undefined && decl.param.initializer) return this.isEnvObject(scope, decl.param.initializer, depth + 1);
    }
    return false;
  }

  /** Env var read by the expression, including `env[name]` where `name` is statically known. */
  envName(scope: Scope, expr: ts.Expression, depth = 0): string | undefined {
    const { ts } = this;
    const direct = this.sources.ctx.envVarName(expr);
    if (direct !== undefined) return direct;
    if (depth > MAX_DEPTH) return undefined;
    if (ts.isPropertyAccessExpression(expr)) return this.isEnvObject(scope, expr.expression) ? expr.name.text : undefined;
    if (ts.isElementAccessExpression(expr) && this.isEnvObject(scope, expr.expression)) {
      const alts = this.eval(scope, expr.argumentExpression, depth + 1);
      if (alts.length === 1 && alts[0].parts.length === 1 && alts[0].parts[0].t === 'lit') return alts[0].parts[0].v;
    }
    return undefined;
  }

  /** `Constants.expoConfig.extra.<key>`: what app.config says that value is. */
  private fromAppConfig(scope: Scope, expr: ts.Expression): Alt[] | undefined {
    const { ts } = this;
    if (ts.isPropertyAccessExpression(expr)) return this.isExtra(scope, expr.expression) ? this.extraValue(scope, expr.name.text) : undefined;
    if (!ts.isElementAccessExpression(expr) || !ts.isStringLiteralLike(expr.argumentExpression)) return undefined;
    return this.isExtra(scope, expr.expression) ? this.extraValue(scope, expr.argumentExpression.text) : undefined;
  }

  private extraValue(scope: Scope, key: string): Alt[] {
    const dir = this.sources.ctx.packageFor(scope.file.rel)?.dir ?? '';
    const value = readExpoConfig(this.sources.ctx, dir).extra[key];
    const fallback = (text: string | undefined): Pick<Alt, 'fallback'> => (text ? { fallback: [{ t: 'lit', v: text }] } : {});
    if (value?.kind === 'env') return [{ parts: [{ t: 'env', name: value.name }], ...fallback(value.fallback) }];
    return [{ parts: [{ t: 'env', name: `extra.${key}` }], ...fallback(value?.kind === 'written' ? value.value : undefined) }];
  }

  /** `Constants.expoConfig.extra`, directly, through a const, or with a `?? {}` behind it. */
  private isExtra(scope: Scope, expr: ts.Expression, depth = 0): boolean {
    const { ts, sources } = this;
    if (depth > 4) return false;
    const e = sources.unwrap(expr);
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      return (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) && this.isExtra(scope, e.left, depth + 1);
    }
    if (ts.isPropertyAccessExpression(e)) return e.name.text === 'extra' && this.isExpoConfig(scope, e.expression, depth + 1);
    if (!ts.isIdentifier(e)) return false;
    const decl = sources.resolve(scope.file, e);
    if (decl?.kind === 'const') return this.isExtra(scopeOf(decl.file), decl.init, depth + 1);
    return decl?.kind === 'prop' && decl.prop === 'extra' && this.isExpoConfig(scopeOf(decl.file), decl.init, depth + 1);
  }

  private isExpoConfig(scope: Scope, expr: ts.Expression, depth: number): boolean {
    const { ts, sources } = this;
    if (depth > 4) return false;
    const e = sources.unwrap(expr);
    if (ts.isPropertyAccessExpression(e)) {
      const base = sources.unwrap(e.expression);
      if (e.name.text !== 'expoConfig' || !ts.isIdentifier(base)) return false;
      const decl = sources.resolve(scope.file, base);
      return decl?.kind === 'import' && decl.spec === 'expo-constants';
    }
    if (!ts.isIdentifier(e)) return false;
    const decl = sources.resolve(scope.file, e);
    return decl?.kind === 'const' && this.isExpoConfig(scopeOf(decl.file), decl.init, depth + 1);
  }

  private withFallback(left: Alt[], right: Alt[]): Alt[] {
    const out: Alt[] = [];
    for (const l of left) {
      if (l.parts[0]?.t === 'env') {
        const value = right.find((r) => r.parts.length > 0 && r.parts[0].t === 'lit');
        out.push(!l.fallback && value ? { ...l, fallback: value.parts } : l);
      } else if (isUnknown(l) || l.parts.length === 0) {
        out.push(...right.map((r) => (isUnknown(l) ? { ...r, inferred: true, ...(r.parts.length ? {} : { maybe: true }) } : r)));
      } else out.push(l);
    }
    return dedupe(out);
  }

  /** `a + b + c`, term by term, so each term sees what follows it. */
  private sum(scope: Scope, expr: ts.BinaryExpression, depth: number): Alt[] {
    const { ts, sources } = this;
    const terms: ts.Expression[] = [];
    const collect = (x: ts.Expression): void => {
      const e = sources.unwrap(x);
      if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        collect(e.left);
        collect(e.right);
      } else terms.push(e);
    };
    collect(expr);
    let out = this.eval(scope, terms[0], depth + 1);
    for (let i = 1; i < terms.length; i++) {
      const after = terms[i + 1];
      const next = !after ? '' : ts.isStringLiteralLike(after) ? after.text : undefined;
      out = concat(out, inSegment(out, this.eval(scope, terms[i], depth + 1), next));
    }
    return out;
  }

  /** `x.endsWith(s) ? x : x + s` is always x + s. */
  private ensuredSuffix(condition: ts.Expression, yes: Alt[], no: Alt[]): Alt[] | undefined {
    const { ts } = this;
    const c = this.sources.unwrap(condition);
    if (!ts.isCallExpression(c) || !ts.isPropertyAccessExpression(c.expression) || c.expression.name.text !== 'endsWith') return undefined;
    const suffix = c.arguments[0];
    if (!suffix || !ts.isStringLiteralLike(suffix) || yes.length !== 1 || no.length !== 1) return undefined;
    return keyOf(no[0].parts) === keyOf(yes[0].parts) + suffix.text ? no : undefined;
  }

  private identifier(scope: Scope, id: ts.Identifier, depth: number): Alt[] {
    const decl = this.sources.resolve(scope.file, id);
    if (!decl) return unknown();
    if (decl.kind === 'const') return this.eval(decl.file.rel === scope.file.rel ? scope : scopeOf(decl.file), decl.init, depth + 1);
    if (decl.kind === 'prop') {
      const from = decl.file.rel === scope.file.rel ? scope : scopeOf(decl.file);
      return this.isExtra(from, decl.init) ? this.extraValue(from, decl.prop) : this.property(from, decl.init, decl.prop, depth);
    }
    if (decl.kind === 'param') {
      const bound = scope.args.get(decl.param);
      if (bound) return decl.prop === undefined ? this.eval(bound.scope, bound.expr, depth + 1) : this.property(bound.scope, bound.expr, decl.prop, depth);
      if (decl.prop === undefined && decl.param.initializer) return this.eval(scope, decl.param.initializer, depth + 1).map((a) => ({ ...a, inferred: true }));
      return parameter(decl.param);
    }
    return unknown();
  }

  /** The object literals an expression can stand for. */
  objects(scope: Scope, expr: ts.Expression, depth = 0): Array<{ node: ts.ObjectLiteralExpression; scope: Scope }> {
    const { ts, sources } = this;
    if (depth > MAX_DEPTH) return [];
    const e = sources.unwrap(expr);
    if (ts.isObjectLiteralExpression(e)) return [{ node: e, scope }];
    if (ts.isConditionalExpression(e)) return [...this.objects(scope, e.whenTrue, depth + 1), ...this.objects(scope, e.whenFalse, depth + 1)];
    if (ts.isIdentifier(e)) {
      const decl = sources.resolve(scope.file, e);
      if (decl?.kind === 'const') return this.objects(decl.file.rel === scope.file.rel ? scope : scopeOf(decl.file), decl.init, depth + 1);
      if (decl?.kind === 'param' && decl.prop === undefined) {
        const bound = scope.args.get(decl.param);
        if (bound) return this.objects(bound.scope, bound.expr, depth + 1);
      }
      return [];
    }
    if (ts.isCallExpression(e)) {
      return this.inline(scope, e, depth).flatMap((r) => this.objects(r.scope, r.expr, depth + 1));
    }
    return [];
  }

  /** `obj.name` where obj is a known object literal. */
  property(scope: Scope, object: ts.Expression, name: string, depth: number): Alt[] {
    const found = this.objects(scope, object, depth + 1).flatMap((o) => {
      const value = this.member(o.node, name);
      return value ? [this.eval(o.scope, value, depth + 1)] : [];
    });
    if (found.length) return union(found);
    const param = this.fromParameter(scope, object);
    return param ? parameter(param) : unknown();
  }

  /** `options.path` where `options` is a parameter no call has given a value. */
  private fromParameter(scope: Scope, expr: ts.Expression): ts.ParameterDeclaration | undefined {
    const { ts, sources } = this;
    let e = sources.unwrap(expr);
    while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = sources.unwrap(e.expression);
    if (!ts.isIdentifier(e)) return undefined;
    const decl = sources.resolve(scope.file, e);
    return decl?.kind === 'param' && !scope.args.has(decl.param) ? decl.param : undefined;
  }

  /** `this.x` of a followed instance: its initializer, parameter property or constructor assignment. */
  private thisMember(scope: Scope, self: Self, name: string, depth: number): Alt[] {
    const { ts } = this;
    const at: Scope = { file: scope.file, args: self.args, self };
    let found: Alt[] | undefined;
    for (const m of self.cls.members) {
      if (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === name && m.initializer) found = this.eval(at, m.initializer, depth + 1);
      if (!ts.isConstructorDeclaration(m)) continue;
      for (const p of m.parameters) {
        if (!p.modifiers || !ts.isIdentifier(p.name) || p.name.text !== name) continue;
        const bound = self.args.get(p);
        if (bound) return this.eval(bound.scope, bound.expr, depth + 1);
        return p.initializer ? this.eval(at, p.initializer, depth + 1) : unknown();
      }
      for (const st of m.body?.statements ?? []) {
        if (!ts.isExpressionStatement(st) || !ts.isBinaryExpression(st.expression) || st.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
        const { left, right } = st.expression;
        if (ts.isPropertyAccessExpression(left) && left.expression.kind === ts.SyntaxKind.ThisKeyword && left.name.text === name) found = this.eval(at, right, depth + 1);
      }
    }
    return found ?? unknown();
  }

  member(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
    const { ts } = this;
    let out: ts.Expression | undefined;
    for (const p of object.properties) {
      const key = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : undefined;
      if (key !== name) continue;
      if (ts.isPropertyAssignment(p)) out = p.initializer;
      else if (ts.isShorthandPropertyAssignment(p)) out = p.name;
    }
    return out;
  }

  private url(scope: Scope, args: readonly ts.Expression[], depth: number): Alt[] {
    if (!args.length) return unknown();
    const first = this.eval(scope, args[0], depth + 1);
    if (args.length === 1) return first;
    const base = this.eval(scope, args[1], depth + 1);
    const out: Alt[] = [];
    for (const a of first) {
      const head = a.parts[0];
      if (head?.t === 'env' || (head?.t === 'lit' && /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(head.v))) out.push(a);
      else if (head?.t === 'lit' && head.v.startsWith('/')) {
        for (const b of base) {
          const lead = b.parts[0];
          if (lead?.t === 'env') out.push(...concat([b], [a]));
          else if (lead?.t === 'lit') {
            const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/i.exec(lead.v)?.[0];
            if (origin) out.push(...concat(literal(origin), [a]));
          }
        }
      }
    }
    return out.length ? dedupe(out) : unknown();
  }

  /** The return expressions of a repo function called here, with its parameters bound. */
  inline(scope: Scope, call: ts.CallExpression, depth: number): Array<{ expr: ts.Expression; scope: Scope }> {
    const { ts, sources } = this;
    const callee = sources.unwrap(call.expression);
    if (depth > MAX_DEPTH || !ts.isIdentifier(callee)) return [];
    const decl: Decl | undefined = sources.resolve(scope.file, callee);
    if (decl?.kind !== 'function' || scope.within?.has(decl.fn)) return [];
    const inner = this.bind(scope, decl.fn, decl.file, call.arguments);
    return this.returns(decl.fn).map((expr) => ({ expr, scope: inner }));
  }

  /** The scope inside `fn` when `args` are what a caller in `scope` passes. */
  bind(scope: Scope, fn: ts.FunctionLikeDeclaration, file: FileScope, args: readonly ts.Expression[]): Scope {
    const bound = new Map(scope.args);
    const absent = new Set(scope.absent);
    fn.parameters.forEach((p, i) => {
      if (args[i]) {
        bound.set(p, { expr: args[i], scope });
        absent.delete(p);
      } else {
        bound.delete(p);
        absent.add(p);
      }
    });
    return { file, args: bound, within: new Set([...(scope.within ?? []), fn]), absent };
  }

  returns(fn: ts.FunctionLikeDeclaration): ts.Expression[] {
    const { ts } = this;
    if (!fn.body) return [];
    if (!ts.isBlock(fn.body)) return [fn.body];
    const out: ts.Expression[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isFunctionLike(n)) return;
      if (ts.isReturnStatement(n)) {
        if (n.expression && n.expression.kind !== ts.SyntaxKind.NullKeyword) out.push(n.expression);
        return;
      }
      ts.forEachChild(n, visit);
    };
    ts.forEachChild(fn.body, visit);
    return out;
  }

  private call(scope: Scope, call: ts.CallExpression, depth: number): Alt[] {
    const { ts, sources } = this;
    const callee = sources.unwrap(call.expression);
    if (ts.isIdentifier(callee) && callee.text === 'String' && call.arguments[0] && !sources.resolve(scope.file, callee)) {
      return this.eval(scope, call.arguments[0], depth + 1);
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.name.text;
      if (method === 'trim' || method === 'trimEnd' || method === 'trimStart' || method === 'toString') return this.eval(scope, callee.expression, depth + 1);
      if (method === 'concat') return call.arguments.reduce((acc, a) => concat(acc, this.eval(scope, a, depth + 1)), this.eval(scope, callee.expression, depth + 1));
      if (method === 'replace') return this.replace(scope, callee.expression, call.arguments, depth);
      return unknown();
    }
    const results = this.inline(scope, call, depth).map((r) => this.eval(r.scope, r.expr, depth + 1));
    return results.length ? union(results) : unknown();
  }

  /** Only replacements that trim the end of a value: `.replace(/\/+$/, '')`, `.replace(/\/api\/3$/, '')`. */
  private replace(scope: Scope, target: ts.Expression, args: readonly ts.Expression[], depth: number): Alt[] {
    const { ts } = this;
    const [pattern, replacement] = args;
    if (!pattern || !replacement || !ts.isRegularExpressionLiteral(pattern) || !ts.isStringLiteralLike(replacement) || replacement.text !== '') return unknown();
    const m = /^\/(.*)\$\/[a-z]*$/.exec(pattern.text);
    if (!m) return unknown();
    const trimsSlash = /^(\\\/)[+*?]?$/.test(m[1]);
    return this.eval(scope, target, depth + 1).map((a) => {
      const trim = (parts: Part[]): Part[] => {
        const last = parts[parts.length - 1];
        if (!trimsSlash || last?.t !== 'lit') return parts;
        return normalize([...parts.slice(0, -1), { t: 'lit', v: last.v.replace(/\/+$/, '') }]);
      };
      return { ...a, parts: trim(a.parts), ...(a.fallback ? { fallback: trim(a.fallback) } : {}) };
    });
  }
}
