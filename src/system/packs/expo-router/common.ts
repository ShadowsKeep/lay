/** Helpers the UI-routing packs share: which packages are apps, which files are theirs, anchors, emitting. */
import ts from 'typescript';
import { compareStrings } from '../../../model/types.js';
import type { EntityId, Evidence, IssueSeverity, PackContext, PackEmitter, PackageInfo } from '../../types.js';
import type { HrefValue } from './hrefs.js';
import { HOLE, isExternalHref, type RouteTable } from './routes.js';

export const join = (...parts: string[]): string => parts.filter((p) => p !== '').join('/');
export const baseName = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1);
export const dirName = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
export const under = (rel: string, dir: string): boolean => dir === '' || rel === dir || rel.startsWith(dir + '/');

export const isTestFile = (rel: string): boolean => /(^|\/)(__tests__|__mocks__|__fixtures__|e2e)\//.test(rel) || /\.(test|spec|stories)\.[^/]+$/.test(rel);

export interface App {
  pkg: PackageInfo;
  dir: string;
  /** Put before id keys: "" for the root package, else "<dir>:". */
  keyPrefix: string;
}

/** Packages that declare the dependency (test fixtures excluded). */
export function appsWith(ctx: PackContext, dependency: string): App[] {
  return ctx.packages
    .filter((p) => p.deps.includes(dependency) && !/(^|\/)(__tests__|__fixtures__|fixtures)(\/|$)/.test(p.dir))
    .map((pkg) => ({ pkg, dir: pkg.dir, keyPrefix: pkg.dir ? `${pkg.dir}:` : '' }))
    .sort((a, b) => compareStrings(a.dir, b.dir));
}

/** Files of one app: under its folder, not inside a nested app of the same framework, not tests. */
export function appFiles(files: readonly string[], app: App, all: readonly App[]): string[] {
  const nested = all.filter((o) => o !== app && o.dir !== app.dir && under(o.dir, app.dir)).map((o) => o.dir);
  return files.filter((f) => under(f, app.dir) && !nested.some((d) => under(f, d)) && !isTestFile(app.dir ? f.slice(app.dir.length + 1) : f));
}

const entityIds = new WeakMap<object, Set<string>>();

export function hasEntity(ctx: PackContext, id: string): boolean {
  let set = entityIds.get(ctx.model);
  if (!set) entityIds.set(ctx.model, (set = new Set(ctx.model.entities.map((e) => e.id))));
  return set.has(id);
}

export function fileEntity(ctx: PackContext, rel: string): EntityId | undefined {
  return hasEntity(ctx, `file:${rel}`) ? `file:${rel}` : undefined;
}

/**
 * The code entity an app's system node anchors: the same one the runtime's fallback owner would use, so
 * code outside route files (components, lib) belongs to the app.
 */
export function packageAnchor(ctx: PackContext, dir: string): EntityId | undefined {
  const wanted = dir === '' ? ['project:.'] : [`package:${dir}`, `chunk:${dir}`];
  return wanted.find((id) => hasEntity(ctx, id));
}

/** package.json name, or the folder name. */
export function appName(ctx: PackContext, app: App): string {
  return app.pkg.name ?? (app.dir ? baseName(app.dir) : ctx.rootName);
}

export function issueAt(emit: PackEmitter, site: Evidence, kind: string, severity: IssueSeverity, target: string, message: string, node?: string): void {
  emit.issue({ kind, severity, message, target, file: site.file, line: site.line, col: site.col, text: site.text, ...(node ? { node } : {}) });
}

export const printable = (href: string): string => href.split(HOLE).join('${…}');

export interface NavigateOptions {
  site: Evidence;
  /** What did the navigating, for the message: "router.push", "<a href>". */
  via: string;
  values: readonly HrefValue[];
  table: RouteTable;
  severity: IssueSeverity;
  /** Explicit source node; without it the owner of the site is used. */
  from?: string;
  /** Route groups of the calling file. */
  fromGroups?: readonly string[];
  /** Directory relative hrefs resolve against. Matches are inferred; misses are never reported. */
  relativeTo?: string;
  /** The attribute may not be a link at all: match as inferred, never report. */
  weak?: boolean;
  /** Match as usual, never report: the app has redirects lay cannot see. */
  quiet?: boolean;
}

function joinRelative(base: string, href: string): string {
  const parts = base.split('/').filter(Boolean);
  const [path, query = ''] = href.split(/(?=[?#])/, 2);
  for (const seg of path.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  return '/' + parts.join('/') + query;
}

/** Turn one navigation site into `navigates` links, or an unknown-route issue. */
export function navigate(emit: PackEmitter, opts: NavigateOptions): void {
  const { site, table, from } = opts;
  for (const v of opts.values) {
    let href = v.href;
    let relative = false;
    if (!href.startsWith('/')) {
      if (opts.relativeTo === undefined || isExternalHref(href) || !/^\.\.?(\/|$)/.test(href)) continue;
      href = joinRelative(opts.relativeTo, href);
      relative = true;
    }
    const found = table.resolve(href, v.template, opts.fromGroups);
    if (found.kind === 'match') {
      const confidence = found.inferred || relative || v.partial || opts.weak ? 'inferred' : 'declared';
      for (const to of found.ids) {
        if (from) emit.link({ kind: 'navigates', from, to, evidence: [site], confidence });
        else emit.linkFromSite({ kind: 'navigates', to, site, evidence: [site], confidence });
      }
    } else if (found.kind === 'unknown' && !relative && !opts.weak && !opts.quiet) {
      issueAt(emit, site, 'unknown-route', opts.severity, found.target, `${opts.via} to "${printable(v.shown ?? v.href)}" matches no route`, from);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------------------------

export const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

export interface Exported {
  name: string;
  node: ts.Node;
}

/** Value names a module exports (declarations and export lists), in source order. */
export function exportedNames(sf: ts.SourceFile): Exported[] {
  const out: Exported[] = [];
  for (const st of sf.statements) {
    if (ts.isExportDeclaration(st)) {
      if (st.isTypeOnly || !st.exportClause || !ts.isNamedExports(st.exportClause)) continue;
      for (const el of st.exportClause.elements) if (!el.isTypeOnly) out.push({ name: el.name.text, node: el });
      continue;
    }
    if (!ts.canHaveModifiers(st) || !ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isFunctionDeclaration(st) && st.name) out.push({ name: st.name.text, node: st });
    else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) out.push({ name: d.name.text, node: d });
        else for (const el of d.name.elements) if (!ts.isOmittedExpression(el) && ts.isIdentifier(el.name)) out.push({ name: el.name.text, node: el });
      }
    }
  }
  return out;
}

export interface EndpointSpec {
  pack: string;
  app: App;
  file: string;
  /** Route with [params]. */
  route: string;
  /** Where it is served (route plus base path). */
  servedPath: string;
  /** "GET", ... or "*" for any method. */
  handlers: Array<{ method: string; node?: ts.Node }>;
  parent?: string;
}

/** One endpoint node per method, registered for HTTP matching; returns their ids. */
export function emitEndpoints(ctx: PackContext, emit: PackEmitter, spec: EndpointSpec): string[] {
  const sf = ctx.ast(spec.file);
  return spec.handlers.map(({ method, node }) => {
    const line = sf && node ? ctx.evidenceAt(sf, node).line : 1;
    const symbol = node ? ctx.entityAt(spec.file, line) : undefined;
    const id = emit.node({
      id: `${spec.pack}:endpoint:${spec.app.keyPrefix}${method} ${spec.route}`,
      kind: 'endpoint',
      name: `${method} ${spec.route}`,
      file: spec.file,
      line,
      entity: symbol?.startsWith(`sym:${spec.file}#`) ? symbol : fileEntity(ctx, spec.file),
      parent: spec.parent,
      attrs: { method, path: spec.route, servedPath: spec.servedPath },
    });
    emit.endpoint({ nodeId: id, method, path: spec.servedPath });
    return id;
  });
}

/** Line of the default export (what a screen "is"), else 1. */
export function defaultExportLine(ctx: PackContext, file: string): number {
  const sf = ctx.ast(file);
  if (!sf) return 1;
  for (const st of sf.statements) {
    const isDefault = ts.isExportAssignment(st)
      ? !st.isExportEquals
      : ts.canHaveModifiers(st) && !!ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    const reexport = ts.isExportDeclaration(st) && !!st.exportClause && ts.isNamedExports(st.exportClause) && st.exportClause.elements.some((e) => e.name.text === 'default');
    if (isDefault || reexport) return ctx.evidenceAt(sf, st).line;
  }
  return 1;
}
