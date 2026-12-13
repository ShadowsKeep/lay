/**
 * Follow constants across files without a checker: imports (relative, "src/..." and "@/..."),
 * exported consts and object properties. Parser only; anything not statically known is undefined.
 */
import type ts from 'typescript';
import type { PackContext } from '../../types.js';

export interface Ref {
  rel: string;
  sf: ts.SourceFile;
  node: ts.Expression;
}

export interface ObjectRef extends Ref {
  node: ts.ObjectLiteralExpression;
}

export interface Import {
  spec: string;
  /** Exported name; "default" or "*". */
  name: string;
}

const MAX_DEPTH = 12;
const EXTENSIONS = ['', '.ts', '.tsx', '/index.ts', '/index.tsx', '.js', '.mjs'];

export class Resolver {
  private readonly importMaps = new WeakMap<ts.SourceFile, Map<string, Import>>();

  constructor(readonly ctx: PackContext) {}

  unwrap(expr: ts.Expression): ts.Expression {
    const t = this.ctx.ts;
    let e = expr;
    while (t.isParenthesizedExpression(e) || t.isNonNullExpression(e) || t.isAsExpression(e) || t.isSatisfiesExpression(e) || t.isTypeAssertionExpression(e)) e = e.expression;
    return e;
  }

  imports(sf: ts.SourceFile): Map<string, Import> {
    let map = this.importMaps.get(sf);
    if (map) return map;
    const t = this.ctx.ts;
    map = new Map();
    for (const st of sf.statements) {
      if (!t.isImportDeclaration(st) || !t.isStringLiteral(st.moduleSpecifier) || !st.importClause) continue;
      const spec = st.moduleSpecifier.text;
      const clause = st.importClause;
      if (clause.name) map.set(clause.name.text, { spec, name: 'default' });
      const bindings = clause.namedBindings;
      if (bindings && t.isNamespaceImport(bindings)) map.set(bindings.name.text, { spec, name: '*' });
      else if (bindings) for (const el of bindings.elements) map.set(el.name.text, { spec, name: (el.propertyName ?? el.name).text });
    }
    this.importMaps.set(sf, map);
    return map;
  }

  /** Repo file a specifier points at; bare package specifiers are not followed. */
  module(fromRel: string, spec: string): string | undefined {
    const appDir = this.ctx.packageFor(fromRel)?.dir ?? '';
    const join = (dir: string, rest: string): string | undefined => {
      const out: string[] = [];
      for (const part of `${dir}/${rest}`.split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..') {
          if (!out.length) return undefined;
          out.pop();
        } else out.push(part);
      }
      return out.join('/');
    };
    const slash = fromRel.lastIndexOf('/');
    const here = slash < 0 ? '' : fromRel.slice(0, slash);
    let bases: Array<string | undefined>;
    if (spec.startsWith('.')) bases = [join(here, spec)];
    else if (spec.startsWith('src/')) bases = [join(appDir, spec)];
    else if (spec.startsWith('@/') || spec.startsWith('~/')) bases = [join(appDir, `src/${spec.slice(2)}`), join(appDir, spec.slice(2))];
    else return undefined;
    for (const base of bases) {
      if (base === undefined) continue;
      const stems = /\.(m?js)$/.test(base) ? [base.replace(/\.m?js$/, ''), base] : [base];
      for (const stem of stems) {
        for (const ext of EXTENSIONS) {
          const rel = stem + ext;
          if (/\.[cm]?[jt]sx?$/.test(rel) && this.ctx.readText(rel) !== undefined) return rel;
        }
      }
    }
    return undefined;
  }

  /** The expression exported as `name` by a module. */
  exported(rel: string, name: string, depth = 0): Ref | undefined {
    const t = this.ctx.ts;
    const sf = depth > MAX_DEPTH ? undefined : this.ctx.ast(rel);
    if (!sf) return undefined;
    for (const st of sf.statements) {
      if (t.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (t.isIdentifier(d.name) && d.name.text === name && d.initializer) return { rel, sf, node: d.initializer };
        }
      } else if (t.isExportAssignment(st) && name === 'default') return { rel, sf, node: st.expression };
      else if (t.isExportDeclaration(st)) {
        const from = st.moduleSpecifier && t.isStringLiteral(st.moduleSpecifier) ? this.module(rel, st.moduleSpecifier.text) : undefined;
        if (st.exportClause && t.isNamedExports(st.exportClause)) {
          for (const el of st.exportClause.elements) {
            if (el.name.text !== name) continue;
            const local = (el.propertyName ?? el.name).text;
            return this.exported(from ?? rel, local, depth + 1);
          }
        } else if (!st.exportClause && from) {
          const hit = this.exported(from, name, depth + 1);
          if (hit) return hit;
        }
      }
    }
    return undefined;
  }

  /** Initializer of the variable `name` visible from `at` (parameters shadow it). */
  local(at: ts.Node, name: string): ts.Expression | undefined {
    const t = this.ctx.ts;
    for (let n: ts.Node | undefined = at; n; n = n.parent) {
      if (t.isFunctionLike(n) && n.parameters.some((p) => t.isIdentifier(p.name) && p.name.text === name)) return undefined;
      if (!t.isSourceFile(n) && !t.isBlock(n) && !t.isModuleBlock(n)) continue;
      for (const st of n.statements) {
        if (!t.isVariableStatement(st)) continue;
        for (const d of st.declarationList.declarations) {
          if (t.isIdentifier(d.name) && d.name.text === name) return d.initializer;
        }
      }
    }
    return undefined;
  }

  /** Follow identifiers and property accesses to the expression they stand for. */
  deref(ref: Ref, depth = 0): Ref {
    const t = this.ctx.ts;
    const node = this.unwrap(ref.node);
    const here = { ...ref, node };
    if (depth > MAX_DEPTH) return here;
    if (t.isIdentifier(node)) {
      const init = this.local(node, node.text);
      if (init && init !== node) return this.deref({ ...ref, node: init }, depth + 1);
      const imp = this.imports(ref.sf).get(node.text);
      const file = imp && imp.name !== '*' ? this.module(ref.rel, imp.spec) : undefined;
      const hit = file ? this.exported(file, imp!.name) : undefined;
      return hit ? this.deref(hit, depth + 1) : here;
    }
    if (t.isPropertyAccessExpression(node) || (t.isElementAccessExpression(node) && t.isStringLiteral(node.argumentExpression))) {
      const key = t.isPropertyAccessExpression(node) ? node.name.text : (node.argumentExpression as ts.StringLiteral).text;
      const base = node.expression;
      if (t.isIdentifier(base)) {
        const imp = this.imports(ref.sf).get(base.text);
        if (imp?.name === '*') {
          const file = this.module(ref.rel, imp.spec);
          const hit = file ? this.exported(file, key) : undefined;
          return hit ? this.deref(hit, depth + 1) : here;
        }
      }
      const obj = this.object({ ...ref, node: base }, depth + 1);
      const value = obj && this.prop(obj, key);
      return value ? this.deref(value, depth + 1) : here;
    }
    return here;
  }

  object(ref: Ref, depth = 0): ObjectRef | undefined {
    const d = this.deref(ref, depth);
    return this.ctx.ts.isObjectLiteralExpression(d.node) ? (d as ObjectRef) : undefined;
  }

  /** Value of a property (shorthand and spreads included); not dereferenced. */
  prop(obj: ObjectRef, name: string, depth = 0): Ref | undefined {
    const t = this.ctx.ts;
    for (let i = obj.node.properties.length - 1; i >= 0; i--) {
      const p = obj.node.properties[i];
      if (t.isSpreadAssignment(p)) {
        const inner = depth < MAX_DEPTH ? this.object({ ...obj, node: p.expression }) : undefined;
        const hit = inner && this.prop(inner, name, depth + 1);
        if (hit) return hit;
        continue;
      }
      if (!p.name || this.propName(p.name) !== name) continue;
      if (t.isPropertyAssignment(p)) return { ...obj, node: p.initializer };
      if (t.isShorthandPropertyAssignment(p)) return { ...obj, node: p.name };
      return undefined;
    }
    return undefined;
  }

  propName(name: ts.PropertyName): string | undefined {
    const t = this.ctx.ts;
    if (t.isIdentifier(name) || t.isStringLiteral(name) || t.isNumericLiteral(name)) return name.text;
    return undefined;
  }

  /** A fully static string, following constants across files. */
  string(ref: Ref | undefined, depth = 0): string | undefined {
    if (!ref || depth > MAX_DEPTH) return undefined;
    const t = this.ctx.ts;
    const d = this.deref(ref);
    const e = d.node;
    if (t.isStringLiteral(e) || t.isNoSubstitutionTemplateLiteral(e)) return e.text;
    if (t.isTemplateExpression(e)) {
      let out = e.head.text;
      for (const span of e.templateSpans) {
        const part = this.string({ ...d, node: span.expression }, depth + 1);
        if (part === undefined) return undefined;
        out += part + span.literal.text;
      }
      return out;
    }
    if (t.isBinaryExpression(e) && e.operatorToken.kind === t.SyntaxKind.PlusToken) {
      const left = this.string({ ...d, node: e.left }, depth + 1);
      const right = this.string({ ...d, node: e.right }, depth + 1);
      return left === undefined || right === undefined ? undefined : left + right;
    }
    return undefined;
  }

  number(ref: Ref | undefined): number | undefined {
    if (!ref) return undefined;
    const e = this.deref(ref).node;
    return this.ctx.ts.isNumericLiteral(e) ? Number(e.text) : undefined;
  }

  boolean(ref: Ref | undefined): boolean | undefined {
    if (!ref) return undefined;
    const kind = this.deref(ref).node.kind;
    if (kind === this.ctx.ts.SyntaxKind.TrueKeyword) return true;
    if (kind === this.ctx.ts.SyntaxKind.FalseKeyword) return false;
    return undefined;
  }

  /** Elements of an array literal, with spreads of other literal arrays flattened. */
  array(ref: Ref | undefined, depth = 0): Ref[] {
    if (!ref || depth > MAX_DEPTH) return [];
    const t = this.ctx.ts;
    const d = this.deref(ref);
    if (!t.isArrayLiteralExpression(d.node)) return [];
    return d.node.elements.flatMap((el) => (t.isSpreadElement(el) ? this.array({ ...d, node: el.expression }, depth + 1) : [{ ...d, node: el }]));
  }

  strings(ref: Ref | undefined): string[] {
    return this.array(ref)
      .map((r) => this.string(r))
      .filter((s): s is string => s !== undefined);
  }
}
