/**
 * Parser-only name resolution shared by the http and env packs: what an identifier refers to
 * (lexically in its file, then through relative imports). No type checker, no Program.
 */
import type ts from 'typescript';
import type { PackContext } from '../../types.js';
import { joinRel, tsconfigCandidates, workspaceCandidates } from './aliases.js';

export interface FileScope {
  rel: string;
  sf: ts.SourceFile;
}

export type Decl =
  /** const x = init */
  | { kind: 'const'; init: ts.Expression; file: FileScope }
  /** const { prop: x } = init */
  | { kind: 'prop'; init: ts.Expression; prop: string; file: FileScope }
  /** import from a module that is not a file of this repo (or require / import()). imported: 'default', '*' or a name. */
  | { kind: 'import'; spec: string; imported: string; file: FileScope }
  | { kind: 'function'; fn: ts.FunctionLikeDeclaration; file: FileScope }
  | { kind: 'param'; param: ts.ParameterDeclaration; prop?: string; file: FileScope }
  | { kind: 'class'; node: ts.ClassLikeDeclaration; file: FileScope }
  /** Declared, but its value cannot be known (let, loop variable, catch clause). */
  | { kind: 'opaque' };

const GENERATED = /(^|\/)(\.twenty|\.next|\.nuxt|\.output|\.svelte-kit|\.astro|\.expo|\.turbo|\.vercel|\.wrangler|\.yarn|\.lay|\.cache|\.angular|\.medusa|dist|coverage)\/|\.(min|bundle)\.[cm]?js$/i;

/** Build output and bundles: code nobody wrote, which would double every finding (and is slow to follow). */
export function isGenerated(ctx: PackContext, rel: string): boolean {
  if (GENERATED.test(rel)) return true;
  return /\.[cm]?js$/i.test(rel) && (ctx.readText(rel)?.length ?? 0) > 300_000;
}

export function isTestFile(rel: string): boolean {
  const base = rel.slice(rel.lastIndexOf('/') + 1);
  return /\.(test|spec|e2e|stories)\.[cm]?[jt]sx?$/i.test(base) || /(^|\/)(__tests__|__mocks__|test|tests|e2e)\//.test(rel);
}

const dirOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

export class Sources {
  readonly ts: typeof import('typescript');
  private readonly known: Set<string>;
  private readonly kept: Map<string, FileScope> | undefined;

  /** `keep`: for a pack that compares nodes. A file asked for twice has other nodes when the context let go of its tree. */
  constructor(
    readonly ctx: PackContext,
    keep = false,
  ) {
    this.kept = keep ? new Map() : undefined;
    this.ts = ctx.ts;
    this.known = new Set(ctx.sourceFiles);
  }

  file(rel: string): FileScope | undefined {
    const before = this.kept?.get(rel);
    if (before) return before;
    const sf = this.ctx.ast(rel);
    const file = sf && { rel, sf };
    if (file) this.kept?.set(rel, file);
    return file;
  }

  /** Strip parentheses, casts, "!", "satisfies" and "await". */
  unwrap(expr: ts.Expression): ts.Expression {
    const { ts } = this;
    let e = expr;
    for (;;) {
      if (
        ts.isParenthesizedExpression(e) ||
        ts.isNonNullExpression(e) ||
        ts.isAsExpression(e) ||
        ts.isSatisfiesExpression(e) ||
        ts.isTypeAssertionExpression(e) ||
        ts.isAwaitExpression(e)
      )
        e = e.expression;
      else return e;
    }
  }

  /** `require('x')` or `import('x')` -> "x". */
  requiredSpec(expr: ts.Expression): string | undefined {
    const { ts } = this;
    const e = this.unwrap(expr);
    if (!ts.isCallExpression(e) || e.arguments.length !== 1) return undefined;
    const isImport = e.expression.kind === ts.SyntaxKind.ImportKeyword;
    if (!isImport && !(ts.isIdentifier(e.expression) && e.expression.text === 'require')) return undefined;
    const a = e.arguments[0];
    return ts.isStringLiteralLike(a) ? a.text : undefined;
  }

  /** By folder and specifier: the same few imports are asked for again and again. */
  private readonly modules = new Map<string, string | null>();

  resolveModule(fromRel: string, spec: string): string | undefined {
    const key = `${dirOf(fromRel)}\0${spec}`;
    let found = this.modules.get(key);
    if (found === undefined) this.modules.set(key, (found = this.lookUp(fromRel, spec) ?? null));
    return found ?? undefined;
  }

  private lookUp(fromRel: string, spec: string): string | undefined {
    const candidates: string[] = [];
    if (spec.startsWith('.')) {
      const joined = joinRel(dirOf(fromRel), spec);
      if (joined !== undefined) candidates.push(joined);
    } else {
      candidates.push(...tsconfigCandidates(this.ctx, fromRel, spec));
      const alias = /^(?:@\/|~\/|src\/)(.*)$/.exec(spec);
      if (alias) {
        const dir = this.ctx.packageFor(fromRel)?.dir ?? '';
        const prefix = dir ? `${dir}/` : '';
        candidates.push(`${prefix}src/${alias[1]}`, `${prefix}${alias[1]}`);
      }
      candidates.push(...workspaceCandidates(this.ctx, fromRel, spec));
    }
    for (const c of candidates) {
      if (this.known.has(c)) return c;
      const stem = c.replace(/\.(js|jsx|mjs|cjs)$/, '');
      for (const ext of EXTENSIONS) if (this.known.has(stem + ext)) return stem + ext;
      for (const ext of EXTENSIONS) if (this.known.has(`${c}/index${ext}`)) return `${c}/index${ext}`;
    }
    return undefined;
  }

  /** Declaration visible at `id`, following relative imports. undefined = a global. */
  resolve(file: FileScope, id: ts.Identifier): Decl | undefined {
    const decl = this.lexical(file, id);
    return decl && this.follow(decl, 0);
  }

  private follow(decl: Decl, depth: number): Decl {
    if (decl.kind !== 'import' || depth > 6) return decl;
    const target = this.resolveModule(decl.file.rel, decl.spec);
    if (!target) return decl;
    if (decl.imported === '*') return decl;
    return this.exported(target, decl.imported, depth + 1) ?? { kind: 'opaque' };
  }

  private readonly blocks = new WeakMap<ts.Node, Map<string, Decl | null>>();

  private lexical(file: FileScope, id: ts.Identifier): Decl | undefined {
    const { ts } = this;
    const name = id.text;
    for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
      if (ts.isFunctionLike(n)) {
        for (const p of n.parameters) {
          const hit = this.bindingIn(p.name, name);
          if (hit) return { kind: 'param', param: p, prop: hit.prop, file };
        }
        if (ts.isFunctionExpression(n) && n.name?.text === name) return { kind: 'function', fn: n, file };
      }
      if (ts.isCatchClause(n) && n.variableDeclaration && this.bindingIn(n.variableDeclaration.name, name)) return { kind: 'opaque' };
      if ((ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n)) && n.initializer && ts.isVariableDeclarationList(n.initializer)) {
        for (const d of n.initializer.declarations) if (this.bindingIn(d.name, name)) return { kind: 'opaque' };
      }
      let statements: readonly ts.Statement[] | undefined;
      if (ts.isSourceFile(n) || ts.isBlock(n) || ts.isModuleBlock(n)) statements = n.statements;
      else if (ts.isCaseBlock(n)) statements = n.clauses.flatMap((c) => Array.from(c.statements));
      if (!statements) continue;
      // remembered per block: long files look the same names up thousands of times
      let cache = this.blocks.get(n);
      if (!cache) this.blocks.set(n, (cache = new Map()));
      let hit = cache.get(name);
      if (hit === undefined) cache.set(name, (hit = this.inStatements(file, statements, name) ?? null));
      if (hit) return hit;
    }
    return undefined;
  }

  private bindingIn(binding: ts.BindingName, name: string): { prop?: string } | undefined {
    const { ts } = this;
    if (ts.isIdentifier(binding)) return binding.text === name ? {} : undefined;
    for (const el of binding.elements) {
      if (ts.isOmittedExpression(el)) continue;
      if (ts.isIdentifier(el.name)) {
        if (el.name.text !== name) continue;
        const prop = el.propertyName && (ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)) ? el.propertyName.text : name;
        return { prop: ts.isObjectBindingPattern(binding) ? prop : undefined };
      }
      if (this.bindingIn(el.name, name)) return {};
    }
    return undefined;
  }

  private fromVariable(file: FileScope, list: ts.VariableDeclarationList, name: string): Decl | undefined {
    const { ts } = this;
    for (const d of list.declarations) {
      const hit = this.bindingIn(d.name, name);
      if (!hit) continue;
      if (!(list.flags & ts.NodeFlags.Const) || !d.initializer) return { kind: 'opaque' };
      const spec = this.requiredSpec(d.initializer);
      if (spec !== undefined) return { kind: 'import', spec, imported: hit.prop ?? '*', file };
      const init = this.unwrap(d.initializer);
      // const Stripe = (await import('stripe')).default
      if (ts.isPropertyAccessExpression(init)) {
        const from = this.requiredSpec(init.expression);
        if (from !== undefined) return { kind: 'import', spec: from, imported: init.name.text, file };
      }
      if (ts.isIdentifier(d.name)) {
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return { kind: 'function', fn: init, file };
        return { kind: 'const', init: d.initializer, file };
      }
      return hit.prop !== undefined ? { kind: 'prop', init: d.initializer, prop: hit.prop, file } : { kind: 'opaque' };
    }
    return undefined;
  }

  private inStatements(file: FileScope, statements: readonly ts.Statement[], name: string): Decl | undefined {
    const { ts } = this;
    for (const st of statements) {
      if (ts.isVariableStatement(st)) {
        const hit = this.fromVariable(file, st.declarationList, name);
        if (hit) return hit;
      } else if (ts.isFunctionDeclaration(st)) {
        if (st.name?.text === name && st.body) return { kind: 'function', fn: st, file };
      } else if (ts.isClassDeclaration(st)) {
        if (st.name?.text === name) return { kind: 'class', node: st, file };
      } else if (ts.isImportDeclaration(st) && st.importClause && ts.isStringLiteralLike(st.moduleSpecifier)) {
        const spec = st.moduleSpecifier.text;
        const clause = st.importClause;
        if (clause.name?.text === name) return { kind: 'import', spec, imported: 'default', file };
        const named = clause.namedBindings;
        if (named && ts.isNamespaceImport(named) && named.name.text === name) return { kind: 'import', spec, imported: '*', file };
        if (named && ts.isNamedImports(named)) {
          for (const el of named.elements) if (el.name.text === name) return { kind: 'import', spec, imported: el.propertyName?.text ?? name, file };
        }
      } else if (ts.isImportEqualsDeclaration(st) && st.name.text === name) {
        const ref = st.moduleReference;
        if (ts.isExternalModuleReference(ref) && ts.isStringLiteralLike(ref.expression)) return { kind: 'import', spec: ref.expression.text, imported: '*', file };
        return { kind: 'opaque' };
      }
    }
    return undefined;
  }

  private readonly exports = new WeakMap<ts.SourceFile, Array<{ st: ts.Statement; isDefault: boolean }>>();

  /** The statements of a file that export something: it is asked once for every name that others import from it. */
  private exporting(sf: ts.SourceFile): Array<{ st: ts.Statement; isDefault: boolean }> {
    const { ts } = this;
    let found = this.exports.get(sf);
    if (!found) {
      found = [];
      for (const st of sf.statements) {
        const kinds = ts.canHaveModifiers(st) ? ts.getModifiers(st)?.map((m) => m.kind) : undefined;
        if (!ts.isExportAssignment(st) && !ts.isExportDeclaration(st) && !kinds?.includes(ts.SyntaxKind.ExportKeyword)) continue;
        found.push({ st, isDefault: !!kinds?.includes(ts.SyntaxKind.DefaultKeyword) });
      }
      this.exports.set(sf, found);
    }
    return found;
  }

  /** The declaration behind `export ... name` of a repo file. */
  exported(rel: string, name: string, depth = 0): Decl | undefined {
    const { ts } = this;
    const file = depth > 6 ? undefined : this.file(rel);
    if (!file) return undefined;
    const local = (localName: string) => {
      const hit = this.inStatements(file, file.sf.statements, localName);
      return hit && this.follow(hit, depth + 1);
    };
    const stars: string[] = [];
    for (const { st, isDefault } of this.exporting(file.sf)) {
      if (ts.isExportAssignment(st)) {
        if (name !== 'default') continue;
        const e = this.unwrap(st.expression);
        if (ts.isIdentifier(e)) return local(e.text);
        if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { kind: 'function', fn: e, file };
        return { kind: 'const', init: st.expression, file };
      }
      if (ts.isExportDeclaration(st)) {
        const from = st.moduleSpecifier && ts.isStringLiteralLike(st.moduleSpecifier) ? st.moduleSpecifier.text : undefined;
        if (!st.exportClause) {
          if (from !== undefined) stars.push(from);
          continue;
        }
        if (!ts.isNamedExports(st.exportClause)) continue;
        for (const el of st.exportClause.elements) {
          if (el.name.text !== name) continue;
          const source = el.propertyName?.text ?? name;
          if (from === undefined) return local(source);
          const target = this.resolveModule(rel, from);
          return target ? this.exported(target, source, depth + 1) : { kind: 'import', spec: from, imported: source, file };
        }
        continue;
      }
      if (name === 'default') {
        if (!isDefault) continue;
        if (ts.isFunctionDeclaration(st)) return { kind: 'function', fn: st, file };
        if (ts.isClassDeclaration(st)) return { kind: 'class', node: st, file };
      } else if (ts.isVariableStatement(st) || ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) {
        const hit = this.inStatements(file, [st], name);
        if (hit) return this.follow(hit, depth + 1);
      }
    }
    for (const spec of stars) {
      const target = this.resolveModule(rel, spec);
      const hit = target ? this.exported(target, name, depth + 1) : undefined;
      if (hit) return hit;
    }
    return undefined;
  }
}
