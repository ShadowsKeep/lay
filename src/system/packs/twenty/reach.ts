/**
 * Which code a function reaches. Starting from the files of a function, follow calls to helpers in the
 * repository, one declaration at a time, so that a read, a write or an outbound call inside a helper
 * can be credited to the function that causes it.
 *
 * Parser only (no type checker). What it follows: a call to a named function declared in the same
 * module or imported from a repository module (`fn()`, or `ns.fn()` for a namespace import), and a named
 * function handed to such a helper that the helper calls (`wrap(name, doWork)`). An inline function
 * handed to a helper is part of the caller and is walked with it. What it does not follow, and says so: a
 * call to a parameter of the code being read (a callback), a function handed to a helper that cannot be
 * found (`wrap(pick())`), an import whose declaration cannot be found, and anything beyond the depth cap.
 * The two callbacks of `new Promise((resolve, reject) => ...)` are plumbing, not code to follow, and are
 * not reported. Calls through objects, packages and globals are not followed and not reported: they are
 * not repository code a person would open.
 */
import type ts from 'typescript';
import type { Evidence, PackContext } from '../../types.js';
import type { Resolver } from './resolve.js';

/** Most helpers one chain may go through, counting from the function's own files. */
export const MAX_DEPTH = 8;
/** Most declarations followed for one function: a guard against a function that reaches the whole repository. */
const MAX_FOLLOWED = 250;

export interface Reached {
  rel: string;
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
  /** Declaration names from the function's file to this region. Empty for the function's own files. */
  via: string[];
}

export interface NotFollowed {
  name: string;
  site: Evidence;
  reason: 'callback' | 'missing' | 'depth';
}

interface Located {
  rel: string;
  sf: ts.SourceFile;
  /** What to walk: a function declaration, or the initializer of a variable. */
  scope: ts.Node;
}

/** A name as written at a call site, and the declaration it stands for. */
interface Hit {
  /** The declaration's own name (the exported name for an import); labels the chain. */
  name: string;
  /** The name as written at the call site; labels a marker. */
  written: string;
  /** Absent for a repository import whose declaration cannot be found. */
  target?: Located;
}

export function reach(ctx: PackContext, resolver: Resolver, roots: readonly string[]): { reached: Reached[]; notFollowed: NotFollowed[] } {
  const t = ctx.ts;
  const reached: Reached[] = [];
  const notFollowed: NotFollowed[] = [];
  const seen = new Set<string>();
  const rootSet = new Set(roots);
  /** Per followed declaration: its parameters that its body calls, where it hands control back to the caller. */
  const calledParams = new Map<string, Array<{ name: string; index: number }>>();
  let followed = 0;

  const region = (rel: string, sf: ts.SourceFile, node: ts.Node, via: string[]): Reached => ({
    rel,
    startLine: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
    endLine: sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1,
    via,
  });

  /** A top-level declaration `name` of a module; follows `export { x } from` and `export *` a few hops. */
  const locate = (rel: string, name: string, hops = 0): Located | undefined => {
    const sf = ctx.ast(rel);
    if (!sf || hops > 4) return undefined;
    for (const st of sf.statements) {
      if (t.isFunctionDeclaration(st)) {
        const isDefault = !!st.modifiers?.some((m) => m.kind === t.SyntaxKind.DefaultKeyword);
        if ((st.name && st.name.text === name) || (name === 'default' && isDefault)) return { rel, sf, scope: st };
      } else if (t.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (t.isIdentifier(d.name) && d.name.text === name && d.initializer) return { rel, sf, scope: d.initializer };
        }
      } else if (t.isExportAssignment(st) && name === 'default') return { rel, sf, scope: st.expression };
    }
    for (const st of sf.statements) {
      if (!t.isExportDeclaration(st) || !st.moduleSpecifier || !t.isStringLiteral(st.moduleSpecifier)) continue;
      const from = resolver.module(rel, st.moduleSpecifier.text);
      if (!from) continue;
      if (st.exportClause && t.isNamedExports(st.exportClause)) {
        const el = st.exportClause.elements.find((e) => e.name.text === name);
        const hit = el && locate(from, (el.propertyName ?? el.name).text, hops + 1);
        if (hit) return hit;
      } else if (!st.exportClause) {
        const hit = locate(from, name, hops + 1);
        if (hit) return hit;
      }
    }
    return undefined;
  };

  /** The nearest enclosing function that declares parameter `name`, and the parameter's position. */
  const declaring = (from: ts.Node, name: string): { fn: ts.Node; index: number } | undefined => {
    for (let n: ts.Node | undefined = from.parent; n; n = n.parent) {
      if (!t.isFunctionLike(n)) continue;
      const index = n.parameters.findIndex((p) => t.isIdentifier(p.name) && p.name.text === name);
      if (index >= 0) return { fn: n, index };
    }
    return undefined;
  };

  /** `new Promise((resolve, reject) => ...)`: the callbacks it hands out are plumbing. */
  const isPromiseExecutor = (fn: ts.Node): boolean => {
    const p = fn.parent;
    return !!p && t.isNewExpression(p) && p.arguments?.[0] === fn && t.isIdentifier(p.expression) && p.expression.text === 'Promise';
  };

  /** A name in a module: declared there, or imported from another repository module. */
  const find = (rel: string, sf: ts.SourceFile, name: string): Hit | undefined => {
    const local = locate(rel, name);
    if (local) return { name, written: name, target: local };
    const imp = resolver.imports(sf).get(name);
    const file = imp && imp.name !== '*' ? resolver.module(rel, imp.spec) : undefined;
    if (!imp || !file) return undefined;
    return { name: imp.name, written: name, target: locate(file, imp.name) };
  };

  /** `ns.member` where `ns` is a namespace import of a repository module. */
  const findMember = (rel: string, sf: ts.SourceFile, ns: string, member: string): Hit | undefined => {
    const imp = resolver.imports(sf).get(ns);
    const file = imp?.name === '*' ? resolver.module(rel, imp.spec) : undefined;
    return file ? { name: member, written: member, target: locate(file, member) } : undefined;
  };

  const record = (key: string, name: string, index: number): void => {
    const list = calledParams.get(key) ?? [];
    if (!list.some((p) => p.name === name)) list.push({ name, index });
    calledParams.set(key, list);
  };

  /** Walk a declaration once. False when the depth cap or the size guard refused it. */
  const follow = (hit: Hit, via: string[], site: Evidence): boolean => {
    const target = hit.target!;
    const key = `${target.rel}#${hit.name}`;
    if (seen.has(key)) return true;
    const chain = [...via, hit.name];
    if (chain.length > MAX_DEPTH || followed >= MAX_FOLLOWED) {
      notFollowed.push({ name: hit.name, site, reason: 'depth' });
      return false;
    }
    seen.add(key);
    followed++;
    reached.push(region(target.rel, target.sf, target.scope, chain));
    walk(target.rel, target.sf, target.scope, chain, key);
    return true;
  };

  /**
   * After a helper is followed, look at what this call handed to the parameters it calls. An inline
   * function is part of the caller and is walked with it; a name that can be found is followed; a
   * parameter of the code being read is passed on to its own callers; anything else is not followed.
   */
  const bind = (rel: string, sf: ts.SourceFile, node: ts.CallExpression, hit: Hit, chain: string[], scope: ts.Node, key: string | undefined): void => {
    const site = (): Evidence => ctx.evidenceAt(sf, node);
    for (const p of calledParams.get(`${hit.target!.rel}#${hit.name}`) ?? []) {
      const arg = node.arguments[p.index];
      if (!arg) continue; // not given: the helper has nothing to call
      const a = resolver.unwrap(arg);
      if (t.isArrowFunction(a) || t.isFunctionExpression(a)) continue;
      if (t.isIdentifier(a)) {
        const own = declaring(node, a.text);
        if (own) {
          if (key && own.fn === scope) record(key, a.text, own.index);
          else notFollowed.push({ name: a.text, site: site(), reason: 'callback' });
          continue;
        }
        const passed = find(rel, sf, a.text);
        if (passed?.target) {
          if (!rootSet.has(passed.target.rel)) follow(passed, chain, site());
          continue;
        }
      }
      notFollowed.push({ name: p.name, site: site(), reason: 'callback' });
    }
  };

  const call = (rel: string, sf: ts.SourceFile, node: ts.CallExpression, via: string[], scope: ts.Node, key: string | undefined): void => {
    const callee = resolver.unwrap(node.expression);
    const site = (): Evidence => ctx.evidenceAt(sf, node);
    let hit: Hit | undefined;
    if (t.isIdentifier(callee)) {
      const own = declaring(node, callee.text);
      if (own) {
        if (isPromiseExecutor(own.fn)) return;
        // a helper calls a parameter: what that is depends on each caller, so it is judged at the call site
        if (key && own.fn === scope) record(key, callee.text, own.index);
        else notFollowed.push({ name: callee.text, site: site(), reason: 'callback' });
        return;
      }
      hit = find(rel, sf, callee.text);
    } else if (t.isPropertyAccessExpression(callee) && t.isIdentifier(callee.expression)) {
      hit = findMember(rel, sf, callee.expression.text, callee.name.text);
    }
    if (!hit) return;
    if (!hit.target) {
      notFollowed.push({ name: hit.written, site: site(), reason: 'missing' });
      return;
    }
    // a declaration of a file already walked as a whole is covered by that walk
    if (rootSet.has(hit.target.rel)) return;
    if (follow(hit, via, site())) bind(rel, sf, node, hit, [...via, hit.name], scope, key);
  };

  const walk = (rel: string, sf: ts.SourceFile, scope: ts.Node, via: string[], key?: string): void => {
    const visit = (node: ts.Node): void => {
      if (t.isCallExpression(node)) call(rel, sf, node, via, scope, key);
      t.forEachChild(node, visit);
    };
    visit(scope);
  };

  for (const rel of roots) {
    const sf = ctx.ast(rel);
    if (!sf) continue;
    reached.push(region(rel, sf, sf, []));
    walk(rel, sf, sf, []);
  }
  return { reached, notFollowed };
}
