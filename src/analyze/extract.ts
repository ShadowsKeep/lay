/**
 * Per-file fact extraction.
 *
 * Pass 1 (`collectSymbols`): file entity + declared symbols + a map from declaration nodes to
 * entity ids. Pass 1 must have run for every file a relation can point at before pass 2.
 * Pass 2 (`collectRelations`): imports / exports / calls / renders / references / extends /
 * implements, every one with evidence in this file.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import type { Diagnostic, Entity, EntityId, Evidence, Issue, IssueKind, IssueSeverity, Relation, RelationKind, SymbolKind } from '../model/types.js';
import { compareEvidence, compareStrings, relationId } from '../model/types.js';
import {
  extId,
  isBareSpecifier,
  isNodeBuiltin,
  isValidPackageName,
  nodeModuleFromAmbientName,
  packageNameOfNodeModulesPath,
  packageNameOfSpecifier,
  typesPackageName,
  untypedPackageName,
} from './externals.js';
import { TYPECHECK_CODES, finalizeIssues } from './issues.js';
import type { WorkspaceIndex } from './workspace.js';
import type { PackageIndex } from './routes.js';
import {
  LineIndex,
  basename,
  collapseWhitespace,
  dirname,
  isDeclarationFile,
  isJsFile,
  isJsxLikeFile,
  isTestPath,
  looksGenerated,
  sha1Hex12,
  sortedUnique,
  toPosix,
  truncate,
} from './util.js';

/** Stable key of a node inside its (unchanged) source file. */
export function nodeKey(n: ts.Node): string {
  return `${n.pos}:${n.end}:${n.kind}`;
}

export interface SymbolPass {
  rel: string;
  file: Entity;
  symbols: Entity[];
  /** Declaration node key -> entity id (for resolving references into this file). */
  declMap: Map<string, EntityId>;
  /** Node -> entity id that becomes the `from` of relations found beneath it (this run only). */
  fromNodes: Map<ts.Node, EntityId>;
  /** Exported own declarations: entity + evidence offset. */
  ownExports: Array<{ id: EntityId; pos: number }>;
  isModule: boolean;
}

export interface RelationPass {
  relations: Relation[];
  diagnostics: Diagnostic[];
  /** Syntax-level broken links found in this file (finalized: ids assigned, sorted). */
  issues: Issue[];
  /** Root-relative paths of model files this file imports (sorted, unique). */
  imports: string[];
  hasUnresolved: boolean;
}

export interface ExtractEnv {
  program: ts.Program;
  checker: ts.TypeChecker;
  /** Model file rel path for an absolute file name (any program's owned file), else undefined. */
  relOf(fileName: string): string | undefined;
  /** Declaration map of a model file (rel). */
  declMapOf(rel: string): Map<string, EntityId> | undefined;
  /** Resolution fallback (for require() in TS files etc). */
  moduleResolutionCache: ts.ModuleResolutionCache;
  moduleResolutionHost: ts.ModuleResolutionHost;
  /** tsconfig `paths` aliases (an unresolved match is not an external; it can be an unresolved import). */
  pathAliases: PathAlias[];
  /** package.json lookups (manifest chain for undeclared-dependency). */
  packages: PackageIndex;
  /** Workspace packages by name, resolved to their source. */
  workspace: WorkspaceIndex;
  /** Remove absolute root paths from a message. */
  stripRoot(message: string): string;
}

// ---------------------------------------------------------------------------------------------
// Pass 1: symbols
// ---------------------------------------------------------------------------------------------

function isPascal(name: string): boolean {
  return /^[A-Z][A-Za-z0-9_$]*$/.test(name) && /[a-z]/.test(name);
}

function unwrapExpression(e: ts.Expression): ts.Expression {
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) {
      e = e.expression;
      continue;
    }
    return e;
  }
}

function calleeSimpleName(e: ts.Expression): string | undefined {
  const u = unwrapExpression(e);
  if (ts.isIdentifier(u)) return u.text;
  if (ts.isPropertyAccessExpression(u)) return u.name.text;
  return undefined;
}

interface FunctionLike {
  fn?: ts.ArrowFunction | ts.FunctionExpression;
  wrapped: boolean;
}

/** Arrow/function expression initializer, possibly wrapped in memo(...)/forwardRef(...). */
function functionLikeOf(init: ts.Expression, depth = 0): FunctionLike | undefined {
  const e = unwrapExpression(init);
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { fn: e, wrapped: false };
  if (depth < 3 && ts.isCallExpression(e)) {
    const name = calleeSimpleName(e.expression);
    if ((name === 'memo' || name === 'forwardRef') && e.arguments.length > 0) {
      const inner = functionLikeOf(e.arguments[0], depth + 1);
      return { fn: inner?.fn, wrapped: true };
    }
  }
  return undefined;
}

function containsJsx(node: ts.Node | undefined): boolean {
  if (!node) return false;
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function refineFunctionKind(name: string, jsxFile: boolean, body: ts.Node | undefined, wrapped: boolean): SymbolKind {
  if (wrapped) return 'component';
  if (jsxFile && (isPascal(name) || name === 'default') && containsJsx(body)) return 'component';
  if (/^use[A-Z0-9]/.test(name)) return 'hook';
  return 'function';
}

function modifierFlags(n: ts.Node): ts.ModifierFlags {
  try {
    return ts.getCombinedModifierFlags(n as ts.Declaration);
  } catch {
    return ts.ModifierFlags.None;
  }
}

function hasAsyncModifier(n: ts.Node | undefined): boolean {
  if (!n || !ts.canHaveModifiers(n)) return false;
  return !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
}

function memberName(name: ts.PropertyName, sf: ts.SourceFile): string {
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return `[${collapseWhitespace(name.expression.getText(sf))}]`;
  return collapseWhitespace((name as ts.Node).getText(sf));
}

function firstSentence(text: string): string {
  const t = collapseWhitespace(text);
  const m = /^(.*?[.!?])(\s|$)/.exec(t);
  return truncate(m ? m[1] : t, 200);
}

function docOf(host: ts.Node): string | undefined {
  let docs: readonly (ts.JSDoc | ts.JSDocTag)[];
  try {
    docs = ts.getJSDocCommentsAndTags(host);
  } catch {
    return undefined;
  }
  for (let i = docs.length - 1; i >= 0; i--) {
    const d = docs[i];
    if (!ts.isJSDoc(d)) continue;
    const c = ts.getTextOfJSDocComment(d.comment);
    if (c && c.trim()) return firstSentence(c);
  }
  return undefined;
}

function variableKeyword(list: ts.VariableDeclarationList): string {
  const f = list.flags;
  if ((f & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing) return 'await using';
  if (f & ts.NodeFlags.Using) return 'using';
  if (f & ts.NodeFlags.Const) return 'const';
  if (f & ts.NodeFlags.Let) return 'let';
  return 'var';
}

/** Without a checker the types in the signatures are missing. The ids come from the text alone. */
export function collectSymbols(sf: ts.SourceFile, rel: string, checker?: ts.TypeChecker): SymbolPass {
  const text = sf.text;
  const lines = new LineIndex(text);
  const fileId = `file:${rel}`;
  const jsxFile = isJsxLikeFile(rel);
  const declMap = new Map<string, EntityId>();
  const fromNodes = new Map<ts.Node, EntityId>();
  const ownExports: Array<{ id: EntityId; pos: number }> = [];
  const symbols: Entity[] = [];
  const topLevel: Array<{ name: string; entity: Entity; isValue: boolean }> = [];
  const usedNames = new Map<string, number>();

  const uniq = (q: string): string => {
    const n = (usedNames.get(q) ?? 0) + 1;
    usedNames.set(q, n);
    return n === 1 ? q : `${q}~${n}`;
  };
  const header = (start: number, end: number): string => truncate(collapseWhitespace(text.slice(start, end)).replace(/\s*=>$/, ''), 300);
  const fullText = (n: ts.Node): string => truncate(collapseWhitespace(text.slice(n.getStart(sf), n.end)).replace(/;$/, ''), 300);

  const typeText = (nameNode: ts.Node, enclosing: ts.Node): string => {
    if (!checker) return 'unknown';
    try {
      const t = checker.getTypeAtLocation(nameNode);
      return truncate(collapseWhitespace(checker.typeToString(t, enclosing)), 200);
    } catch {
      return 'unknown';
    }
  };

  interface AddOpts {
    qname: string; // already includes qualification, without ~N
    kind: SymbolKind;
    nodes: ts.Node[]; // registered declaration nodes
    rangeStart: ts.Node;
    rangeEnd: ts.Node;
    parent: EntityId;
    exported: boolean;
    defaultExport?: boolean;
    async?: boolean;
    signature: string;
    docHost: ts.Node;
    top?: { name: string; isValue: boolean };
  }

  const add = (o: AddOpts): Entity => {
    const id = `sym:${rel}#${uniq(o.qname)}`;
    const startPos = o.rangeStart.getStart(sf);
    const endPos = o.rangeEnd.end;
    const start = lines.position(startPos);
    const end = lines.position(endPos);
    const tags: string[] = [];
    if (o.async) tags.push('async');
    if (o.defaultExport) tags.push('default-export');
    const doc = docOf(o.docHost);
    const entity: Entity = {
      id,
      kind: o.kind,
      name: o.qname,
      parent: o.parent,
      file: rel,
      range: { start, end },
      exported: o.exported,
      signature: o.signature,
      ...(doc ? { doc } : {}),
      hash: sha1Hex12(collapseWhitespace(text.slice(startPos, endPos))),
      loc: end.line - start.line + 1,
      ...(tags.length ? { tags: sortedUnique(tags) } : {}),
    };
    symbols.push(entity);
    for (const n of o.nodes) {
      declMap.set(nodeKey(n), id);
      fromNodes.set(n, id);
    }
    if (o.top) topLevel.push({ name: o.top.name, entity, isValue: o.top.isValue });
    return entity;
  };

  // Local export specifiers / export default <identifier> (top level only): name -> default?
  const localExportNames = new Map<string, boolean>();

  const handleClass = (cls: ts.ClassDeclaration, qual: string, exportedCtx: boolean, isTop: boolean) => {
    const flags = modifierFlags(cls);
    const isDefault = isTop && !!(flags & ts.ModifierFlags.Default);
    const name = cls.name?.text ?? (isDefault ? 'default' : undefined);
    if (!name) return;
    const exported = exportedCtx && !!(flags & ts.ModifierFlags.Export);
    const membersPos = cls.members.pos;
    const sigEnd = Math.max(cls.getStart(sf), membersPos - 1);
    const clsEntity = add({
      qname: qual + name,
      kind: 'class',
      nodes: [cls],
      rangeStart: cls,
      rangeEnd: cls,
      parent: fileId,
      exported,
      defaultExport: isDefault,
      signature: header(cls.getStart(sf), sigEnd),
      docHost: cls,
      top: isTop ? { name, isValue: true } : undefined,
    });
    if (exported) ownExports.push({ id: clsEntity.id, pos: cls.getStart(sf) });
    const clsQ = clsEntity.id.slice(clsEntity.id.indexOf('#') + 1);
    const members = cls.members;
    for (let j = 0; j < members.length; j++) {
      const m = members[j];
      if (ts.isMethodDeclaration(m) || ts.isConstructorDeclaration(m)) {
        const mname = ts.isConstructorDeclaration(m) ? 'constructor' : memberName(m.name, sf);
        const group: Array<ts.MethodDeclaration | ts.ConstructorDeclaration> = [m];
        while (!group[group.length - 1].body && j + 1 < members.length) {
          const nx = members[j + 1];
          const sameCtor = ts.isConstructorDeclaration(m) && ts.isConstructorDeclaration(nx);
          const sameMethod = ts.isMethodDeclaration(m) && ts.isMethodDeclaration(nx) && memberName(nx.name, sf) === mname;
          if (!sameCtor && !sameMethod) break;
          group.push(nx as ts.MethodDeclaration | ts.ConstructorDeclaration);
          j++;
        }
        const first = group[0];
        const impl = group.find((g) => g.body) ?? first;
        add({
          qname: `${clsQ}.${mname}`,
          kind: 'method',
          nodes: group,
          rangeStart: first,
          rangeEnd: group[group.length - 1],
          parent: clsEntity.id,
          exported: false,
          async: hasAsyncModifier(impl),
          signature: first.body ? header(first.getStart(sf), first.body.getStart(sf)) : fullText(first),
          docHost: first,
        });
      } else if (ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) {
        const mname = memberName(m.name, sf);
        add({
          qname: `${clsQ}.${mname}`,
          kind: 'method',
          nodes: [m],
          rangeStart: m,
          rangeEnd: m,
          parent: clsEntity.id,
          exported: false,
          signature: m.body ? header(m.getStart(sf), m.body.getStart(sf)) : fullText(m),
          docHost: m,
        });
      }
    }
  };

  const walkStatements = (stmts: readonly ts.Statement[], qual: string, exportedCtx: boolean, isTop: boolean) => {
    for (let i = 0; i < stmts.length; i++) {
      const st = stmts[i];
      if (ts.isFunctionDeclaration(st)) {
        const group: ts.FunctionDeclaration[] = [st];
        const nm = st.name?.text;
        while (nm !== undefined && !group[group.length - 1].body && i + 1 < stmts.length) {
          const nx = stmts[i + 1];
          if (!ts.isFunctionDeclaration(nx) || nx.name?.text !== nm) break;
          group.push(nx);
          i++;
        }
        const flags = modifierFlags(st);
        const isDefault = isTop && !!(flags & ts.ModifierFlags.Default);
        const name = nm ?? (isDefault ? 'default' : undefined);
        if (!name) continue;
        const impl = group.find((g) => g.body) ?? st;
        const exported = exportedCtx && !!(flags & ts.ModifierFlags.Export);
        const e = add({
          qname: qual + name,
          kind: refineFunctionKind(name, jsxFile, impl.body, false),
          nodes: group,
          rangeStart: st,
          rangeEnd: group[group.length - 1],
          parent: fileId,
          exported,
          defaultExport: isDefault,
          async: hasAsyncModifier(impl),
          signature: st.body ? header(st.getStart(sf), st.body.getStart(sf)) : fullText(st),
          docHost: st,
          top: isTop ? { name, isValue: true } : undefined,
        });
        if (exported) ownExports.push({ id: e.id, pos: st.getStart(sf) });
      } else if (ts.isClassDeclaration(st)) {
        handleClass(st, qual, exportedCtx, isTop);
      } else if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isEnumDeclaration(st)) {
        const flags = modifierFlags(st);
        const exported = exportedCtx && !!(flags & ts.ModifierFlags.Export);
        const name = st.name.text;
        let signature: string;
        let kind: SymbolKind;
        if (ts.isTypeAliasDeclaration(st)) {
          kind = 'type';
          signature = fullText(st);
        } else {
          kind = ts.isInterfaceDeclaration(st) ? 'interface' : 'enum';
          const membersPos = st.members.pos;
          signature = header(st.getStart(sf), Math.max(st.getStart(sf), membersPos - 1));
        }
        const e = add({
          qname: qual + name,
          kind,
          nodes: [st],
          rangeStart: st,
          rangeEnd: st,
          parent: fileId,
          exported,
          signature,
          docHost: st,
          top: isTop ? { name, isValue: kind === 'enum' } : undefined,
        });
        if (exported) ownExports.push({ id: e.id, pos: st.getStart(sf) });
      } else if (ts.isVariableStatement(st)) {
        const list = st.declarationList;
        const kw = variableKeyword(list);
        const isConst = kw === 'const';
        const single = list.declarations.length === 1;
        const flags = modifierFlags(st);
        const exported = exportedCtx && !!(flags & ts.ModifierFlags.Export);
        for (const decl of list.declarations) {
          if (ts.isIdentifier(decl.name)) {
            const name = decl.name.text;
            const fl = isConst && decl.initializer ? functionLikeOf(decl.initializer) : undefined;
            const startNode: ts.Node = single ? st : decl;
            let kind: SymbolKind = 'variable';
            let signature: string;
            if (fl) {
              kind = refineFunctionKind(name, jsxFile, fl.fn?.body, fl.wrapped);
              signature = fl.fn ? header(startNode.getStart(sf), fl.fn.body.getStart(sf)) : fullText(startNode);
            } else {
              const t = decl.type ? truncate(collapseWhitespace(decl.type.getText(sf)), 200) : typeText(decl.name, decl);
              signature = truncate(`${kw} ${name}: ${t}`, 300);
            }
            const e = add({
              qname: qual + name,
              kind,
              nodes: [decl],
              rangeStart: startNode,
              rangeEnd: single ? st : decl,
              parent: fileId,
              exported,
              async: fl?.fn ? hasAsyncModifier(fl.fn) : false,
              signature,
              docHost: single ? st : decl,
              top: isTop ? { name, isValue: true } : undefined,
            });
            if (exported) ownExports.push({ id: e.id, pos: startNode.getStart(sf) });
          } else {
            let firstId: EntityId | undefined;
            const visitPattern = (p: ts.BindingPattern) => {
              for (const el of p.elements) {
                if (ts.isOmittedExpression(el)) continue;
                if (ts.isIdentifier(el.name)) {
                  const name = el.name.text;
                  const e = add({
                    qname: qual + name,
                    kind: 'variable',
                    nodes: [el],
                    rangeStart: el,
                    rangeEnd: el,
                    parent: fileId,
                    exported,
                    signature: truncate(`${kw} ${name}: ${typeText(el.name, el)}`, 300),
                    docHost: single ? st : decl,
                    top: isTop ? { name, isValue: true } : undefined,
                  });
                  if (exported) ownExports.push({ id: e.id, pos: el.getStart(sf) });
                  firstId ??= e.id;
                } else {
                  visitPattern(el.name);
                }
              }
            };
            visitPattern(decl.name);
            if (firstId) fromNodes.set(decl, firstId);
          }
        }
      } else if (ts.isModuleDeclaration(st)) {
        const flags = modifierFlags(st);
        const nsExported = exportedCtx && !!(flags & ts.ModifierFlags.Export);
        let q = qual + st.name.text + '.';
        let body = st.body;
        while (body && ts.isModuleDeclaration(body)) {
          q += body.name.text + '.';
          body = body.body;
        }
        if (body && ts.isModuleBlock(body)) walkStatements(body.statements, q, nsExported, false);
      } else if (ts.isExportAssignment(st) && isTop) {
        const expr = st.expression;
        if (ts.isIdentifier(expr)) {
          localExportNames.set(expr.text, !st.isExportEquals || localExportNames.get(expr.text) === true);
          continue;
        }
        const fl = functionLikeOf(expr);
        const inner = unwrapExpression(expr);
        let kind: SymbolKind;
        let signature: string;
        if (fl) {
          kind = refineFunctionKind('default', jsxFile, fl.fn?.body, fl.wrapped);
          signature = fl.fn ? header(st.getStart(sf), fl.fn.body.getStart(sf)) : fullText(st);
        } else {
          kind = ts.isClassExpression(inner) ? 'class' : 'variable';
          signature = fullText(st);
        }
        const e = add({
          qname: 'default',
          kind,
          nodes: [st],
          rangeStart: st,
          rangeEnd: st,
          parent: fileId,
          exported: true,
          defaultExport: true,
          async: fl?.fn ? hasAsyncModifier(fl.fn) : false,
          signature,
          docHost: st,
          top: { name: 'default', isValue: true },
        });
        ownExports.push({ id: e.id, pos: st.getStart(sf) });
      } else if (ts.isExportDeclaration(st) && isTop && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
        for (const spec of st.exportClause.elements) {
          const local = (spec.propertyName ?? spec.name).text;
          const asDefault = spec.name.text === 'default';
          localExportNames.set(local, asDefault || localExportNames.get(local) === true);
        }
      }
    }
  };

  walkStatements(sf.statements, '', true, true);

  // Apply `export { a as b }` / `export default a` to local top-level declarations.
  for (const t of topLevel) {
    const asDefault = localExportNames.get(t.name);
    if (asDefault === undefined) continue;
    t.entity.exported = true;
    if (asDefault) {
      t.entity.tags = sortedUnique([...(t.entity.tags ?? []), 'default-export']);
    }
  }

  const lineCount = lines.lineCount;
  const lastLine = Math.max(1, lineCount);
  const fileTags: string[] = [];
  if (isTestPath(rel)) fileTags.push('test');
  if (isDeclarationFile(rel)) fileTags.push('declaration');
  if (isJsFile(rel)) fileTags.push('js');
  if (looksGenerated(text)) fileTags.push('generated');
  const file: Entity = {
    id: fileId,
    kind: 'file',
    name: basename(rel),
    file: rel,
    range: { start: { line: 1, col: 1 }, end: { line: lastLine, col: lines.lineText(lastLine - 1).length + 1 } },
    hash: sha1Hex12(text),
    loc: lineCount,
    ...(fileTags.length ? { tags: sortedUnique(fileTags) } : {}),
  };

  return {
    rel,
    file,
    symbols,
    declMap,
    fromNodes,
    ownExports,
    isModule: ts.isExternalModule(sf) || !!(sf as { commonJsModuleIndicator?: unknown }).commonJsModuleIndicator,
  };
}

// ---------------------------------------------------------------------------------------------
// Pass 2: relations
// ---------------------------------------------------------------------------------------------

interface RelAcc {
  kind: RelationKind;
  from: EntityId;
  to: EntityId;
  sites: Map<number, { ev: Evidence; typeOnly: boolean }>;
  dynamic: boolean;
  reexport: boolean;
}

const DECL_NAME_KINDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.Parameter,
  ts.SyntaxKind.BindingElement,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.ClassExpression,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.EnumMember,
  ts.SyntaxKind.ModuleDeclaration,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.MethodSignature,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.PropertySignature,
  ts.SyntaxKind.PropertyAssignment,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.TypeParameter,
  ts.SyntaxKind.ImportSpecifier,
  ts.SyntaxKind.ExportSpecifier,
  ts.SyntaxKind.ImportClause,
  ts.SyntaxKind.NamespaceImport,
  ts.SyntaxKind.NamespaceExport,
  ts.SyntaxKind.ImportEqualsDeclaration,
  ts.SyntaxKind.JsxAttribute,
  ts.SyntaxKind.LabeledStatement,
  ts.SyntaxKind.BreakStatement,
  ts.SyntaxKind.ContinueStatement,
  ts.SyntaxKind.MetaProperty,
  ts.SyntaxKind.NamespaceExportDeclaration,
]);

function isExcludedIdentifier(id: ts.Identifier): boolean {
  const p = id.parent;
  if (!p) return true;
  if (DECL_NAME_KINDS.has(p.kind) && (p as unknown as { name?: ts.Node }).name === id) return true;
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return true;
  if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p)) return true;
  if (ts.isBindingElement(p) && p.propertyName === id) return true;
  if (ts.isJsxNamespacedName(p)) return true;
  return false;
}

/** Rightmost name node of an entity-name-like expression. */
function rightmostName(e: ts.Node): ts.Identifier | ts.PrivateIdentifier | undefined {
  if (ts.isIdentifier(e) || ts.isPrivateIdentifier(e)) return e;
  if (ts.isPropertyAccessExpression(e)) return e.name;
  if (ts.isQualifiedName(e)) return e.right;
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) return rightmostName(e.expression);
  return undefined;
}

function leftmostIdentifier(e: ts.Node): ts.Identifier | undefined {
  let cur: ts.Node = e;
  for (;;) {
    if (ts.isIdentifier(cur)) return cur;
    if (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur) || ts.isNonNullExpression(cur) || ts.isParenthesizedExpression(cur)) {
      cur = cur.expression;
      continue;
    }
    if (ts.isQualifiedName(cur)) {
      cur = cur.left;
      continue;
    }
    if (ts.isCallExpression(cur)) {
      cur = cur.expression;
      continue;
    }
    return undefined;
  }
}

function collectIdentifierPositions(n: ts.Node, sf: ts.SourceFile, into: Set<number>) {
  if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) into.add(n.getStart(sf));
  ts.forEachChild(n, (c) => collectIdentifierPositions(c, sf, into));
}

function findImportDeclarationSpecifier(decl: ts.Node): ts.Expression | undefined {
  let n: ts.Node | undefined = decl;
  while (n) {
    if (ts.isImportDeclaration(n)) return n.moduleSpecifier;
    if (ts.isExportDeclaration(n)) return n.moduleSpecifier;
    if (ts.isImportEqualsDeclaration(n)) {
      return ts.isExternalModuleReference(n.moduleReference) ? n.moduleReference.expression : undefined;
    }
    if (ts.isSourceFile(n) || ts.isBlock(n)) return undefined;
    n = n.parent;
  }
  return undefined;
}

function ambientModuleName(decl: ts.Node): string | undefined {
  let n: ts.Node | undefined = decl.parent;
  while (n && !ts.isSourceFile(n)) {
    if (ts.isModuleDeclaration(n) && ts.isStringLiteral(n.name)) return n.name.text;
    n = n.parent;
  }
  return undefined;
}

type Resolved = { id: EntityId; lifted: boolean };

/** Symbol -> entity / external resolution shared by relation extraction and typecheck issue mapping. */
interface Resolver {
  symbolAt(n: ts.Node): ts.Symbol | undefined;
  resolveSymbol(sym: ts.Symbol | undefined): Resolved | undefined;
  /** Resolve a callee / tag / heritage / identifier with the unresolved-import and bare-import fallbacks. */
  resolveCallee(nameNode: ts.Node | undefined, whole: ts.Node): Resolved | undefined;
  /** Resolve an identifier in a property access / qualified name, naming externals after the qualifier's import. */
  resolveName(id: ts.Node): Resolved | undefined;
  extFromSpecifierText(spec: string): EntityId | undefined;
  matchesPathPattern(spec: string): boolean;
}

/** Per checker: module symbol of a bare import -> externals its exports are declared in (re-export chains). */
const reexportCache = new WeakMap<ts.TypeChecker, Map<ts.Symbol, Set<EntityId>>>();

/**
 * @param sf the file being analyzed: an external reached without an import alias (a member of an
 * imported type, `client.clear()`) declared in an undeclared package is named after the file's own
 * bare import that re-exports it (ext:@tanstack/react-query rather than its query-core).
 */
function makeResolver(env: ExtractEnv, sf?: ts.SourceFile): Resolver {
  const { checker, program } = env;

  const symbolAt = (n: ts.Node): ts.Symbol | undefined => {
    try {
      return checker.getSymbolAtLocation(n);
    } catch {
      return undefined;
    }
  };

  const isDefaultLibDecl = (d: ts.Node): boolean => {
    const f = d.getSourceFile();
    return !!f && program.isSourceFileDefaultLibrary(f);
  };

  /**
   * Entity of a project declaration. Only declarations that ARE model symbols count: members that
   * are not entities (interface properties, enum members, object-literal methods, locals,
   * parameters) are not lifted to their container, so every evidence line names its target.
   */
  const entityForDecl = (d: ts.Node): Resolved | undefined => {
    const f = d.getSourceFile();
    if (!f) return undefined;
    const r = env.relOf(f.fileName);
    if (r === undefined) return undefined;
    const id = env.declMapOf(r)?.get(nodeKey(d));
    return id ? { id, lifted: false } : undefined;
  };

  const extForDecl = (d: ts.Node): EntityId | undefined => {
    const f = d.getSourceFile();
    if (!f) return undefined;
    const pkg = packageNameOfNodeModulesPath(f.fileName);
    if (!pkg) return undefined;
    if (pkg === '@types/node') {
      const amb = ambientModuleName(d);
      const nodeMod = amb ? nodeModuleFromAmbientName(amb) : undefined;
      return extId(nodeMod ?? 'node');
    }
    return extId(untypedPackageName(pkg));
  };

  const matchesPathPattern = (spec: string) => env.pathAliases.some((a) => a.re.test(spec));

  const extFromSpecifierText = (spec: string): EntityId | undefined => {
    if (!isBareSpecifier(spec) || matchesPathPattern(spec)) return undefined;
    const pkg = packageNameOfSpecifier(spec);
    // Workspace packages are project code (file -> file links), never externals.
    if (!pkg || env.workspace.has(pkg)) return undefined;
    return extId(pkg);
  };

  let fileImports: Array<{ ext: EntityId; spec: ts.StringLiteralLike }> | undefined;
  const bareImportsOfFile = () => {
    if (fileImports) return fileImports;
    fileImports = [];
    if (!sf) return fileImports;
    for (const st of sf.statements) {
      const spec = ts.isImportDeclaration(st) || ts.isExportDeclaration(st) ? st.moduleSpecifier : undefined;
      if (!spec || !ts.isStringLiteralLike(spec)) continue;
      const ext = extFromSpecifierText(spec.text);
      if (ext) fileImports.push({ ext, spec });
    }
    return fileImports;
  };
  const fileDir = (() => {
    const rel = sf ? env.relOf(sf.fileName) : undefined;
    return rel !== undefined ? dirname(rel) : undefined;
  })();
  let manifestChainCache: ReturnType<PackageIndex['manifestChain']> | undefined;
  const fileManifests = () => (manifestChainCache ??= fileDir !== undefined ? env.packages.manifestChain(fileDir) : []);
  const isDeclaredPackage = (pkg: string): boolean => {
    const t = typesPackageName(pkg);
    return fileManifests().some((m) => m.name === pkg || m.deps.has(pkg) || m.deps.has(t));
  };
  /** The single declared dependency whose installed manifest depends on `pkg` (undefined if none or several). */
  const ownerCache = new Map<string, string | undefined>();
  const soleDeclaredOwner = (pkg: string): string | undefined => {
    if (ownerCache.has(pkg)) return ownerCache.get(pkg);
    const declared = new Set<string>();
    for (const m of fileManifests()) for (const d of m.deps) if (!d.startsWith('@types/')) declared.add(d);
    const owners: string[] = [];
    for (const q of Array.from(declared).sort(compareStrings)) {
      if (env.workspace.has(q)) continue;
      if (env.packages.installedDeps(q, fileDir ?? '')?.has(pkg)) owners.push(q);
    }
    const owner = owners.length === 1 ? owners[0] : undefined;
    ownerCache.set(pkg, owner);
    return owner;
  };
  /** Declared in a global augmentation or a script .d.ts (an ambient global keeps its declaring package). */
  const isAmbientGlobalDecl = (d: ts.Node): boolean => {
    const f = d.getSourceFile();
    if (!ts.isExternalModule(f)) return true;
    for (let n: ts.Node | undefined = d; n; n = n.parent) {
      if (ts.isModuleDeclaration(n) && (n.flags & ts.NodeFlags.GlobalAugmentation) !== 0) return true;
    }
    return false;
  };
  const reexportedExternals = (spec: ts.StringLiteralLike): Set<EntityId> => {
    const mod = symbolAt(spec);
    if (!mod) return new Set();
    let byMod = reexportCache.get(checker);
    if (!byMod) reexportCache.set(checker, (byMod = new Map()));
    let out = byMod.get(mod);
    if (out) return out;
    out = new Set();
    byMod.set(mod, out);
    let exps: ts.Symbol[] = [];
    try {
      exps = checker.getExportsOfModule(mod);
    } catch {
      exps = [];
    }
    for (const e of exps) {
      let t: ts.Symbol | undefined = e;
      if (e.flags & ts.SymbolFlags.Alias) {
        try {
          t = checker.getAliasedSymbol(e);
        } catch {
          t = undefined;
        }
      }
      for (const d of t?.declarations ?? []) {
        const x = extForDecl(d);
        if (x) out.add(x);
      }
    }
    return out;
  };
  /**
   * An external reached without an import alias (a member of a value whose type comes from a package),
   * declared in a package the project does not declare: name it after the file's own bare import that
   * re-exports it, else after the single declared dependency that depends on it
   * (`queryClient.invalidateQueries()` -> ext:@tanstack/react-query, not its @tanstack/query-core).
   * Ambient globals keep their declaring package.
   */
  const liftUndeclaredExternal = (x: EntityId, d: ts.Node): EntityId => {
    if (!sf) return x;
    const pkg = x.slice(4);
    if (pkg === 'node' || pkg.startsWith('node:') || isDeclaredPackage(pkg) || isAmbientGlobalDecl(d)) return x;
    const imps = bareImportsOfFile();
    if (imps.some((i) => i.ext === x)) return x;
    for (const i of imps) if (reexportedExternals(i.spec).has(x)) return i.ext;
    const owner = soleDeclaredOwner(pkg);
    return owner ? extId(owner) : x;
  };

  /** Alias whose module could not be resolved: map a bare import specifier to ext:<pkg>. */
  const extFromUnresolvedAlias = (alias: ts.Symbol): EntityId | undefined => {
    const decl = alias.declarations?.[0];
    if (!decl) return undefined;
    const spec = findImportDeclarationSpecifier(decl);
    if (!spec || !ts.isStringLiteralLike(spec)) return undefined;
    return extFromSpecifierText(spec.text);
  };

  /**
   * The external named by the bare import specifier an alias chain goes through (the last such hop
   * written in project code): `import { useQuery } from '@tanstack/react-query'` names
   * ext:@tanstack/react-query even though the declaration lives in @tanstack/query-core.
   */
  const aliasBareExt = (alias: ts.Symbol): EntityId | undefined => {
    let cur: ts.Symbol | undefined = alias;
    let found: EntityId | undefined;
    for (let guard = 0; cur && cur.flags & ts.SymbolFlags.Alias && guard < 16; guard++) {
      const decl = cur.declarations?.[0];
      const f = decl?.getSourceFile();
      if (decl && f && env.relOf(f.fileName) !== undefined) {
        const spec = findImportDeclarationSpecifier(decl);
        if (spec && ts.isStringLiteralLike(spec)) {
          const x = extFromSpecifierText(spec.text);
          if (x) found = x;
        }
      }
      let next: ts.Symbol | undefined;
      try {
        next = checker.getImmediateAliasedSymbol(cur);
      } catch {
        next = undefined;
      }
      if (next === cur) break;
      cur = next;
    }
    return found;
  };

  /** The member that `{ name }` or `{ name: local }` takes out of what is destructured. */
  const destructuredMember = (d: ts.Node): ts.Symbol | undefined => {
    if (!ts.isBindingElement(d) || d.dotDotDotToken || !ts.isObjectBindingPattern(d.parent)) return undefined;
    const key = d.propertyName ?? d.name;
    if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) return undefined;
    try {
      return checker.getTypeAtLocation(d.parent).getProperty(key.text);
    } catch {
      return undefined;
    }
  };

  /**
   * An external taken from a package's module object (`await import('pkg')`, a namespace) is named after that
   * package, as with a static import, not after the one it re-exports from.
   */
  const refineByModule = (from: ts.Node, r: Resolved): Resolved => {
    if (!r.id.startsWith('ext:')) return r;
    let decl: ts.Declaration | undefined;
    try {
      decl = checker.getTypeAtLocation(from).getSymbol()?.declarations?.[0];
    } catch {
      return r;
    }
    // a module's own file only: a built-in is declared by name inside @types/node, and keeps its full id
    const x = decl && ts.isSourceFile(decl) ? extForDecl(decl) : undefined;
    return x ? { id: liftUndeclaredExternal(x, decl!), lifted: false } : r;
  };

  const resolveSymbol = (sym: ts.Symbol | undefined, depth = 0): Resolved | undefined => {
    if (!sym) return undefined;
    let alias: ts.Symbol | undefined;
    if (sym.flags & ts.SymbolFlags.Alias) {
      let target: ts.Symbol | undefined;
      try {
        target = checker.getAliasedSymbol(sym);
      } catch {
        target = undefined;
      }
      if (!target || !target.declarations || target.declarations.length === 0) {
        const ext = extFromUnresolvedAlias(sym);
        return ext ? { id: ext, lifted: false } : undefined;
      }
      alias = sym;
      sym = target;
    }
    const decls = sym.declarations;
    if (!decls || decls.length === 0) return undefined;
    for (const d of decls) if (isDefaultLibDecl(d)) return undefined;
    if (depth < 3) {
      // `module.exports = { double }`: follow the shorthand to the value it names.
      for (const d of decls) {
        if (!ts.isShorthandPropertyAssignment(d)) continue;
        let v: ts.Symbol | undefined;
        try {
          v = checker.getShorthandAssignmentValueSymbol(d);
        } catch {
          v = undefined;
        }
        if (v && v !== sym) {
          const r = resolveSymbol(v, depth + 1);
          if (r) return r;
        }
      }
    }
    for (const d of decls) {
      const e = entityForDecl(d);
      if (e) return e;
    }
    // `const { price } = await import('./a.js')`: a local taken out of a module or object is that member
    if (depth < 3) {
      for (const d of decls) {
        const member = destructuredMember(d);
        const r = member && resolveSymbol(member, depth + 1);
        if (r) return refineByModule(d.parent, r);
      }
    }
    for (const d of decls) {
      const x = extForDecl(d);
      if (x) return { id: (alias ? aliasBareExt(alias) : undefined) ?? liftUndeclaredExternal(x, d), lifted: false };
    }
    return undefined;
  };

  /** For `ns.member` / `ns.Type`: an external result is named after the qualifier's bare import. */
  const refineByQualifier = (name: ts.Node, r: Resolved | undefined): Resolved | undefined => {
    if (!r || !r.id.startsWith('ext:')) return r;
    const p = name.parent;
    let qualifier: ts.Node | undefined;
    if (p && ts.isPropertyAccessExpression(p) && p.name === name) qualifier = p.expression;
    else if (p && ts.isQualifiedName(p) && p.right === name) qualifier = p.left;
    if (!qualifier) return r;
    const left = leftmostIdentifier(qualifier);
    const s = left && symbolAt(left);
    const x = s && s.flags & ts.SymbolFlags.Alias ? aliasBareExt(s) : undefined;
    return x ? { id: x, lifted: false } : refineByModule(qualifier, r);
  };

  const resolveName = (id: ts.Node): Resolved | undefined => refineByQualifier(id, resolveSymbol(symbolAt(id)));

  const resolveCallee = (nameNode: ts.Node | undefined, whole: ts.Node): Resolved | undefined => {
    const r = nameNode ? resolveName(nameNode) : undefined;
    if (r) return r;
    const left = leftmostIdentifier(whole);
    if (left && left !== nameNode) {
      const s = symbolAt(left);
      if (s && s.flags & ts.SymbolFlags.Alias) {
        let target: ts.Symbol | undefined;
        try {
          target = checker.getAliasedSymbol(s);
        } catch {
          target = undefined;
        }
        if (!target || !target.declarations || target.declarations.length === 0) {
          const ext = extFromUnresolvedAlias(s);
          if (ext) return { id: ext, lifted: false };
        }
      }
    }
    return undefined;
  };

  return { symbolAt, resolveSymbol: (s) => resolveSymbol(s), resolveCallee, resolveName, extFromSpecifierText, matchesPathPattern };
}

const PLATFORM_SUFFIXES = ['.ios', '.android', '.native', '.web'];
const PROBE_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.d.ts'];

function isExistingFile(abs: string): boolean {
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

function isExistingDir(abs: string): boolean {
  try {
    return fs.statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

/**
 * True if something on disk answers to a module path even though TS module resolution did not take it:
 * an asset (`./logo.png`), a Metro platform file (`./Foo` -> `Foo.ios.tsx`), a `.js` specifier naming a
 * `.ts` file, an index file, or a directory with its own package.json. Such imports are not broken links.
 */
function somethingAnswersTo(base: string): boolean {
  if (isExistingFile(base)) return true;
  const stems = [base];
  const js = /\.(m|c)?jsx?$/i.exec(base);
  if (js) stems.push(base.slice(0, -js[0].length));
  for (const s of stems) {
    for (const e of PROBE_EXTS) {
      if (isExistingFile(s + e)) return true;
      for (const p of PLATFORM_SUFFIXES) if (isExistingFile(s + p + e)) return true;
    }
  }
  if (isExistingDir(base)) {
    if (isExistingFile(path.join(base, 'package.json'))) return true;
    for (const e of PROBE_EXTS) {
      if (isExistingFile(path.join(base, `index${e}`))) return true;
      for (const p of PLATFORM_SUFFIXES) if (isExistingFile(path.join(base, `index${p}${e}`))) return true;
    }
  }
  return false;
}

function moduleExportNameText(n: ts.ModuleExportName): string {
  return n.text;
}

function issueDraft(
  rel: string,
  lines: LineIndex,
  pos: number,
  o: { kind: IssueKind; severity: IssueSeverity; message: string; scope: EntityId; target: string; related?: EntityId; code?: number; source: Issue['source'] },
): Issue {
  const { line, col } = lines.position(pos);
  return {
    id: '',
    kind: o.kind,
    severity: o.severity,
    message: o.message,
    file: rel,
    line,
    col,
    text: lines.evidenceText(line),
    scope: o.scope,
    target: o.target,
    ...(o.related !== undefined ? { related: o.related } : {}),
    ...(o.code !== undefined ? { code: o.code } : {}),
    source: o.source,
  };
}

export function collectRelations(sf: ts.SourceFile, pass: SymbolPass, env: ExtractEnv): RelationPass {
  const { checker, program } = env;
  const rel = pass.rel;
  const text = sf.text;
  const lines = new LineIndex(text);
  const fileId = pass.file.id;
  const options = program.getCompilerOptions();
  const acc = new Map<string, RelAcc>();
  const diagnostics: Diagnostic[] = [];
  const issues: Issue[] = [];
  const imports = new Set<string>();
  let hasUnresolved = false;
  const consumed = new Set<number>();
  const ownIds = new Set<EntityId>([fileId, ...pass.symbols.map((s) => s.id)]);
  const parentOf = new Map<EntityId, EntityId | undefined>(pass.symbols.map((s) => [s.id, s.parent]));
  const res = makeResolver(env, sf);
  const { symbolAt, resolveSymbol, resolveCallee, resolveName, extFromSpecifierText, matchesPathPattern } = res;

  const evidenceAt = (pos: number): Evidence => {
    const { line, col } = lines.position(pos);
    return { file: rel, line, col, text: lines.evidenceText(line) };
  };

  const addRel = (kind: RelationKind, from: EntityId, to: EntityId, pos: number, o: { typeOnly?: boolean; dynamic?: boolean; reexport?: boolean } = {}) => {
    if (from === to) return;
    const id = relationId(kind, from, to);
    let r = acc.get(id);
    if (!r) {
      r = { kind, from, to, sites: new Map(), dynamic: false, reexport: false };
      acc.set(id, r);
    }
    const prev = r.sites.get(pos);
    const typeOnly = !!o.typeOnly;
    if (prev) prev.typeOnly = prev.typeOnly && typeOnly;
    else r.sites.set(pos, { ev: evidenceAt(pos), typeOnly });
    if (o.dynamic) r.dynamic = true;
    if (o.reexport) r.reexport = true;
  };

  const addIssue = (
    pos: number,
    o: { kind: IssueKind; severity: IssueSeverity; message: string; scope: EntityId; target: string; related?: EntityId },
  ) => {
    issues.push(issueDraft(rel, lines, pos, { ...o, source: 'syntax' }));
  };

  /** Drop member->own-container relations that only exist because a member declaration was lifted. */
  const acceptTarget = (from: EntityId, t: Resolved | undefined): EntityId | undefined => {
    if (!t) return undefined;
    if (t.id === from) return undefined;
    if (t.lifted) {
      let p = parentOf.get(from);
      while (p) {
        if (p === t.id) return undefined;
        p = parentOf.get(p);
      }
    }
    return t.id;
  };

  // ---- module resolution ------------------------------------------------------------------

  const getResolvedFromProgram = (program as unknown as {
    getResolvedModuleFromModuleSpecifier?: (spec: ts.StringLiteralLike, sf: ts.SourceFile) => ts.ResolvedModuleWithFailedLookupLocations | undefined;
  }).getResolvedModuleFromModuleSpecifier;

  const resolveModule = (specNode: ts.StringLiteralLike): ts.ResolvedModuleFull | undefined => {
    let r: ts.ResolvedModuleWithFailedLookupLocations | undefined;
    try {
      r = getResolvedFromProgram?.call(program, specNode, sf);
    } catch {
      r = undefined;
    }
    if (r) return r.resolvedModule;
    let mode: ts.ResolutionMode;
    try {
      mode = program.getModeForUsageLocation(sf, specNode);
    } catch {
      mode = undefined;
    }
    try {
      return ts.resolveModuleName(specNode.text, sf.fileName, options, env.moduleResolutionHost, env.moduleResolutionCache, undefined, mode).resolvedModule;
    } catch {
      return undefined;
    }
  };

  /** The checker knows a module for this specifier (ambient `declare module '*.svg'`, `declare module 'x'`). */
  const ambientModuleFor = (specNode: ts.StringLiteralLike): ts.Symbol | undefined => symbolAt(specNode);

  // undeclared-dependency: first import site per package
  const undeclared = new Map<string, { pos: number; scope: EntityId; manifest: string }>();

  const checkUndeclared = (specNode: ts.StringLiteralLike, pos: number, scope: EntityId, resolved: ts.ResolvedModuleFull | undefined) => {
    const spec = specNode.text;
    if (spec.includes(':') && !spec.startsWith('node:')) return; // bun:, virtual:, data: ...
    const pkg = packageNameOfSpecifier(spec);
    if (!pkg || pkg.startsWith('node:') || isNodeBuiltin(pkg) || !isValidPackageName(pkg)) return;
    if (env.workspace.isName(pkg)) return;
    if (resolved && !toPosix(resolved.resolvedFileName).includes('/node_modules/')) return; // baseUrl / non-model project path
    const prev = undeclared.get(pkg);
    if (prev && prev.pos <= pos) return;
    const chain = env.packages.manifestChain(dirname(rel));
    if (!chain.length) return;
    const typesPkg = typesPackageName(pkg);
    for (const m of chain) {
      if (m.name === pkg || m.deps.has(pkg) || m.deps.has(typesPkg)) return;
    }
    const amb = ambientModuleFor(specNode);
    if (amb?.declarations?.some((d) => env.relOf(d.getSourceFile().fileName) !== undefined)) return;
    undeclared.set(pkg, { pos, scope, manifest: chain[0].dir ? `${chain[0].dir}/package.json` : 'package.json' });
  };

  /** Absolute candidate paths a tsconfig `paths` alias maps a specifier to (empty if no alias matches). */
  const aliasCandidates = (spec: string): string[] => {
    const out: string[] = [];
    for (const a of env.pathAliases) {
      const m = a.re.exec(spec);
      if (!m) continue;
      const capture = m[1] ?? '';
      for (const t of a.targets) out.push(t.split('*').join(capture));
    }
    return out;
  };

  const addImport = (specNode: ts.StringLiteralLike, o: { typeOnly?: boolean; dynamic?: boolean; reexport?: boolean }, scope: EntityId) => {
    const spec = specNode.text;
    const pos = specNode.getStart(sf);
    const resolved = resolveModule(specNode);
    if (resolved) {
      const r = env.relOf(resolved.resolvedFileName);
      if (r !== undefined) {
        if (r !== rel) imports.add(r);
        addRel('imports', fileId, `file:${r}`, pos, o);
        return;
      }
    }
    const bare = isBareSpecifier(spec);
    // Workspace packages resolve to their source (file -> file), never to ext:.
    const ws = bare && !matchesPathPattern(spec) ? env.workspace.resolve(spec) : undefined;
    if (ws) {
      if (ws.kind === 'file') {
        const r = env.relOf(ws.abs);
        if (r !== undefined) {
          if (r !== rel) imports.add(r);
          addRel('imports', fileId, `file:${r}`, pos, o);
          return;
        }
      }
      if (!resolved) hasUnresolved = true;
      if (ws.kind === 'missing' && !resolved && !ambientModuleFor(specNode)) {
        const pkg = packageNameOfSpecifier(spec) as string;
        const dir = env.workspace.byName.get(pkg);
        addIssue(pos, {
          kind: 'unresolved-import',
          severity: 'error',
          message: `Cannot find module '${spec}': workspace package '${pkg}' has no such entry`,
          scope,
          target: spec,
          ...(dir ? { related: `package:${dir}` } : {}),
        });
      }
      return;
    }
    const byName = extFromSpecifierText(spec);
    if (byName) {
      addRel('imports', fileId, byName, pos, o);
      checkUndeclared(specNode, pos, scope, resolved);
      return;
    }
    if (resolved) {
      const pkg = packageNameOfNodeModulesPath(resolved.resolvedFileName);
      if (pkg) addRel('imports', fileId, extId(untypedPackageName(pkg)), pos, o);
      // Resolved to a non-model file (json, ignored dir, outside root): no relation.
      return;
    }
    // Unresolved. Only relative and tsconfig-paths specifiers can be broken links (bare third-party
    // specifiers map to ext:<pkg> by name; absolute paths are bundler-specific).
    // What follows a "?" is for the bundler: "./styles.css?url", "./work?worker".
    const file = spec.replace(/\?.*$/, '');
    let candidates: string[];
    if (!bare) {
      if (spec.startsWith('/') || spec.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(spec)) return;
      candidates = [path.resolve(path.dirname(sf.fileName), file)];
    } else {
      candidates = aliasCandidates(file);
      if (!candidates.length) return;
      // An alias onto node_modules behaves like a bare package specifier.
      if (candidates.every((c) => toPosix(c).includes('/node_modules/'))) return;
    }
    if (file !== spec) {
      const r = candidates.flatMap((c) => ['', ...PROBE_EXTS].map((e) => env.relOf(c + e))).find((found) => found !== undefined);
      if (r !== undefined) {
        if (r !== rel) imports.add(r);
        addRel('imports', fileId, `file:${r}`, pos, o);
        return;
      }
    }
    hasUnresolved = true;
    if (ambientModuleFor(specNode)) return;
    if (candidates.some((c) => somethingAnswersTo(c))) return;
    // A `paths` entry that points at nothing (output not generated yet) does not hide the workspace
    // package of that name: TypeScript, too, goes on to the installed package.
    const own = bare ? env.workspace.resolve(file) : undefined;
    if (own?.kind === 'declared') return;
    const ownRel = own?.kind === 'file' ? env.relOf(own.abs) : undefined;
    if (ownRel !== undefined) {
      if (ownRel !== rel) imports.add(ownRel);
      addRel('imports', fileId, `file:${ownRel}`, pos, o);
      return;
    }
    addIssue(pos, { kind: 'unresolved-import', severity: 'error', message: `Cannot find module '${spec}'`, scope, target: spec });
  };

  // ---- missing exports ----------------------------------------------------------------------

  /** Project ES module a specifier resolves to, when its export list can be trusted completely. */
  const exportCache = new Map<ts.Symbol, { rel: string; names: Set<string>; sf: ts.SourceFile } | null>();
  const moduleSourceFile = (modSym: ts.Symbol): ts.SourceFile | undefined => {
    const d = modSym.valueDeclaration ?? modSym.declarations?.[0];
    return d && ts.isSourceFile(d) ? d : undefined;
  };
  const trustedExports = (modSym: ts.Symbol): { rel: string; names: Set<string>; sf: ts.SourceFile } | undefined => {
    const hit = exportCache.get(modSym);
    if (hit !== undefined) return hit ?? undefined;
    let result: { rel: string; names: Set<string>; sf: ts.SourceFile } | null = null;
    const target = moduleSourceFile(modSym);
    const targetRel = target ? env.relOf(target.fileName) : undefined;
    if (target && targetRel !== undefined && !isJsFile(targetRel) && ts.isExternalModule(target) && !modSym.exports?.has(ts.escapeLeadingUnderscores('export='))) {
      // every `export * from` (transitively) must resolve to a module whose exports TS can list
      let ok = true;
      const seen = new Set<ts.SourceFile>();
      const walk = (f: ts.SourceFile) => {
        if (!ok || seen.has(f)) return;
        seen.add(f);
        for (const st of f.statements) {
          if (!ts.isExportDeclaration(st) || st.exportClause || !st.moduleSpecifier) continue;
          const s = symbolAt(st.moduleSpecifier);
          const sfx = s ? moduleSourceFile(s) : undefined;
          const r = sfx ? env.relOf(sfx.fileName) : undefined;
          if (!s || (s.exports?.has(ts.escapeLeadingUnderscores('export=')) ?? false) || (r !== undefined && isJsFile(r))) {
            ok = false;
            return;
          }
          if (sfx && r !== undefined) walk(sfx);
        }
      };
      walk(target);
      if (ok) {
        let names: Set<string> | undefined;
        try {
          names = new Set(checker.getExportsOfModule(modSym).map((s) => s.name));
        } catch {
          names = undefined;
        }
        if (names) result = { rel: targetRel, names, sf: target };
      }
    }
    exportCache.set(modSym, result);
    return result ?? undefined;
  };

  const declaresLocally = (f: ts.SourceFile, name: string): boolean => {
    for (const st of f.statements) {
      if (
        (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isEnumDeclaration(st)) &&
        st.name?.text === name
      ) {
        return true;
      }
      if (ts.isVariableStatement(st) && st.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)) return true;
    }
    return false;
  };

  const checkNamedBindings = (specNode: ts.StringLiteralLike, elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[], scope: EntityId) => {
    if (!elements.length) return;
    const modSym = symbolAt(specNode);
    if (!modSym) return;
    const t = trustedExports(modSym);
    if (!t) return;
    for (const el of elements) {
      const nameNode = el.propertyName ?? el.name;
      const name = moduleExportNameText(nameNode);
      if (name === 'default' || t.names.has(name)) continue;
      const spec = specNode.text;
      addIssue(nameNode.getStart(sf), {
        kind: 'missing-export',
        severity: 'error',
        message: declaresLocally(t.sf, name)
          ? `Module '${spec}' declares '${name}' locally, but it is not exported`
          : `Module '${spec}' has no exported member '${name}'`,
        scope,
        target: name,
        related: `file:${t.rel}`,
      });
    }
  };

  // ---- exports ------------------------------------------------------------------------------

  for (const e of pass.ownExports) addRel('exports', fileId, e.id, e.pos);

  const exportTarget = (s: ts.Symbol | undefined): EntityId | undefined => {
    const t = resolveSymbol(s);
    if (!t || t.id.startsWith('ext:')) return undefined;
    return t.id;
  };

  const handleExportDeclaration = (node: ts.ExportDeclaration, from: EntityId) => {
    if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      let typeOnly = node.isTypeOnly;
      if (!typeOnly && node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length > 0) {
        typeOnly = node.exportClause.elements.every((e) => e.isTypeOnly);
      }
      addImport(node.moduleSpecifier, { typeOnly, reexport: true }, from);
      if (node.exportClause && ts.isNamedExports(node.exportClause)) checkNamedBindings(node.moduleSpecifier, node.exportClause.elements, from);
    }
    if (!node.exportClause) {
      if (!node.moduleSpecifier) return;
      const modSym = symbolAt(node.moduleSpecifier);
      if (!modSym) return;
      let exps: ts.Symbol[] = [];
      try {
        exps = checker.getExportsOfModule(modSym);
      } catch {
        exps = [];
      }
      const pos = node.getStart(sf);
      for (const x of exps) {
        if (x.escapedName === 'default') continue;
        const to = exportTarget(x);
        if (to) addRel('exports', fileId, to, pos);
      }
      return;
    }
    if (!ts.isNamedExports(node.exportClause)) return; // export * as ns
    for (const spec of node.exportClause.elements) {
      let s: ts.Symbol | undefined;
      try {
        s = checker.getExportSpecifierLocalTargetSymbol(spec) ?? symbolAt(spec.propertyName ?? spec.name);
      } catch {
        s = undefined;
      }
      const to = exportTarget(s);
      if (to) addRel('exports', fileId, to, spec.getStart(sf));
    }
  };

  // ---- walk ---------------------------------------------------------------------------------

  const handleCallLike = (callee: ts.Expression, from: EntityId) => {
    const nameNode = rightmostName(callee);
    const t = acceptTarget(from, resolveCallee(nameNode, callee));
    if (!t || !nameNode) return;
    const pos = nameNode.getStart(sf);
    addRel('calls', from, t, pos);
    consumed.add(pos);
  };

  const handleJsxTag = (tag: ts.JsxTagNameExpression, from: EntityId) => {
    const tagStart = tag.getStart(sf);
    if (ts.isIdentifier(tag)) {
      const t0 = tag.text;
      if (/^[a-z]/.test(t0) || t0.includes('-')) {
        consumed.add(tagStart);
        return;
      }
    }
    if (tag.kind === ts.SyntaxKind.ThisKeyword || ts.isJsxNamespacedName(tag)) return;
    const nameNode = rightmostName(tag);
    collectIdentifierPositions(tag, sf, consumed);
    const t = acceptTarget(from, resolveCallee(nameNode, tag));
    if (!t || !nameNode) return;
    addRel('renders', from, t, nameNode.getStart(sf));
  };

  const handleHeritage = (clause: ts.HeritageClause, from: EntityId) => {
    const isImplements = clause.token === ts.SyntaxKind.ImplementsKeyword;
    const kind: RelationKind = isImplements ? 'implements' : 'extends';
    const typeCtx = isImplements || ts.isInterfaceDeclaration(clause.parent);
    for (const t of clause.types) {
      const expr = t.expression;
      const nameNode = rightmostName(expr);
      if (nameNode && (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr))) {
        collectIdentifierPositions(expr, sf, consumed);
        const target = acceptTarget(from, resolveCallee(nameNode, expr));
        if (target) addRel(kind, from, target, nameNode.getStart(sf));
      } else {
        visit(expr, from, typeCtx);
      }
      if (t.typeArguments) for (const ta of t.typeArguments) visit(ta, from, true);
    }
  };

  const handleIdentifier = (id: ts.Identifier | ts.PrivateIdentifier, from: EntityId, inType: boolean) => {
    const pos = id.getStart(sf);
    if (consumed.has(pos)) return;
    if (ts.isIdentifier(id) && (isExcludedIdentifier(id) || id.text === 'this')) return; // `typeof this.x`
    const t = acceptTarget(from, resolveName(id));
    if (!t) return;
    addRel('references', from, t, pos, { typeOnly: inType });
  };

  const visit = (node: ts.Node, from: EntityId, inType: boolean): void => {
    const f = pass.fromNodes.get(node);
    if (f) from = f;
    switch (node.kind) {
      case ts.SyntaxKind.ImportDeclaration: {
        const n = node as ts.ImportDeclaration;
        if (ts.isStringLiteralLike(n.moduleSpecifier)) {
          const c = n.importClause;
          let typeOnly = !!c?.isTypeOnly;
          if (!typeOnly && c && !c.name && c.namedBindings && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.length > 0) {
            typeOnly = c.namedBindings.elements.every((e) => e.isTypeOnly);
          }
          addImport(n.moduleSpecifier, { typeOnly }, from);
          if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) checkNamedBindings(n.moduleSpecifier, c.namedBindings.elements, from);
        }
        return;
      }
      case ts.SyntaxKind.ExportDeclaration:
        handleExportDeclaration(node as ts.ExportDeclaration, from);
        return;
      case ts.SyntaxKind.ExportAssignment: {
        const n = node as ts.ExportAssignment;
        if (ts.isIdentifier(n.expression)) {
          const to = exportTarget(symbolAt(n.expression));
          if (to) addRel('exports', fileId, to, n.getStart(sf));
          return;
        }
        break;
      }
      case ts.SyntaxKind.ImportEqualsDeclaration: {
        const n = node as ts.ImportEqualsDeclaration;
        if (ts.isExternalModuleReference(n.moduleReference)) {
          if (ts.isStringLiteralLike(n.moduleReference.expression)) addImport(n.moduleReference.expression, { typeOnly: n.isTypeOnly }, from);
          return;
        }
        visit(n.moduleReference, from, inType);
        return;
      }
      case ts.SyntaxKind.ImportType: {
        const n = node as ts.ImportTypeNode;
        if (ts.isLiteralTypeNode(n.argument) && ts.isStringLiteralLike(n.argument.literal)) addImport(n.argument.literal, { typeOnly: true }, from);
        if (n.qualifier) visit(n.qualifier, from, true);
        if (n.typeArguments) for (const ta of n.typeArguments) visit(ta, from, true);
        return;
      }
      case ts.SyntaxKind.CallExpression: {
        const n = node as ts.CallExpression;
        if (n.expression.kind === ts.SyntaxKind.ImportKeyword) {
          const a = n.arguments[0];
          if (a && ts.isStringLiteralLike(a)) addImport(a, { dynamic: true }, from);
          for (const arg of n.arguments) visit(arg, from, inType);
          return;
        }
        if (ts.isIdentifier(n.expression) && n.expression.text === 'require' && n.arguments.length >= 1 && ts.isStringLiteralLike(n.arguments[0])) {
          addImport(n.arguments[0], { dynamic: true }, from);
          return;
        }
        handleCallLike(n.expression, from);
        break;
      }
      case ts.SyntaxKind.NewExpression:
        handleCallLike((node as ts.NewExpression).expression, from);
        break;
      case ts.SyntaxKind.TaggedTemplateExpression:
        handleCallLike((node as ts.TaggedTemplateExpression).tag, from);
        break;
      case ts.SyntaxKind.JsxOpeningElement:
      case ts.SyntaxKind.JsxSelfClosingElement: {
        const n = node as ts.JsxOpeningElement | ts.JsxSelfClosingElement;
        handleJsxTag(n.tagName, from);
        if (n.typeArguments) for (const ta of n.typeArguments) visit(ta, from, true);
        visit(n.attributes, from, inType);
        return;
      }
      case ts.SyntaxKind.JsxClosingElement:
        return;
      case ts.SyntaxKind.JsxAttribute: {
        const n = node as ts.JsxAttribute;
        if (n.initializer) visit(n.initializer, from, inType);
        return;
      }
      case ts.SyntaxKind.HeritageClause:
        handleHeritage(node as ts.HeritageClause, from);
        return;
      case ts.SyntaxKind.ShorthandPropertyAssignment: {
        const n = node as ts.ShorthandPropertyAssignment;
        let s: ts.Symbol | undefined;
        try {
          s = checker.getShorthandAssignmentValueSymbol(n);
        } catch {
          s = undefined;
        }
        const t = acceptTarget(from, resolveSymbol(s));
        if (t) addRel('references', from, t, n.name.getStart(sf), { typeOnly: inType });
        if (n.objectAssignmentInitializer) visit(n.objectAssignmentInitializer, from, inType);
        return;
      }
      case ts.SyntaxKind.Identifier:
      case ts.SyntaxKind.PrivateIdentifier:
        handleIdentifier(node as ts.Identifier, from, inType);
        return;
      case ts.SyntaxKind.MetaProperty:
        return;
      default:
        break;
    }
    const childType = inType || (ts.isTypeNode(node) && node.kind !== ts.SyntaxKind.ExpressionWithTypeArguments);
    ts.forEachChild(node, (c) => visit(c, from, childType));
  };

  for (const st of sf.statements) visit(st, fileId, false);

  // ---- finalize -----------------------------------------------------------------------------

  for (const pkg of Array.from(undeclared.keys()).sort(compareStrings)) {
    const u = undeclared.get(pkg)!;
    const where = u.manifest === 'package.json' ? 'package.json' : `${u.manifest} or a parent package.json`;
    addIssue(u.pos, {
      kind: 'undeclared-dependency',
      severity: 'warn',
      message: `Package '${pkg}' is imported but not declared in ${where}`,
      scope: u.scope,
      target: pkg,
      related: extId(pkg),
    });
  }

  const relations: Relation[] = [];
  for (const r of acc.values()) {
    if (!ownIds.has(r.from)) continue;
    const sites = Array.from(r.sites.values());
    const evidence = sites.map((s) => s.ev).sort(compareEvidence);
    // dedupe by (file, line, col)
    const deduped: Evidence[] = [];
    for (const ev of evidence) {
      const last = deduped[deduped.length - 1];
      if (last && last.line === ev.line && last.col === ev.col) continue;
      deduped.push(ev);
    }
    const attrs: { typeOnly?: boolean; dynamic?: boolean; reexport?: boolean } = {};
    if ((r.kind === 'imports' || r.kind === 'references') && sites.every((s) => s.typeOnly)) attrs.typeOnly = true;
    if (r.kind === 'imports' && r.dynamic) attrs.dynamic = true;
    if (r.kind === 'imports' && r.reexport) attrs.reexport = true;
    relations.push({
      id: relationId(r.kind, r.from, r.to),
      kind: r.kind,
      from: r.from,
      to: r.to,
      evidence: deduped,
      ...(Object.keys(attrs).length ? { attrs } : {}),
    });
  }
  relations.sort((a, b) => compareStrings(a.id, b.id));
  diagnostics.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || compareStrings(a.message, b.message));

  return { relations, diagnostics, issues: finalizeIssues(issues), imports: Array.from(imports).sort(compareStrings), hasUnresolved };
}

// ---------------------------------------------------------------------------------------------
// Pass 3 (typecheck on): semantic diagnostics -> issues
// ---------------------------------------------------------------------------------------------

/** Deepest node whose token span covers [start, end). */
function coveringNode(sf: ts.SourceFile, start: number, end: number): ts.Node {
  let cur: ts.Node = sf;
  for (;;) {
    const next: ts.Node | undefined = ts.forEachChild(cur, (c) => (c.getStart(sf) <= start && end <= c.end && c.end > c.pos ? c : undefined));
    if (!next) return cur;
    cur = next;
  }
}

type CallLike = ts.CallExpression | ts.NewExpression | ts.TaggedTemplateExpression | ts.Decorator;

function calleeOf(c: CallLike): ts.Expression {
  if (ts.isTaggedTemplateExpression(c)) return c.tag;
  if (ts.isDecorator(c)) return ts.isCallExpression(c.expression) ? c.expression.expression : c.expression;
  return c.expression;
}

/** The call a call-mismatch diagnostic is about: the node is the call, its callee, or one of its arguments. */
function enclosingCall(n: ts.Node): CallLike | undefined {
  if (ts.isCallExpression(n) || ts.isNewExpression(n) || ts.isTaggedTemplateExpression(n) || ts.isDecorator(n)) return n;
  let cur: ts.Node = n;
  while (cur.parent && !ts.isSourceFile(cur.parent)) {
    const p: ts.Node = cur.parent;
    if (ts.isCallExpression(p) || ts.isNewExpression(p)) {
      if (p.expression === cur || (p.arguments ?? []).some((a) => a === cur)) return p;
    } else if (ts.isTaggedTemplateExpression(p)) {
      if (p.tag === cur || p.template === cur) return p;
    } else if (ts.isDecorator(p)) {
      return p;
    }
    if (ts.isBlock(p) || ts.isFunctionLike(p) || ts.isClassLike(p)) return undefined;
    cur = p;
  }
  return undefined;
}

function shortText(n: ts.Node, sf: ts.SourceFile): string {
  return truncate(collapseWhitespace(sf.text.slice(n.getStart(sf), n.end)), 160);
}

/**
 * Typecheck issues of one project file: `program.getSemanticDiagnostics(sf)` filtered to the issue codes,
 * scope = innermost model entity (same attribution as relation `from`).
 */
export function collectTypecheckIssues(sf: ts.SourceFile, pass: SymbolPass, env: ExtractEnv): Issue[] {
  let diags: readonly ts.Diagnostic[];
  try {
    diags = env.program.getSemanticDiagnostics(sf);
  } catch {
    return [];
  }
  const relevant = diags.filter((d) => TYPECHECK_CODES.has(d.code) && d.start !== undefined && (!d.file || d.file === sf));
  if (!relevant.length) return [];
  const { checker } = env;
  const res = makeResolver(env, sf);
  const lines = new LineIndex(sf.text);
  const out: Issue[] = [];

  const scopeOf = (n: ts.Node): EntityId => {
    for (let cur: ts.Node | undefined = n; cur; cur = cur.parent) {
      const id = pass.fromNodes.get(cur);
      if (id) return id;
    }
    return pass.file.id;
  };

  const relatedOfType = (expr: ts.Node): EntityId | undefined => {
    let t: ts.Type | undefined;
    try {
      t = checker.getTypeAtLocation(expr);
    } catch {
      t = undefined;
    }
    const sym = t ? t.aliasSymbol ?? t.getSymbol() : undefined;
    if (!sym) return undefined;
    for (const d of sym.declarations ?? []) {
      if (ts.isSourceFile(d)) {
        const r = env.relOf(d.fileName);
        if (r !== undefined) return `file:${r}`;
      }
    }
    return res.resolveSymbol(sym)?.id;
  };

  for (const d of relevant) {
    const m = TYPECHECK_CODES.get(d.code)!;
    const start = d.start as number;
    const end = start + (d.length ?? 0);
    const node = coveringNode(sf, start, end);
    const spanText = truncate(collapseWhitespace(sf.text.slice(start, end)), 160);
    let target = spanText;
    let related: EntityId | undefined;
    if (m.kind === 'missing-member') {
      const p = node.parent;
      if ((ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && p && ts.isPropertyAccessExpression(p) && p.name === node) {
        target = `${shortText(p.expression, sf)}.${node.text}`;
        related = relatedOfType(p.expression);
      } else if (ts.isIdentifier(node) && p && ts.isQualifiedName(p) && p.right === node) {
        target = `${shortText(p.left, sf)}.${node.text}`;
        related = res.resolveSymbol(res.symbolAt(rightmostName(p.left) ?? p.left))?.id;
      }
    } else if (m.kind === 'call-mismatch') {
      const call = enclosingCall(node);
      if (call) {
        const callee = calleeOf(call);
        target = shortText(callee, sf);
        related = res.resolveCallee(rightmostName(callee), callee)?.id;
      }
    }
    const head = ts.flattenDiagnosticMessageText(d.messageText, '\n').split('\n')[0].trim();
    out.push(
      issueDraft(pass.rel, lines, start, {
        kind: m.kind,
        severity: m.severity,
        message: truncate(env.stripRoot(head), 300),
        scope: scopeOf(node),
        target: target || spanText || '?',
        ...(related !== undefined ? { related } : {}),
        code: d.code,
        source: 'typecheck',
      }),
    );
  }
  return finalizeIssues(out);
}

export interface PathAlias {
  /** Matches the specifier; group 1 = the `*` capture (if any). */
  re: RegExp;
  /** Absolute POSIX substitution paths (may contain `*`). */
  targets: string[];
}

/**
 * tsconfig `paths` aliases ("@/*" -> /^@\/(.*)$/ with absolute targets). The catch-all "*" pattern is
 * skipped: it maps every bare specifier and would make third-party packages look like aliases.
 */
export function pathAliasesOf(options: ts.CompilerOptions): PathAlias[] {
  const out: PathAlias[] = [];
  const o = options as { pathsBasePath?: string; configFilePath?: string };
  const base = options.baseUrl ?? o.pathsBasePath ?? (o.configFilePath ? path.dirname(o.configFilePath) : undefined);
  for (const [key, subs] of Object.entries(options.paths ?? {})) {
    if (key === '*') continue;
    const star = key.indexOf('*');
    const esc = (s: string) => s.replace(/[.+?^${}()|[\]\\*]/g, '\\$&');
    const re = star < 0 ? new RegExp('^' + esc(key) + '$') : new RegExp('^' + esc(key.slice(0, star)) + '(.*)' + esc(key.slice(star + 1)) + '$');
    const targets = (Array.isArray(subs) ? subs : [])
      .filter((s): s is string => typeof s === 'string')
      .map((s) => toPosix(base ? path.resolve(base, s) : s));
    out.push({ re, targets });
  }
  return out;
}

/** Regexes for tsconfig `paths` keys ("@/*" -> /^@\/(.*)$/). */
export function pathPatternsOf(options: ts.CompilerOptions): RegExp[] {
  return pathAliasesOf(options).map((a) => a.re);
}
