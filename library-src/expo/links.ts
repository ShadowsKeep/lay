/**
 * The other way round: what sends people into the app. Addresses with the app's own scheme written in
 * the back end (or in other packages), and the files that tie a web domain to the app.
 */
import type ts from 'typescript';
import { matchEndpoints } from '../../src/system/packs/http/match.js';
import { isGenerated, isTestFile } from '../../src/system/packs/http/sources.js';
import type { PackContext, PackEmitter, ParsedNode, SystemNode, SystemSnapshot } from '../../src/system/types.js';

export interface Target {
  /** The app's node id and package folder. */
  id: string;
  dir: string;
  schemes: string[];
  bundleIdentifier?: string;
  androidPackage?: string;
}

interface Written {
  file: string;
  line: number;
  col: number;
  /** The whole string; run-time values are "*". */
  text: string;
}

const PHP_DEFAULT = new Set(['config', 'env']);

/** PHP: quoted strings and "." chains, where an expression that falls back to the scheme stands for it. */
function phpStrings(ctx: PackContext, rel: string, schemes: ReadonlySet<string>): Written[] {
  const tree = ctx.parse(rel, 'php');
  if (!tree) return [];
  const out: Written[] = [];
  const kids = (node: ParsedNode) => node.namedChildren.filter((c) => c.type !== 'comment');
  const literal = (node: ParsedNode): string | undefined => {
    if (node.type !== 'string' && node.type !== 'encapsed_string') return undefined;
    return kids(node)
      .map((part) => (part.type === 'string_content' || part.type === 'escape_sequence' ? part.text : '*'))
      .join('');
  };
  /**
   * An expression whose written fallback is a scheme of the app: `config('k', 'x')`, `env('K', 'x')`,
   * `$v ?: 'x'`, `$ok ? $v : 'x'`, `$v ?? 'x'`.
   */
  const scheme = (node: ParsedNode): string | undefined => {
    const written = literal(node);
    if (written !== undefined) return schemes.has(written) ? written : undefined;
    const either = (...names: string[]) => {
      for (const name of names) {
        const part = node.childForFieldName(name);
        const found = part && scheme(part);
        if (found) return found;
      }
      return undefined;
    };
    if (node.type === 'parenthesized_expression') return kids(node)[0] && scheme(kids(node)[0]);
    if (node.type === 'conditional_expression') return either('body', 'alternative');
    if (node.type === 'binary_expression') return node.childForFieldName('operator')?.text === '??' ? either('right') : undefined;
    if (node.type !== 'function_call_expression' || !PHP_DEFAULT.has(node.childForFieldName('function')?.text ?? '')) return undefined;
    const args = node.childForFieldName('arguments');
    const fallback = args ? kids(args)[1] : undefined;
    return fallback ? scheme(kids(fallback)[0] ?? fallback) : undefined;
  };
  const dot = (node: ParsedNode) => node.type === 'binary_expression' && node.childForFieldName('operator')?.text === '.';
  const text = (node: ParsedNode): string => {
    if (dot(node)) return text(node.childForFieldName('left')!) + text(node.childForFieldName('right')!);
    return literal(node) ?? scheme(node) ?? '*';
  };
  const visit = (node: ParsedNode): void => {
    if (dot(node) || node.type === 'string' || node.type === 'encapsed_string') {
      out.push({ file: rel, line: node.startPosition.row + 1, col: node.startPosition.column + 1, text: text(node) });
      return;
    }
    for (const c of node.namedChildren) visit(c);
  };
  visit(tree.rootNode);
  return out;
}

/** JS and TS: strings, templates and "+" chains. */
function jsStrings(ctx: PackContext, rel: string): Written[] {
  const api = ctx.ts;
  const sf = ctx.ast(rel);
  if (!sf) return [];
  const out: Written[] = [];
  const plus = (node: ts.Node): node is ts.BinaryExpression => api.isBinaryExpression(node) && node.operatorToken.kind === api.SyntaxKind.PlusToken;
  const text = (node: ts.Expression): string => {
    if (plus(node)) return text(node.left) + text(node.right);
    if (api.isStringLiteralLike(node)) return node.text;
    if (api.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `*${span.literal.text}`).join('');
    return '*';
  };
  const visit = (node: ts.Node): void => {
    if (plus(node) || api.isStringLiteralLike(node) || api.isTemplateExpression(node)) {
      const { line, col } = ctx.evidenceAt(sf, node);
      out.push({ file: rel, line, col, text: text(node as ts.Expression) });
      return;
    }
    api.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const under = (file: string, dir: string): boolean => dir === '' || file.startsWith(`${dir}/`);

/** The screen with this path, else the app. */
function destination(system: SystemSnapshot, app: Target, path: string): string {
  if (path === '/') return app.id;
  const inApp = (node: SystemNode): boolean => {
    const seen = new Set<string>();
    for (let at: SystemNode | undefined = node; at && !seen.has(at.id); at = at.parent ? system.node(at.parent) : undefined) {
      if (at.id === app.id) return true;
      seen.add(at.id);
    }
    return false;
  };
  const screens = system.nodes.flatMap((n) => {
    const route = n.kind === 'screen' && inApp(n) ? n.attrs?.route : undefined;
    return typeof route === 'string' ? [{ nodeId: n.id, method: '*', path: route }] : [];
  });
  const { matches } = matchEndpoints(screens, path, undefined);
  return matches.length === 1 ? matches[0].endpoint.nodeId : app.id;
}

/** `scheme://path` written outside the app. A scheme two apps claim names neither. */
function schemeLinks(ctx: PackContext, emit: PackEmitter, system: SystemSnapshot, apps: readonly Target[]): void {
  const owners = new Map<string, Target | null>();
  for (const app of apps) {
    for (const scheme of app.schemes) {
      if (/^(https?|wss?|file|mailto|tel)$/i.test(scheme)) continue;
      owners.set(scheme, owners.has(scheme) && owners.get(scheme) !== app ? null : app);
    }
  }
  const schemes = [...owners].flatMap(([scheme, app]) => (app ? [scheme] : []));
  if (!schemes.length) return;
  const known = new Set(schemes);
  const mentions = (rel: string) => {
    const source = ctx.readText(rel) ?? '';
    return source.includes('://') && schemes.some((scheme) => source.includes(scheme));
  };
  const php = ctx.glob('**/*.php').filter((rel) => !/(^|\/)vendor\//.test(rel) && mentions(rel));
  const js = ctx.sourceFiles.filter((rel) => !isGenerated(ctx, rel) && !isTestFile(rel) && mentions(rel));
  const strings = [...php.flatMap((rel) => phpStrings(ctx, rel, known)), ...js.flatMap((rel) => jsStrings(ctx, rel))];

  for (const found of strings) {
    for (const scheme of schemes) {
      if (!found.text.startsWith(`${scheme}://`)) continue;
      const app = owners.get(scheme)!;
      // inside its own package an app navigates by itself
      if (!found.file.endsWith('.php') && (ctx.packageFor(found.file)?.dir ?? '') === app.dir) continue;
      const path = `/${found.text.slice(scheme.length + 3).split(/[?#\s]/)[0]}`.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1');
      link(ctx, emit, system, found, destination(system, app, path));
    }
  }
}

function link(ctx: PackContext, emit: PackEmitter, system: SystemSnapshot, at: Written, to: string, attrs?: Record<string, string | string[]>): void {
  const site = ctx.evidenceAtLine(at.file, at.line, at.col);
  const from = system.nodes.find((n) => n.pack === 'php' && n.file === at.file && n.kind !== 'endpoint')?.id;
  const rest = { kind: 'navigates' as const, to, confidence: 'inferred' as const, evidence: [site], ...(attrs ? { attrs } : {}) };
  if (from) emit.link({ ...rest, from });
  else emit.linkFromSite({ ...rest, site });
}

/** The first line naming `text`. */
function written(ctx: PackContext, rel: string, text: string): Written {
  const at = (ctx.readText(rel) ?? '').split('\n').findIndex((line) => line.includes(text));
  return { file: rel, line: Math.max(at, 0) + 1, col: 1, text };
}

interface Association {
  applinks?: { details?: Array<{ appID?: unknown; appIDs?: unknown; paths?: unknown; components?: unknown }> };
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/** apple-app-site-association and assetlinks.json that name this app. */
function domainLinks(ctx: PackContext, emit: PackEmitter, system: SystemSnapshot, apps: readonly Target[]): void {
  for (const app of apps) {
    // the app's own web export serving its own file says nothing new
    const own = app.dir ? `${app.dir}/public/` : 'public/';
    const files = (name: string) => ctx.glob(`**/${name}`).filter((rel) => !(under(rel, app.dir) && rel.startsWith(own)));

    const bundle = app.bundleIdentifier;
    for (const rel of bundle ? files('apple-app-site-association') : []) {
      const details = ctx.readJson<Association>(rel)?.applinks?.details;
      const names = (id: unknown) => typeof id === 'string' && id.replace(/^[A-Z0-9]+\./, '') === bundle;
      const mine = (Array.isArray(details) ? details : []).filter((d) => names(d?.appID) || strings(d?.appIDs).some(names));
      if (!mine.length) continue;
      const paths = mine.flatMap((d) => [
        ...strings(d.paths),
        ...(Array.isArray(d.components) ? d.components : []).flatMap((c: { '/'?: unknown; exclude?: unknown }) => (typeof c?.['/'] === 'string' && !c.exclude ? [c['/']] : [])),
      ]);
      link(ctx, emit, system, written(ctx, rel, bundle!), app.id, paths.length ? { paths: [...new Set(paths)] } : undefined);
    }

    const pkg = app.androidPackage;
    for (const rel of pkg ? files('assetlinks.json') : []) {
      const statements = ctx.readJson<Array<{ target?: { package_name?: unknown } }>>(rel);
      if (Array.isArray(statements) && statements.some((s) => s?.target?.package_name === pkg)) link(ctx, emit, system, written(ctx, rel, pkg!), app.id);
    }
  }
}

export function linkIntoApps(ctx: PackContext, emit: PackEmitter, system: SystemSnapshot, apps: readonly Target[]): void {
  schemeLinks(ctx, emit, system, apps);
  domainLinks(ctx, emit, system, apps);
}
