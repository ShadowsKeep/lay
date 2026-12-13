/**
 * What URL does an expression produce? Follows consts, object literals, env reads, string methods
 * that keep the prefix, `new URL()` and small repo functions that return a URL. Anything else is
 * "any": it is never guessed.
 */
import type ts from 'typescript';
import type { Decl, FileScope, Sources } from './sources.js';

export type Part = { t: 'lit'; v: string } | { t: 'env'; name: string } | { t: 'any' };

export interface Alt {
  parts: Part[];
  /** The value rests on a heuristic (a default behind an unknown value, a branch that was not static). */
  inferred?: boolean;
  /** `process.env.X ?? 'http://...'`: the value used when the variable is unset. */
  fallback?: Part[];
}

export interface Scope {
  file: FileScope;
  /** Arguments of the calls followed so far. */
  args: Map<ts.ParameterDeclaration, { expr: ts.Expression; scope: Scope }>;
  /** Functions being inlined, so recursion is followed once. */
  within?: ReadonlySet<ts.Node>;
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

export function normalize(parts: readonly Part[]): Part[] {
  const out: Part[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (p.t === 'lit') {
      if (p.v === '') continue;
      if (last?.t === 'lit') out[out.length - 1] = { t: 'lit', v: last.v + p.v };
      else out.push(p);
    } else if (p.t === 'any' && last?.t === 'any') continue;
    else out.push(p);
  }
  return out;
}

export const keyOf = (parts: readonly Part[]): string => parts.map((p) => (p.t === 'lit' ? p.v : p.t === 'env' ? '${' + p.name + '}' : '*')).join('');

function dedupe(alts: Alt[]): Alt[] {
  const seen = new Map<string, Alt>();
  for (const a of alts) {
    const k = `${keyOf(a.parts)}\u0000${a.fallback ? keyOf(a.fallback) : ''}`;
    if (!seen.has(k)) seen.set(k, a);
  }
  return Array.from(seen.values()).slice(0, MAX_ALTS);
}

/** Alternatives of several possible values: unknown branches are dropped (and the rest marked inferred). */
function union(lists: Alt[][]): Alt[] {
  const all = lists.flat();
  const known = all.filter((a) => !isUnknown(a));
  if (!known.length) return unknown();
  return dedupe(known.length === all.length ? known : known.map((a) => ({ ...a, inferred: true })));
}

export function concat(a: Alt[], b: Alt[]): Alt[] {
  const out: Alt[] = [];
  for (const x of a) {
    for (const y of b) {
      const alt: Alt = { parts: normalize([...x.parts, ...y.parts]) };
      if (x.inferred || y.inferred) alt.inferred = true;
      if (x.fallback || y.fallback) alt.fallback = normalize([...(x.fallback ?? x.parts), ...(y.fallback ?? y.parts)]);
      out.push(alt);
    }
  }
  return dedupe(out);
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
    if (ts.isTemplateExpression(e)) {
      let out = literal(e.head.text);
      for (const span of e.templateSpans) out = concat(concat(out, this.eval(scope, span.expression, depth + 1)), literal(span.literal.text));
      return out;
    }
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken) return concat(this.eval(scope, e.left, depth + 1), this.eval(scope, e.right, depth + 1));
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

  private withFallback(left: Alt[], right: Alt[]): Alt[] {
    const out: Alt[] = [];
    for (const l of left) {
      if (l.parts[0]?.t === 'env') {
        const value = right.find((r) => r.parts.length > 0 && r.parts[0].t === 'lit');
        out.push(!l.fallback && value ? { ...l, fallback: value.parts } : l);
      } else if (isUnknown(l) || l.parts.length === 0) {
        out.push(...right.map((r) => (isUnknown(l) ? { ...r, inferred: true } : r)));
      } else out.push(l);
    }
    return dedupe(out);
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
    if (decl.kind === 'const') return this.eval(decl.file === scope.file ? scope : scopeOf(decl.file), decl.init, depth + 1);
    if (decl.kind === 'prop') return this.property(decl.file === scope.file ? scope : scopeOf(decl.file), decl.init, decl.prop, depth);
    if (decl.kind === 'param') {
      const bound = scope.args.get(decl.param);
      if (bound) return decl.prop === undefined ? this.eval(bound.scope, bound.expr, depth + 1) : this.property(bound.scope, bound.expr, decl.prop, depth);
      if (decl.prop === undefined && decl.param.initializer) return this.eval(scope, decl.param.initializer, depth + 1).map((a) => ({ ...a, inferred: true }));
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
      if (decl?.kind === 'const') return this.objects(decl.file === scope.file ? scope : scopeOf(decl.file), decl.init, depth + 1);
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
    return found.length ? union(found) : unknown();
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
    const args = new Map(scope.args);
    decl.fn.parameters.forEach((p, i) => {
      if (call.arguments[i]) args.set(p, { expr: call.arguments[i], scope });
    });
    const inner: Scope = { file: decl.file, args, within: new Set([...(scope.within ?? []), decl.fn]) };
    return this.returns(decl.fn).map((expr) => ({ expr, scope: inner }));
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
