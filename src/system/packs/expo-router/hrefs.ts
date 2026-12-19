/**
 * Static hrefs and navigation call sites in TS/JS, shared by the UI-routing packs. A call or tag only
 * counts when its binding is imported from the framework, so an Express "router" or a local "redirect"
 * is never mistaken for navigation.
 */
import ts from 'typescript';
import { constInitializerOf } from '../../runtime/context.js';
import { HOLE } from './routes.js';

export interface HrefValue {
  /** May contain HOLEs when `template`. */
  href: string;
  template: boolean;
  /** Only one of the things the expression can be; the others are run-time values. */
  partial?: boolean;
  /** As written, when `href` has been rewritten (a base path removed). */
  shown?: string;
}

export function unwrap(expr: ts.Expression): ts.Expression {
  let e = expr;
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e)) {
      e = e.expression;
      continue;
    }
    return e;
  }
}

const value = (href: string): HrefValue => ({ href, template: href.includes(HOLE) });

/** Both sides of a choice; when one side is a run-time value the other is only a possibility. */
function either(a: HrefValue[], b: HrefValue[]): HrefValue[] {
  const all = uniqueValues([...a, ...b]);
  return a.length && b.length ? all : all.map((v) => ({ ...v, partial: true }));
}

export function uniqueValues(values: HrefValue[]): HrefValue[] {
  return Array.from(new Map(values.map((v) => [v.href, v])).values());
}

function propertyOf(obj: ts.ObjectLiteralExpression, name: string): ts.Expression | ts.Identifier | undefined {
  for (const p of obj.properties) {
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) return p.initializer;
  }
  return undefined;
}

/**
 * The literal texts one substitution or concatenation operand can have, or a single HOLE. `heads` is
 * what stands before it and `next` what follows ('' at the end, undefined when unknown): an empty
 * value that would leave a whole path segment empty is not one of them.
 */
function pieces(sf: ts.SourceFile, expr: ts.Expression, depth: number, heads: readonly string[], next: string | undefined): string[] {
  const e = unwrap(expr);
  if (ts.isNumericLiteral(e)) return [e.text];
  const values = hrefValues(sf, e, depth + 1);
  if (!values.length) return [HOLE];
  if (next !== undefined && (next === '' || /^[/?#]/.test(next)) && heads.every((h) => h.endsWith('/'))) {
    const filled = values.filter((v) => v.href !== '');
    // the empty value was only one possibility: the value is otherwise a run-time one
    const runtime = values.some((v) => v.href === '' && v.partial);
    if (filled.length) return [...filled.map((v) => v.href), ...(runtime ? [HOLE] : [])];
    if (runtime) return [HOLE];
  }
  return values.map((v) => v.href);
}

/** Every combination of two parts; beyond a small number the second part counts as unknown. */
function combine(heads: readonly string[], tails: readonly string[]): string[] {
  const list = heads.length * tails.length > 8 ? [HOLE] : tails;
  return heads.flatMap((h) => list.map((t) => h + t));
}

/**
 * Every href an expression can statically evaluate to: literals, same-file consts, both arms of a
 * conditional, `??`/`||` fallbacks, `{ pathname }` objects and templates (substitutions become HOLEs).
 * Run-time values give nothing.
 */
export function hrefValues(sf: ts.SourceFile, expr: ts.Expression, depth = 0): HrefValue[] {
  if (depth > 6) return [];
  const e = unwrap(expr);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [value(e.text)];
  if (ts.isTemplateExpression(e)) {
    let out = [e.head.text];
    e.templateSpans.forEach((span, i) => {
      const text = span.literal.text;
      const next = text !== '' || i === e.templateSpans.length - 1 ? text : undefined;
      out = combine(out, pieces(sf, span.expression, depth, out, next)).map((o) => o + text);
    });
    return uniqueValues(out.map(value));
  }
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.PlusToken) {
      const terms: ts.Expression[] = [];
      const collect = (x: ts.Expression): void => {
        const t = unwrap(x);
        if (ts.isBinaryExpression(t) && t.operatorToken.kind === ts.SyntaxKind.PlusToken) {
          collect(t.left);
          collect(t.right);
        } else terms.push(t);
      };
      collect(e);
      let out = pieces(sf, terms[0], depth, [], undefined);
      for (let i = 1; i < terms.length; i++) {
        const after = terms[i + 1];
        const next = !after ? '' : ts.isStringLiteralLike(after) ? after.text : undefined;
        out = combine(out, pieces(sf, terms[i], depth, out, next));
      }
      return uniqueValues(out.filter((o) => o.split(HOLE).join('') !== '').map(value));
    }
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
      return either(hrefValues(sf, e.left, depth + 1), hrefValues(sf, e.right, depth + 1));
    }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return hrefValues(sf, e.right, depth + 1);
    return [];
  }
  if (ts.isConditionalExpression(e)) return either(hrefValues(sf, e.whenTrue, depth + 1), hrefValues(sf, e.whenFalse, depth + 1));
  if (ts.isObjectLiteralExpression(e)) {
    const pathname = propertyOf(e, 'pathname');
    return pathname ? hrefValues(sf, pathname, depth + 1) : [];
  }
  if (ts.isIdentifier(e)) {
    const init = constInitializerOf(sf, e);
    return init ? hrefValues(sf, init, depth + 1) : [];
  }
  // const ROUTES = { home: '/' } ... ROUTES.home
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
    const init = constInitializerOf(sf, e.expression);
    const obj = init && unwrap(init);
    if (!obj || !ts.isObjectLiteralExpression(obj)) return [];
    const prop = propertyOf(obj, e.name.text);
    return prop ? hrefValues(sf, prop, depth + 1) : [];
  }
  return [];
}

// ---------------------------------------------------------------------------------------------
// Bindings
// ---------------------------------------------------------------------------------------------

export interface ImportBinding {
  module: string;
  /** Exported name, "default", or "*" for a namespace. */
  name: string;
}

/** Local name -> what it is imported from (type-only imports skipped). */
export function importBindings(sf: ts.SourceFile): Map<string, ImportBinding> {
  const out = new Map<string, ImportBinding>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const clause = st.importClause;
    if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
    const module = st.moduleSpecifier.text;
    if (clause.name) out.set(clause.name.text, { module, name: 'default' });
    const named = clause.namedBindings;
    if (!named) continue;
    if (ts.isNamespaceImport(named)) out.set(named.name.text, { module, name: '*' });
    else for (const el of named.elements) if (!el.isTypeOnly) out.set(el.name.text, { module, name: (el.propertyName ?? el.name).text });
  }
  return out;
}

interface LocalBinding {
  /** Initializer of the declaring variable. */
  init?: ts.Expression;
  /** Property name when the variable comes from an object destructuring. */
  property?: string;
}

function fromPattern(name: ts.BindingName, id: string, init: ts.Expression | undefined): LocalBinding | undefined {
  if (ts.isIdentifier(name)) return name.text === id ? { init } : undefined;
  for (const el of name.elements) {
    if (ts.isOmittedExpression(el)) continue;
    if (ts.isIdentifier(el.name) && el.name.text === id) {
      if (!ts.isObjectBindingPattern(name)) return {};
      const key = el.propertyName ?? el.name;
      return { init, property: ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : undefined };
    }
    if (!ts.isIdentifier(el.name) && fromPattern(el.name, id, undefined)) return {};
  }
  return undefined;
}

/**
 * The nearest local declaration of an identifier. null: declared by something that is not a variable
 * (parameter, function, class). undefined: no local declaration (an import or a global).
 */
export function localBinding(id: ts.Identifier): LocalBinding | null | undefined {
  const name = id.text;
  for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n)) {
      for (const p of n.parameters) if (fromPattern(p.name, name, undefined)) return null;
    }
    if (ts.isCatchClause(n) && n.variableDeclaration && fromPattern(n.variableDeclaration.name, name, undefined)) return null;
    let statements: readonly ts.Statement[] | undefined;
    if (ts.isSourceFile(n) || ts.isBlock(n) || ts.isModuleBlock(n)) statements = n.statements;
    else if (ts.isCaseBlock(n)) statements = n.clauses.flatMap((c) => Array.from(c.statements));
    if (!statements) continue;
    for (const st of statements) {
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          const hit = fromPattern(d.name, name, d.initializer);
          if (hit) return hit;
        }
      } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === name) return null;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Navigation sites
// ---------------------------------------------------------------------------------------------

export interface ModuleExport {
  module: string;
  name: string;
}

export interface NavSpec {
  /** Hooks that return a router ("useRouter"). */
  routerHooks: ModuleExport[];
  /** Imported router singletons. */
  routerObjects: ModuleExport[];
  /** Router methods that navigate. */
  methods: string[];
  /** Link-like JSX elements and the attribute holding the href. */
  jsx: Array<ModuleExport & { attr: string }>;
  /** Plain functions that navigate (redirect). */
  calls: ModuleExport[];
}

export interface NavSite {
  values: HrefValue[];
  /** The evidence site: the call, or the href attribute. */
  node: ts.Node;
  /** "router.push", "<Link>", "redirect". */
  via: string;
}

export function navigationSites(sf: ts.SourceFile, spec: NavSpec): NavSite[] {
  const imports = importBindings(sf);
  if (!imports.size) return [];
  const matches = (list: ModuleExport[], b: ImportBinding | undefined): boolean => !!b && list.some((m) => m.module === b.module && m.name === b.name);
  /** The import an expression refers to: a name, or namespace.name; undefined when shadowed. */
  const imported = (e: ts.Expression): ImportBinding | undefined => {
    if (ts.isIdentifier(e)) return localBinding(e) === undefined ? imports.get(e.text) : undefined;
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
      const ns = imports.get(e.expression.text);
      if (ns?.name === '*' && localBinding(e.expression) === undefined) return { module: ns.module, name: e.name.text };
    }
    return undefined;
  };
  const isHookCall = (e: ts.Expression): boolean => {
    const u = unwrap(e);
    return ts.isCallExpression(u) && matches(spec.routerHooks, imported(u.expression));
  };
  const isRouter = (e: ts.Expression): boolean => {
    const u = unwrap(e);
    if (ts.isCallExpression(u)) return isHookCall(u);
    if (ts.isIdentifier(u)) {
      const local = localBinding(u);
      if (local === undefined) return matches(spec.routerObjects, imports.get(u.text));
      return !!local && local.property === undefined && !!local.init && isHookCall(local.init);
    }
    return matches(spec.routerObjects, imported(u));
  };

  const out: NavSite[] = [];
  const add = (node: ts.Node, via: string, arg: ts.Expression | undefined) => {
    const values = arg ? hrefValues(sf, arg) : [];
    if (values.length) out.push({ values, node, via });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (ts.isPropertyAccessExpression(callee) && spec.methods.includes(callee.name.text) && isRouter(callee.expression)) {
        add(node, `router.${callee.name.text}`, node.arguments[0]);
      } else if (ts.isIdentifier(callee)) {
        const local = localBinding(callee);
        if (local?.property && spec.methods.includes(local.property) && local.init && isHookCall(local.init)) add(node, `router.${local.property}`, node.arguments[0]);
        else if (local === undefined && matches(spec.calls, imports.get(callee.text))) add(node, imports.get(callee.text)!.name, node.arguments[0]);
      } else if (matches(spec.calls, imported(callee))) add(node, imported(callee)!.name, node.arguments[0]);
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      const binding = ts.isIdentifier(tag) || ts.isPropertyAccessExpression(tag) ? imported(tag) : undefined;
      const rule = binding && spec.jsx.find((r) => r.module === binding.module && r.name === binding.name);
      if (rule) {
        for (const a of node.attributes.properties) {
          if (!ts.isJsxAttribute(a) || !ts.isIdentifier(a.name) || a.name.text !== rule.attr || !a.initializer) continue;
          const init = a.initializer;
          const expr = ts.isStringLiteral(init) ? init : ts.isJsxExpression(init) ? init.expression : undefined;
          add(a, `<${rule.name === 'default' ? 'Link' : rule.name}>`, expr);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}
