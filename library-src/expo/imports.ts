/** What a call or a tag refers to, told by the file's imports: the names alone say nothing. */
import type ts from 'typescript';
import type { PackContext } from '../../src/system/types.js';

export interface Ref {
  module: string;
  /** Export name; "Linking.openURL" for a member of react-native's Linking. */
  name: string;
}

export function refs(ctx: PackContext, sf: ts.SourceFile): (expr: ts.Node) => Ref | undefined {
  const { ts } = ctx;
  const bound = new Map<string, Ref>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause || !ts.isStringLiteralLike(st.moduleSpecifier)) continue;
    const module = st.moduleSpecifier.text;
    if (st.importClause.name) bound.set(st.importClause.name.text, { module, name: 'default' });
    const named = st.importClause.namedBindings;
    if (named && ts.isNamespaceImport(named)) bound.set(named.name.text, { module, name: '*' });
    else if (named) for (const el of named.elements) bound.set(el.name.text, { module, name: (el.propertyName ?? el.name).text });
  }
  return (expr) => {
    if (ts.isIdentifier(expr)) return bound.get(expr.text);
    if (!ts.isPropertyAccessExpression(expr) || !ts.isIdentifier(expr.expression)) return undefined;
    const base = bound.get(expr.expression.text);
    if (!base) return undefined;
    if (base.name === '*' || base.name === 'default') return { module: base.module, name: expr.name.text };
    return { module: base.module, name: `${base.name}.${expr.name.text}` };
  };
}
