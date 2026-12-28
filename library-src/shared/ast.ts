/**
 * What several library packs need to read TypeScript. No TypeScript value import: a pack uses ctx.ts,
 * so these take the context.
 */
import type ts from 'typescript';
import type { PackContext } from '../../src/system/types.js';

export const join = (...parts: string[]): string => parts.filter((p) => p !== '').join('/');
export const baseName = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1);
export const dirName = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
export const under = (rel: string, dir: string): boolean => dir === '' || rel === dir || rel.startsWith(dir + '/');
export const isTestFile = (rel: string): boolean => /(^|\/)(__tests__|__mocks__|__fixtures__|fixtures|e2e)\//.test(rel) || /\.(test|spec|stories)\.[^/]+$/.test(rel);

const entities = new WeakMap<object, Set<string>>();

export function hasEntity(ctx: PackContext, id: string): boolean {
  let set = entities.get(ctx.model);
  if (!set) entities.set(ctx.model, (set = new Set(ctx.model.entities.map((e) => e.id))));
  return set.has(id);
}

export const fileEntity = (ctx: PackContext, rel: string): string | undefined => (hasEntity(ctx, `file:${rel}`) ? `file:${rel}` : undefined);

/** The entity of a folder, so that every file in it belongs to the node. */
export const folderEntity = (ctx: PackContext, dir: string): string | undefined => [`chunk:${dir}`, `package:${dir}`].find((id) => hasEntity(ctx, id));

export const symbolEntity = (ctx: PackContext, rel: string, name: string): string | undefined => (hasEntity(ctx, `sym:${rel}#${name}`) ? `sym:${rel}#${name}` : undefined);

/** A string written in the code: a literal or a template without substitutions. */
export function literal(ctx: PackContext, expr: ts.Node | undefined): string | undefined {
  return expr && ctx.ts.isStringLiteralLike(expr) ? expr.text : undefined;
}

export function nameOf(ctx: PackContext, name: ts.Node | undefined): string | undefined {
  return name && (ctx.ts.isIdentifier(name) || ctx.ts.isStringLiteralLike(name)) ? name.text : undefined;
}

/** The properties of an object literal that have a name: shorthand ones give the name itself. */
export function props(ctx: PackContext, expr: ts.Node | undefined): Map<string, ts.Expression> {
  const out = new Map<string, ts.Expression>();
  if (!expr || !ctx.ts.isObjectLiteralExpression(expr)) return out;
  for (const p of expr.properties) {
    if (ctx.ts.isShorthandPropertyAssignment(p)) out.set(p.name.text, p.name);
    else if (ctx.ts.isPropertyAssignment(p)) {
      const name = nameOf(ctx, p.name);
      if (name !== undefined) out.set(name, p.initializer);
    } else if (ctx.ts.isMethodDeclaration(p)) {
      const name = nameOf(ctx, p.name);
      if (name !== undefined) out.set(name, p as unknown as ts.Expression);
    }
  }
  return out;
}

export interface Binding {
  module: string;
  /** Export name: "default", "*", or the name imported. */
  name: string;
}

/** Local name -> what it was imported as. */
export function imports(ctx: PackContext, sf: ts.SourceFile): Map<string, Binding> {
  const { ts } = ctx;
  const out = new Map<string, Binding>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause || !ts.isStringLiteralLike(st.moduleSpecifier)) continue;
    const module = st.moduleSpecifier.text;
    if (st.importClause.name) out.set(st.importClause.name.text, { module, name: 'default' });
    const named = st.importClause.namedBindings;
    if (named && ts.isNamespaceImport(named)) out.set(named.name.text, { module, name: '*' });
    else if (named) for (const el of named.elements) out.set(el.name.text, { module, name: (el.propertyName ?? el.name).text });
  }
  return out;
}

/** The file a relative (or "~/", "@/") specifier of `from` means. */
export function resolveFile(ctx: PackContext, from: string, spec: string): string | undefined {
  let base: string;
  if (spec.startsWith('.')) {
    const parts = dirName(from).split('/').filter(Boolean);
    for (const seg of spec.split('/')) {
      if (seg === '..') parts.pop();
      else if (seg !== '.') parts.push(seg);
    }
    base = parts.join('/');
  } else if (/^[~@]\//.test(spec)) {
    const pkg = ctx.packageFor(from)?.dir ?? '';
    const found = ['src', 'app', ''].map((root) => resolveBase(ctx, join(pkg, root, spec.slice(2)))).find(Boolean);
    return found;
  } else return undefined;
  return resolveBase(ctx, base);
}

function resolveBase(ctx: PackContext, base: string): string | undefined {
  const bare = base.replace(/\.(js|mjs|cjs|jsx)$/, '');
  const candidates = [base, ...['.ts', '.tsx', '.js', '.jsx', '.mjs'].map((x) => bare + x), ...['.ts', '.tsx', '.js'].map((x) => `${bare}/index${x}`)];
  return candidates.find((c) => /\.(tsx?|jsx?|mjs|cjs|mts)$/.test(c) && ctx.readText(c) !== undefined);
}

/** The name of the top-level function or variable a node is written in. */
export function topName(ctx: PackContext, node: ts.Node): string | undefined {
  const { ts } = ctx;
  let found: string | undefined;
  for (let at: ts.Node = node; at.parent; at = at.parent) {
    if (ts.isSourceFile(at.parent)) {
      if ((ts.isFunctionDeclaration(at) || ts.isClassDeclaration(at)) && at.name) found = at.name.text;
      else if (ts.isVariableStatement(at)) {
        const decl = at.declarationList.declarations.find((d) => node.pos >= d.pos && node.end <= d.end);
        if (decl && ts.isIdentifier(decl.name)) found = decl.name.text;
      }
    }
  }
  return found;
}

/** The files of the code model that are no tests and mention one of the words: the only ones worth parsing. */
export function filesWith(ctx: PackContext, words: RegExp): string[] {
  return ctx.sourceFiles.filter((rel) => !isTestFile(rel) && !rel.endsWith('.d.ts') && words.test(ctx.readText(rel) ?? ''));
}
