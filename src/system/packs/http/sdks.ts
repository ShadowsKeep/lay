/**
 * Third-party SDKs imported by a file, with the places that build their clients. A type-only import
 * is not a runtime dependency and says nothing.
 */
import type ts from 'typescript';
import { SERVICES, type Service, serviceFor } from '../../runtime/services.js';
import type { FileScope, Sources } from './sources.js';

export interface SdkUse {
  service: Service;
  package: string;
  /** Client construction sites, or else the import sites. */
  sites: ts.Node[];
}

const packageNameOf = (spec: string): string => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');

/** By package only: an npm package that happens to be called "zoom" is not the Zoom API. */
export function serviceForPackage(spec: string): Service | undefined {
  const pkg = packageNameOf(spec);
  if (/^@aws-sdk\/client-[a-z0-9-]+$/.test(pkg)) return serviceFor(pkg);
  return SERVICES.find((s) =>
    s.packages?.some((p) => {
      if (p === pkg || p === spec) return true;
      if (p.endsWith('/*')) return spec.startsWith(p.slice(0, -1));
      return p.endsWith('*') && pkg.startsWith(p.slice(0, -1));
    }),
  );
}

export const SDK_HINT =
  /['"](?:stripe|@stripe\/|resend|@sendgrid\/|twilio|@slack\/|googleapis|@googleapis\/|google-auth-library|openai|@anthropic-ai\/|@supabase\/|firebase|@aws-sdk\/client-|@sentry\/|sentry-expo|posthog-|@intercom\/|intercom-client|shopify-|@shopify\/|mailchimp|@mailchimp\/|@octokit\/|octokit|@notionhq\/|@linear\/|postmark|mailgun|@hubspot\/|@segment\/|analytics-node|cloudflare|discord\.js|docusign-esign|expo-server-sdk|shippo)/;

/** Imported names that only appear inside types are erased by the compiler: no runtime use. */
function usedAsValue(sources: Sources, file: FileScope, names: ReadonlySet<string>): boolean {
  const { ts } = sources;
  let used = false;
  const visit = (node: ts.Node) => {
    if (used || ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) || ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      // `class X extends Sdk` keeps the value even though the clause parses as a type node
      if (ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent) && node.parent.token === ts.SyntaxKind.ExtendsKeyword) visit(node.expression);
      return;
    }
    if (ts.isIdentifier(node) && names.has(node.text)) used = true;
    else ts.forEachChild(node, visit);
  };
  ts.forEachChild(file.sf, visit);
  return used;
}

/** The identifier a call or `new` starts from: "google" in new google.auth.JWT(). */
function rootOf(sources: Sources, expr: ts.Expression): { id: ts.Identifier; path: string[] } | undefined {
  const { ts } = sources;
  const path: string[] = [];
  let e = sources.unwrap(expr);
  while (ts.isPropertyAccessExpression(e)) {
    path.unshift(e.name.text);
    e = sources.unwrap(e.expression);
  }
  return ts.isIdentifier(e) ? { id: e, path } : undefined;
}

const FACTORY = /^(create|init|initialize|load)([A-Z_]|$)/;

export function findSdkUses(sources: Sources, file: FileScope): SdkUse[] {
  const { ts } = sources;
  const uses = new Map<string, { service: Service; package: string; imports: ts.Node[]; constructions: ts.Node[] }>();
  const use = (spec: string, service: Service) => {
    const pkg = packageNameOf(spec);
    const key = `${service.slug} ${pkg}`;
    let u = uses.get(key);
    if (!u) uses.set(key, (u = { service, package: pkg, imports: [], constructions: [] }));
    return u;
  };

  for (const st of file.sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteralLike(st.moduleSpecifier)) continue;
    const spec = st.moduleSpecifier.text;
    const service = serviceForPackage(spec);
    if (!service) continue;
    const clause = st.importClause;
    if (clause) {
      // isTypeOnly is deprecated in TS 6 in favour of phaseModifier; both mean `import type`
      if ((clause as { phaseModifier?: ts.SyntaxKind }).phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
      const names = new Set<string>();
      if (clause.name) names.add(clause.name.text);
      const named = clause.namedBindings;
      if (named && ts.isNamespaceImport(named)) names.add(named.name.text);
      if (named && ts.isNamedImports(named)) for (const el of named.elements) if (!el.isTypeOnly) names.add(el.name.text);
      if (!names.size || !usedAsValue(sources, file, names)) continue;
    }
    use(spec, service).imports.push(st);
  }

  sources.ctx.walk(file.sf, (node) => {
    if (ts.isCallExpression(node)) {
      const spec = sources.requiredSpec(node);
      // `await import('x')` is seen as the await and as the call; requiredSpec strips await
      const service = spec === undefined ? undefined : serviceForPackage(spec);
      if (spec !== undefined && service) {
        use(spec, service).imports.push(node);
        return;
      }
    }
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
    const callee = sources.unwrap(node.expression);
    // require('stripe')(key)
    const required = sources.requiredSpec(callee);
    const direct = required === undefined ? undefined : serviceForPackage(required);
    if (required !== undefined && direct) {
      use(required, direct).constructions.push(node);
      return;
    }
    const root = rootOf(sources, callee);
    if (!root) return;
    const decl = sources.resolve(file, root.id);
    if (decl?.kind !== 'import') return;
    const service = serviceForPackage(decl.spec);
    if (!service) return;
    const last = root.path[root.path.length - 1];
    const whole = decl.imported === 'default' || decl.imported === '*';
    const constructs = ts.isNewExpression(node)
      ? true
      : last === undefined
        ? whole || FACTORY.test(decl.imported)
        : FACTORY.test(last) || decl.imported === 'google';
    if (constructs) use(decl.spec, service).constructions.push(node);
  });

  return Array.from(uses.values())
    .sort((a, b) => (a.service.slug + a.package < b.service.slug + b.package ? -1 : 1))
    .map((u) => ({ service: u.service, package: u.package, sites: u.constructions.length ? u.constructions : u.imports }));
}
