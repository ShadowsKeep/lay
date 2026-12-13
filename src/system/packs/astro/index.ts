/**
 * Astro pack: one "system" node per site, "screen" nodes for src/pages (and Starlight content),
 * "endpoint" nodes for endpoint files, "layout" and "component" nodes joined by "renders" links,
 * "navigates" links from <a href>, markdown links and redirects, "object" nodes for content
 * collections with "reads" links from getCollection()/getEntry().
 *
 * Unknown internal links are astro/unknown-route (warn): content pages often sit behind rewrites or
 * integration routes this pack cannot see. An unknown collection is astro/unknown-collection (error).
 *
 * Not seen: relative links in markdown, <script> blocks, data-driven hrefs.
 */
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import { compareStrings } from '../../../model/types.js';
import { constInitializerOf } from '../../runtime/context.js';
import { LineTable, makeEvidence } from '../../runtime/util.js';
import { definePack, type Evidence, type PackContext, type PackEmitter } from '../../types.js';
import {
  type App,
  HTTP_METHODS,
  appName,
  appsWith,
  baseName,
  dirName,
  emitEndpoints,
  exportedNames,
  fileEntity,
  hasEntity,
  isTestFile,
  issueAt,
  join,
  navigate,
  packageAnchor,
  under,
} from '../expo-router/common.js';
import { type HrefValue, hrefValues, importBindings, localBinding, unwrap } from '../expo-router/hrefs.js';
import { RouteTable, type Segment, hrefSegments, isExternalHref, parseSegment, routePath, sourceSegments } from '../expo-router/routes.js';
import { type Attr, markdownLinks, maskMarkdown, scanTags, splitFrontmatter } from './markup.js';

const SCREEN_EXT = /\.(astro|md|mdx|html)$/;
const ENDPOINT_EXT = /\.(ts|js|mjs|mts)$/;
const COMPONENT_EXT = /\.(astro|mdx|tsx|jsx|vue|svelte)$/;
const DOC_EXT = /\.(md|mdx|mdoc)$/;
const IMPORT_EXTENSIONS = ['.astro', '.tsx', '.jsx', '.ts', '.js', '.vue', '.svelte', '.mdx', '.md'];

// ---------------------------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------------------------

interface Starlight {
  locales: string[];
  /** Components that replace Starlight's own. */
  overrides: Array<{ spec: string; site: Evidence }>;
  sidebar: Array<{ href: string; site: Evidence }>;
}

interface Config {
  file?: string;
  base: string;
  srcDir: string;
  publicDir: string;
  redirects: Array<[string, string]>;
  aliases: Array<[string, string]>;
  /** Module names of the integrations (and Starlight plugins) in use. */
  integrations: string[];
  starlight?: Starlight;
}

const text = (e: ts.Expression | undefined): string | undefined => {
  if (!e) return undefined;
  const u = unwrap(e);
  return ts.isStringLiteral(u) || ts.isNoSubstitutionTemplateLiteral(u) ? u.text : undefined;
};

const keyName = (p: ts.ObjectLiteralElementLike): string | undefined =>
  p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : undefined;

function properties(e: ts.Expression | undefined): Array<[string, ts.Expression, ts.ObjectLiteralElementLike]> {
  const u = e && unwrap(e);
  if (!u || !ts.isObjectLiteralExpression(u)) return [];
  return u.properties.flatMap((p): Array<[string, ts.Expression, ts.ObjectLiteralElementLike]> => {
    const name = keyName(p);
    if (name === undefined) return [];
    if (ts.isPropertyAssignment(p)) return [[name, p.initializer, p]];
    return ts.isShorthandPropertyAssignment(p) ? [[name, p.name, p]] : [];
  });
}

const property = (e: ts.Expression | undefined, name: string): ts.Expression | undefined => properties(e).find((p) => p[0] === name)?.[1];

const trimDir = (dir: string) => dir.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '');

function normalize(path: string): string {
  const out: string[] = [];
  for (const seg of path.split('/')) {
    if (seg === '..') out.pop();
    else if (seg !== '.' && seg !== '') out.push(seg);
  }
  return out.join('/');
}

/** A value in the config: an expression, or data from a JSON file it imports. */
type Value = { expr: ts.Expression } | { json: unknown; file: string } | undefined;

function evaluate(ctx: PackContext, sf: ts.SourceFile, expr: ts.Expression | undefined, depth = 0): Value {
  if (!expr || depth > 5) return undefined;
  const e = unwrap(expr);
  if (ts.isIdentifier(e)) {
    const init = constInitializerOf(sf, e);
    if (init) return evaluate(ctx, sf, init, depth + 1);
    const binding = importBindings(sf).get(e.text);
    if (!binding?.module.startsWith('.') || !binding.module.endsWith('.json')) return undefined;
    const file = normalize(join(dirName(sf.fileName), binding.module));
    const json = ctx.readJson(file);
    return json === undefined ? undefined : { json, file };
  }
  if (ts.isPropertyAccessExpression(e)) {
    const owner = evaluate(ctx, sf, e.expression, depth + 1);
    if (owner && 'json' in owner) return { json: (owner.json as Record<string, unknown> | null)?.[e.name.text], file: owner.file };
  }
  // `sidebar.sidebar || []`
  if (ts.isBinaryExpression(e)) return evaluate(ctx, sf, e.left, depth + 1);
  return { expr: e };
}

function keysOf(value: Value): string[] {
  if (!value) return [];
  if ('json' in value) return value.json && typeof value.json === 'object' ? Object.keys(value.json) : [];
  return properties(value.expr).map((p) => p[0]);
}

function sidebarLinks(ctx: PackContext, sf: ts.SourceFile, value: Value): Starlight['sidebar'] {
  if (!value) return [];
  const out: Starlight['sidebar'] = [];
  if ('json' in value) {
    const source = ctx.readText(value.file) ?? '';
    const table = new LineTable(source);
    for (const m of source.matchAll(/"link"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      const at = table.position(m.index);
      out.push({ href: m[1], site: ctx.evidenceAtLine(value.file, at.line, at.col) });
    }
    return out;
  }
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && keyName(node) === 'link') {
      const href = text(node.initializer);
      if (href !== undefined) out.push({ href, site: ctx.evidenceAt(sf, node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(value.expr);
  return out;
}

function rootObject(sf: ts.SourceFile): ts.Expression | undefined {
  for (const st of sf.statements) {
    if (!ts.isExportAssignment(st)) continue;
    let e = unwrap(st.expression);
    if (ts.isIdentifier(e)) e = constInitializerOf(sf, e) ?? e;
    if (ts.isCallExpression(e) && e.arguments.length) e = unwrap(e.arguments[0]);
    return e;
  }
  return undefined;
}

function tsconfigAliases(ctx: PackContext, app: App): Array<[string, string]> {
  type Options = { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } };
  const options = ctx.readJson<Options>(join(app.dir, 'tsconfig.json'))?.compilerOptions;
  return Object.entries(options?.paths ?? {}).flatMap(([from, to]): Array<[string, string]> => {
    if (!Array.isArray(to) || typeof to[0] !== 'string') return [];
    const target = normalize(join(app.dir, options?.baseUrl ?? '.', to[0].replace(/\*$/, '')));
    return [[from.replace(/\*$/, ''), from.endsWith('*') && target ? `${target}/` : target]];
  });
}

/** The integration calls in an array literal, with the module each comes from. */
function integrationCalls(sf: ts.SourceFile, e: ts.Expression | undefined): Array<[string, ts.CallExpression]> {
  const u = e && unwrap(e);
  if (!u || !ts.isArrayLiteralExpression(u)) return [];
  const imports = importBindings(sf);
  return u.elements.flatMap((el): Array<[string, ts.CallExpression]> => {
    const call = unwrap(el);
    if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return [];
    const module = imports.get(call.expression.text)?.module;
    return module ? [[module, call]] : [];
  });
}

function readConfig(ctx: PackContext, app: App): Config {
  const out: Config = { base: '', srcDir: join(app.dir, 'src'), publicDir: join(app.dir, 'public'), redirects: [], aliases: tsconfigAliases(ctx, app), integrations: [] };
  const file = ['mjs', 'ts', 'js', 'mts', 'cjs'].map((x) => join(app.dir, `astro.config.${x}`)).find((f) => ctx.readText(f) !== undefined);
  const sf = file ? ctx.ast(file) : undefined;
  if (!file || !sf) return out;
  out.file = file;
  const config = rootObject(sf);
  const base = text(property(config, 'base'));
  if (base && base !== '/') out.base = '/' + trimDir(base).replace(/^\//, '');
  const src = text(property(config, 'srcDir'));
  if (src) out.srcDir = normalize(join(app.dir, trimDir(src)));
  const pub = text(property(config, 'publicDir'));
  if (pub) out.publicDir = normalize(join(app.dir, trimDir(pub)));
  for (const [from, to] of properties(property(config, 'redirects'))) {
    const destination = text(to) ?? text(property(to, 'destination'));
    if (destination !== undefined) out.redirects.push([from, destination]);
  }
  for (const [prefix, to] of properties(property(property(property(config, 'vite'), 'resolve'), 'alias'))) {
    let target: string | undefined;
    const find = (node: ts.Node) => {
      if (target === undefined && ts.isStringLiteral(node) && /^(\.|src\b)/.test(node.text)) target = normalize(join(app.dir, node.text));
      ts.forEachChild(node, find);
    };
    find(to);
    if (target !== undefined) out.aliases.push([`${prefix}/`, `${target}/`]);
  }

  for (const [module, call] of integrationCalls(sf, property(config, 'integrations'))) {
    out.integrations.push(module);
    if (module !== '@astrojs/starlight') continue;
    const options = call.arguments[0];
    out.integrations.push(...integrationCalls(sf, property(options, 'plugins')).map((p) => p[0]));
    out.starlight = {
      locales: keysOf(evaluate(ctx, sf, property(options, 'locales'))).filter((k) => k !== 'root'),
      overrides: properties(property(options, 'components')).flatMap(([, value, node]) => {
        const spec = text(value);
        return spec === undefined ? [] : [{ spec, site: ctx.evidenceAt(sf, node) }];
      }),
      sidebar: sidebarLinks(ctx, sf, evaluate(ctx, sf, property(options, 'sidebar'))),
    };
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Source units (.astro, .md, .mdx, components)
// ---------------------------------------------------------------------------------------------

interface Navigation {
  values: HrefValue[];
  site: Evidence;
  via: string;
  /** An href on a component that may not be a link. */
  weak?: boolean;
}

interface Read {
  collection: string;
  site: Evidence;
}

interface Unit {
  renders: Array<{ target: string; site: Evidence }>;
  navigations: Navigation[];
  reads: Read[];
  /** Markdown frontmatter `layout:` and its line. */
  layout?: { spec: string; site: Evidence };
}

interface Site {
  ctx: PackContext;
  app: App;
  config: Config;
  files: Set<string>;
}

function resolveImport(site: Site, from: string, spec: string): string | undefined {
  let base: string | undefined;
  if (spec.startsWith('.')) base = normalize(join(dirName(from), spec));
  else if (spec.startsWith('/')) base = normalize(join(site.app.dir, spec));
  else {
    const alias = [...site.config.aliases].sort((a, b) => b[0].length - a[0].length).find(([prefix]) => (prefix.endsWith('/') ? spec.startsWith(prefix) : spec === prefix));
    if (alias) base = normalize(alias[1] + spec.slice(alias[0].length));
  }
  if (base === undefined) return undefined;
  const candidates = [base, ...IMPORT_EXTENSIONS.map((x) => base + x), ...IMPORT_EXTENSIONS.map((x) => `${base}/index${x}`)];
  return candidates.find((c) => site.files.has(c));
}

const COLLECTION_READERS = /^(getCollection|getEntry|getEntryBySlug|getDataEntryById)$/;

/** getCollection("x"), getEntry("x", id) and getEntry({ collection: "x" }) imported from astro:content. */
function collectionReads(sf: ts.SourceFile, at: (node: ts.Node) => Evidence): Read[] {
  const readers = new Set([...importBindings(sf)].filter(([, b]) => b.module === 'astro:content' && COLLECTION_READERS.test(b.name)).map(([local]) => local));
  const out: Read[] = [];
  if (!readers.size) return out;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && readers.has(node.expression.text) && node.arguments.length) {
      const first = unwrap(node.arguments[0]);
      let names: string[];
      if (ts.isObjectLiteralExpression(first)) {
        const name = text(property(first, 'collection'));
        names = name === undefined ? [] : [name];
      } else names = hrefValues(sf, first).filter((v) => !v.template).map((v) => v.href);
      for (const collection of names) out.push({ collection, site: at(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** redirect() calls: Astro.redirect, or the redirect of an APIContext parameter. */
function redirectCalls(sf: ts.SourceFile, apiContext: boolean, at: (node: ts.Node) => Evidence): Navigation[] {
  const out: Navigation[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.arguments.length) {
      const callee = node.expression;
      let via: string | undefined;
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'redirect' && ts.isIdentifier(callee.expression)) {
        const target = callee.expression;
        if (target.text === 'Astro') via = 'Astro.redirect';
        else if (apiContext && /^(context|ctx)$/.test(target.text) && localBinding(target) === null) via = `${target.text}.redirect`;
      } else if (apiContext && ts.isIdentifier(callee) && callee.text === 'redirect' && localBinding(callee) === null) via = 'redirect';
      const values = via ? hrefValues(sf, node.arguments[0]) : [];
      if (via && values.length) out.push({ values, site: at(node), via });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** <a href> in React and Preact components. */
function jsxAnchors(sf: ts.SourceFile, at: (node: ts.Node) => Evidence): Navigation[] {
  const out: Navigation[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(sf) === 'a') {
      for (const a of node.attributes.properties) {
        if (!ts.isJsxAttribute(a) || a.name.getText(sf) !== 'href' || !a.initializer) continue;
        const expr = ts.isStringLiteral(a.initializer) ? a.initializer : ts.isJsxExpression(a.initializer) ? a.initializer.expression : undefined;
        const values = expr ? hrefValues(sf, expr) : [];
        if (values.length) out.push({ values, site: at(a), via: '<a href>' });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const parseTs = (file: string, code: string) => ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/** What a {expression} or `template` attribute can be, with the consts of the frontmatter in scope. */
function expressionValues(file: string, frontmatter: string, expr: string): HrefValue[] {
  const sf = parseTs(file, `${frontmatter}\n;(${expr}\n);`);
  const last = sf.statements[sf.statements.length - 1];
  return last && ts.isExpressionStatement(last) ? hrefValues(sf, last.expression) : [];
}

function readUnit(site: Site, file: string): Unit {
  const { ctx } = site;
  const out: Unit = { renders: [], navigations: [], reads: [] };
  if (/\.(tsx|jsx)$/.test(file)) {
    const sf = ctx.ast(file);
    if (sf) {
      const at = (node: ts.Node) => ctx.evidenceAt(sf, node);
      out.navigations = jsxAnchors(sf, at);
      out.reads = collectionReads(sf, at);
    }
    return out;
  }
  const source = ctx.readText(file);
  if (source === undefined || !/\.(astro|md|mdx|mdoc|html)$/.test(file)) return out;
  const lines = new LineTable(source);
  const atLine = (line: number, col: number) => makeEvidence(file, line, col, lines.lineText(line));
  const at = (offset: number): Evidence => {
    const p = lines.position(offset);
    return atLine(p.line, p.col);
  };
  const astro = file.endsWith('.astro');
  const markdown = DOC_EXT.test(file);
  const front = file.endsWith('.html') ? { code: '', codeLine: 1, bodyStart: 0 } : splitFrontmatter(source);
  const body = markdown ? maskMarkdown(source) : source;

  let imports = new Map<string, { module: string; name: string }>();
  if (astro) {
    const sf = parseTs(file, front.code);
    imports = importBindings(sf);
    const inFrontmatter = (node: ts.Node): Evidence => {
      const p = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      return atLine(front.codeLine + p.line, p.character + 1);
    };
    out.navigations.push(...redirectCalls(sf, false, inFrontmatter));
    out.reads.push(...collectionReads(sf, inFrontmatter));
  } else if (markdown) {
    if (file.endsWith('.mdx')) {
      const statements = body.slice(front.bodyStart).match(/^import\s[\s\S]*?from\s+['"][^'"\n]+['"]/gm) ?? [];
      imports = importBindings(parseTs(file, statements.join(';\n')));
    }
    let data: any;
    try {
      data = parseYaml(front.code);
    } catch {
      data = undefined;
    }
    if (typeof data?.layout === 'string') {
      const offset = source.search(/^layout:/m);
      out.layout = { spec: data.layout, site: at(Math.max(0, offset)) };
    }
    // Starlight splash pages link from their frontmatter
    for (const action of Array.isArray(data?.hero?.actions) ? data.hero.actions : []) {
      if (typeof action?.link !== 'string') continue;
      const offset = source.indexOf(action.link);
      if (offset >= 0) out.navigations.push({ values: [{ href: action.link, template: false }], site: at(offset), via: 'hero action' });
    }
    for (const link of markdownLinks(body, front.bodyStart)) {
      out.navigations.push({ values: [{ href: link.href, template: false }], site: at(link.offset), via: 'markdown link' });
    }
  }

  const values = (attr: Attr): HrefValue[] => {
    if (attr.value !== undefined) return [{ href: attr.value.replace(/&amp;/g, '&'), template: false }];
    return attr.expr === undefined ? [] : expressionValues(file, front.code, attr.expr);
  };
  for (const tag of scanTags(body, front.bodyStart, astro || file.endsWith('.mdx'))) {
    const binding = /^[A-Z]|\./.test(tag.name) ? imports.get(tag.name.split('.')[0]) : undefined;
    const target = binding ? resolveImport(site, file, binding.module) : undefined;
    if (target && COMPONENT_EXT.test(target)) out.renders.push({ target, site: at(tag.offset) });
    const href = tag.attrs.find((a) => a.name === 'href');
    if (!href) continue;
    const anchor = tag.name === 'a' || tag.name === 'area';
    const starlight = binding?.module === '@astrojs/starlight/components' && /^Link(Card|Button)$/.test(binding.name);
    if (!anchor && !starlight && !target) continue;
    const found = values(href);
    if (found.length) out.navigations.push({ values: found, site: at(href.offset), via: `<${tag.name} href>`, ...(!anchor && !starlight ? { weak: true } : {}) });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------

interface PageFile {
  file: string;
  kind: 'screen' | 'endpoint';
  segments: Segment[];
  source: 'pages' | 'starlight';
  notFound: boolean;
}

/** Starlight's slug of a content path segment. */
const slug = (part: string) =>
  part
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');

/** In Astro "[...x]" also matches nothing. */
const zeroOrMore = (parts: readonly string[]) => parts.map((p) => parseSegment(p, true));

function pageFiles(site: Site): PageFile[] {
  const { ctx, config } = site;
  const out: PageFile[] = [];
  const pages = join(config.srcDir, 'pages');
  const docs = join(config.srcDir, 'content/docs');
  for (const file of [...site.files].sort(compareStrings)) {
    if (under(file, pages)) {
      const rel = file.slice(pages.length + 1);
      const parts = rel.split('/');
      if (isTestFile(rel) || parts.some((p) => p.startsWith('_')) || rel.endsWith('.d.ts')) continue;
      const kind = SCREEN_EXT.test(rel) ? 'screen' : ENDPOINT_EXT.test(rel) ? 'endpoint' : undefined;
      if (!kind) continue;
      const name = parts.pop()!.replace(kind === 'screen' ? SCREEN_EXT : ENDPOINT_EXT, '');
      if (name !== 'index') parts.push(name);
      out.push({ file, kind, segments: zeroOrMore(parts), source: 'pages', notFound: parts.length === 1 && (name === '404' || name === '500') });
    } else if (config.starlight && under(file, docs) && DOC_EXT.test(file)) {
      const rel = file.slice(docs.length + 1);
      if (rel.split('/').some((p) => p.startsWith('_'))) continue;
      const declared = /^slug:[ \t]*['"]?([^'"\r\n]*?)['"]?[ \t]*$/m.exec(splitFrontmatter(ctx.readText(file) ?? '').code)?.[1];
      let parts: string[];
      if (declared !== undefined) parts = declared.split('/').filter(Boolean);
      else {
        parts = rel.replace(DOC_EXT, '').split('/').map(slug);
        if (parts[parts.length - 1] === 'index') parts.pop();
      }
      out.push({ file, kind: 'screen', segments: parts.map((p) => parseSegment(p)), source: 'starlight', notFound: parts[parts.length - 1] === '404' });
    }
  }
  return out;
}

/** Paths that work without a page of this site. */
function addKnown(site: Site, table: RouteTable): void {
  const { ctx, app, config } = site;
  const add = (from: string, to: string | undefined) => {
    const segments = from.includes('[') ? zeroOrMore(from.split('/').filter(Boolean)) : sourceSegments(from);
    if (to !== undefined && segments.every((s) => s.kind === 'static')) table.addRedirect(from, to);
    else if (segments.some((s) => s.kind === 'static')) table.addKnown(segments);
  };
  for (const [from, to] of config.redirects) add(from, to);
  for (const line of (ctx.readText(join(config.publicDir, '_redirects')) ?? '').split(/\r?\n/)) {
    const [from, to] = line.trim().split(/\s+/);
    if (from?.startsWith('/')) add(from, to);
  }
  type Rules = Array<{ source?: string; destination?: string }>;
  const vercel = ctx.readJson<{ redirects?: Rules; rewrites?: Rules }>(join(app.dir, 'vercel.json'));
  for (const rule of [...(vercel?.redirects ?? []), ...(vercel?.rewrites ?? [])]) if (typeof rule?.source === 'string') add(rule.source, rule.destination);
  const netlify = ctx.readText(join(app.dir, 'netlify.toml')) ?? '';
  for (const m of netlify.matchAll(/^\s*from\s*=\s*"(\/[^"]*)"/gm)) add(m[1], undefined);
  for (const file of site.files) if (under(file, config.publicDir)) table.addKnownPath(file.slice(config.publicDir.length));
  if (config.integrations.includes('@astrojs/sitemap')) for (const path of ['/sitemap-index.xml', '/sitemap-0.xml']) table.addKnownPath(path);
  if (config.integrations.includes('@keystatic/astro')) {
    table.addKnown(zeroOrMore(['keystatic', '[...path]']));
    table.addKnown(zeroOrMore(['api', 'keystatic', '[...path]']));
  }
  if (config.integrations.includes('starlight-blog')) table.addKnown(zeroOrMore(['blog', '[...path]']));
}

// ---------------------------------------------------------------------------------------------
// Content collections
// ---------------------------------------------------------------------------------------------

interface Collections {
  file?: string;
  entries: Array<{ name: string; line: number; shorthand: boolean }>;
  /** False when the config cannot be fully read: then nothing is "unknown". */
  complete: boolean;
}

function readCollections(site: Site): Collections {
  const { ctx, config } = site;
  const file = ['content.config', 'content/config']
    .flatMap((name) => ['ts', 'mjs', 'js', 'mts'].map((x) => join(config.srcDir, `${name}.${x}`)))
    .find((f) => site.files.has(f));
  const sf = file ? ctx.ast(file) : undefined;
  const out: Collections = { file, entries: [], complete: false };
  if (!sf) return out;
  let value: ts.Expression | undefined;
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === 'collections') value = d.initializer;
  }
  const object = value && unwrap(value);
  if (!object || !ts.isObjectLiteralExpression(object)) return out;
  out.complete = object.properties.every((p) => keyName(p) !== undefined);
  for (const [name, , node] of properties(object)) out.entries.push({ name, line: ctx.evidenceAt(sf, node).line, shorthand: ts.isShorthandPropertyAssignment(node) });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------------------------

function extractSite(ctx: PackContext, emit: PackEmitter, app: App, apps: readonly App[]): void {
  const config = readConfig(ctx, app);
  const nested = apps.filter((o) => o !== app && o.dir !== app.dir && under(o.dir, app.dir)).map((o) => o.dir);
  const site: Site = { ctx, app, config, files: new Set(ctx.glob('**/*').filter((f) => under(f, app.dir) && !nested.some((d) => under(f, d)))) };
  const pages = pageFiles(site);
  if (!pages.length) return;

  const system = emit.node({
    id: `astro:system:${app.dir || '.'}`,
    kind: 'system',
    name: `Astro site ${appName(ctx, app)}`,
    file: join(app.dir, 'package.json'),
    line: 1,
    entity: packageAnchor(ctx, app.dir),
    attrs: { framework: 'astro', ...(config.base ? { base: config.base } : {}), ...(config.starlight ? { starlight: true } : {}) },
  });
  const served = (path: string) => (config.base && path === '/' ? config.base : config.base + path);

  const table = new RouteTable();
  addKnown(site, table);
  /** File -> the node that stands for it. */
  const nodes = new Map<string, string>();
  const used = new Set<string>();
  const screens: PageFile[] = [];
  // src/pages wins over content pages with the same path
  for (const page of [...pages].sort((a, b) => Number(a.source === 'starlight') - Number(b.source === 'starlight') || compareStrings(a.file, b.file))) {
    const path = routePath(page.segments);
    if (page.kind === 'endpoint') {
      const sf = ctx.ast(page.file);
      const handlers = sf
        ? exportedNames(sf)
            .filter((e) => HTTP_METHODS.includes(e.name) || e.name === 'ALL' || e.name === 'del')
            .map((e) => ({ method: e.name === 'ALL' ? '*' : e.name === 'del' ? 'DELETE' : e.name, node: e.node }))
        : [];
      if (!handlers.length) continue;
      const ids = emitEndpoints(ctx, emit, { pack: 'astro', app, file: page.file, route: path, servedPath: served(path), handlers, parent: system });
      table.add(page.segments, ids[0]);
      continue;
    }
    const key = used.has(path) ? `${path} [${page.file.slice(app.dir ? app.dir.length + 1 : 0)}]` : path;
    used.add(key);
    const id = emit.node({
      id: `astro:screen:${app.keyPrefix}${key}`,
      kind: 'screen',
      name: key,
      file: page.file,
      line: 1,
      entity: fileEntity(ctx, page.file),
      parent: system,
      attrs: { route: served(path), ...(page.source === 'starlight' ? { source: 'starlight' } : {}), ...(page.notFound ? { notFound: true } : {}) },
    });
    nodes.set(page.file, id);
    screens.push(page);
    if (!page.notFound) table.add(page.segments, id);
  }
  // Starlight serves every page under each locale too, falling back to the default language
  for (const locale of config.starlight?.locales ?? []) {
    for (const page of screens) {
      if (page.source !== 'starlight' || page.notFound || page.segments[0]?.value === locale) continue;
      table.add([parseSegment(locale), ...page.segments], nodes.get(page.file)!, 1);
    }
  }

  // What each template renders, links to and reads; nodes for whatever a page can reach.
  const units = new Map<string, Unit>();
  const unit = (file: string): Unit => {
    let found = units.get(file);
    if (!found) units.set(file, (found = readUnit(site, file)));
    return found;
  };
  const layoutOf = (file: string) => {
    const layout = unit(file).layout;
    const target = layout && resolveImport(site, file, layout.spec);
    return target ? { target, site: layout.site } : undefined;
  };
  const overrides = (config.starlight?.overrides ?? []).flatMap((o) => {
    const target = resolveImport(site, config.file!, o.spec);
    return target ? [{ target, site: o.site }] : [];
  });
  const queue = [...screens.map((p) => p.file), ...overrides.map((o) => o.target)];
  const pagesDir = join(config.srcDir, 'pages') + '/';
  for (const file of [...site.files].sort(compareStrings)) {
    if (!under(file, config.srcDir) || !/\.(astro|tsx|jsx)$/.test(file) || isTestFile(file.slice(config.srcDir.length + 1))) continue;
    // pages are queued already; anything else under pages/ is excluded from the site unless imported
    if (file.startsWith(pagesDir)) continue;
    const u = unit(file);
    if (u.navigations.length || u.reads.length) queue.push(file);
  }
  const markdownLayouts = new Set<string>();
  const reached = new Set<string>();
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i];
    if (reached.has(file)) continue;
    reached.add(file);
    const layout = layoutOf(file);
    if (layout) {
      markdownLayouts.add(layout.target);
      queue.push(layout.target);
    }
    queue.push(...unit(file).renders.map((r) => r.target));
  }
  for (const file of [...reached].sort(compareStrings)) {
    if (nodes.has(file)) continue;
    const name = baseName(file).replace(/\.[^.]+$/, '');
    const kind = markdownLayouts.has(file) || under(file, join(config.srcDir, 'layouts')) || /Layout$/.test(name) ? 'layout' : 'component';
    const rel = app.dir ? file.slice(app.dir.length + 1) : file;
    nodes.set(file, emit.node({ id: `astro:${kind}:${app.keyPrefix}${rel}`, kind, name, file, line: 1, entity: fileEntity(ctx, file), parent: system }));
  }
  for (const o of overrides) emit.link({ kind: 'renders', from: system, to: nodes.get(o.target)!, evidence: [o.site], confidence: 'declared' });

  // Collections
  const collections = readCollections(site);
  const objects = new Map<string, string>();
  const objectNode = (name: string, file: string, line: number, entity: string | undefined, source: string) => {
    const id = emit.node({ id: `astro:object:${app.keyPrefix}${name}`, kind: 'object', name, file, line, entity, parent: system, attrs: { source } });
    objects.set(name, id);
    return id;
  };
  for (const c of collections.entries) {
    const symbol = `sym:${collections.file}#${c.name}`;
    objectNode(c.name, collections.file!, c.line, c.shorthand && hasEntity(ctx, symbol) ? symbol : fileEntity(ctx, collections.file!), 'content-collection');
  }
  const contentDir = join(config.srcDir, 'content') + '/';
  const readLink = (read: Read, from: string | undefined) => {
    let to = objects.get(read.collection);
    if (!to) {
      // Astro also makes a collection out of an undeclared folder
      const first = [...site.files].filter((f) => f.startsWith(`${contentDir}${read.collection}/`)).sort(compareStrings)[0];
      if (first) to = objectNode(read.collection, first, 1, fileEntity(ctx, first), 'content-folder');
    }
    if (!to) {
      if (collections.complete) issueAt(emit, read.site, 'unknown-collection', 'error', read.collection, `no content collection "${read.collection}" is defined`, from);
      return;
    }
    if (from) emit.link({ kind: 'reads', from, to, evidence: [read.site], confidence: 'declared' });
    else emit.linkFromSite({ kind: 'reads', to, site: read.site, evidence: [read.site], confidence: 'declared' });
  };

  // Navigation. Astro adds the base path to sidebar links only; everything else must spell it out.
  const go = (nav: Navigation, from: string | undefined, basePrefixed = true) => {
    const values: HrefValue[] = [];
    for (const v of nav.values) {
      if (!config.base || !basePrefixed || !v.href.startsWith('/') || isExternalHref(v.href)) {
        values.push(v);
        continue;
      }
      const rest = v.href.slice(config.base.length);
      if (v.href.startsWith(config.base) && (rest === '' || /^[/?#]/.test(rest))) {
        values.push({ ...v, href: rest.startsWith('/') ? rest : `/${rest}`, shown: v.href });
      } else if (!nav.weak && table.resolve(v.href, v.template).kind === 'match') {
        // a page of this site addressed without the base path; anything else may be another app
        const target = '/' + hrefSegments(v.href).join('/');
        issueAt(emit, nav.site, 'unknown-route', 'warn', target, `${nav.via} to "${v.href}" is missing the base path "${config.base}"`, from);
      }
    }
    navigate(emit, { site: nav.site, via: nav.via, values, table, severity: 'warn', from, weak: nav.weak });
  };
  for (const file of [...reached].sort(compareStrings)) {
    const u = unit(file);
    const from = nodes.get(file)!;
    for (const r of u.renders) {
      const to = nodes.get(r.target)!;
      if (to !== from) emit.link({ kind: 'renders', from, to, evidence: [r.site], confidence: 'declared' });
    }
    const layout = layoutOf(file);
    if (layout) emit.link({ kind: 'renders', from, to: nodes.get(layout.target)!, evidence: [layout.site], confidence: 'declared' });
    for (const nav of u.navigations) go(nav, from);
    for (const read of u.reads) readLink(read, from);
  }
  for (const link of config.starlight?.sidebar ?? []) {
    go({ values: [{ href: link.href, template: false }], site: link.site, via: 'sidebar link' }, system, false);
  }

  // Endpoints, middleware and other scripts: the owner of the call site is the source
  const middleware = [`${join(config.srcDir, 'middleware')}.`, `${join(config.srcDir, 'middleware/index')}.`];
  for (const file of ctx.sourceFiles) {
    if (!site.files.has(file) || !under(file, config.srcDir) || /\.(tsx|jsx)$|\.d\.ts$/.test(file)) continue;
    const source = ctx.readText(file) ?? '';
    const api = file.startsWith(pagesDir) || middleware.some((m) => file.startsWith(m));
    if (!source.includes('astro:content') && !(api && source.includes('redirect'))) continue;
    const sf = ctx.ast(file);
    if (!sf) continue;
    const at = (node: ts.Node) => ctx.evidenceAt(sf, node);
    for (const read of collectionReads(sf, at)) readLink(read, undefined);
    if (api) for (const nav of redirectCalls(sf, true, at)) go(nav, undefined);
  }
}

function findApps(ctx: PackContext): App[] {
  const files = ctx.glob('**/*');
  return appsWith(ctx, 'astro').filter((app) => {
    const configured = ['mjs', 'ts', 'js', 'mts', 'cjs'].some((x) => ctx.readText(join(app.dir, `astro.config.${x}`)) !== undefined);
    return configured || files.some((f) => under(f, join(app.dir, 'src/pages')));
  });
}

export default definePack({
  name: 'astro',
  version: '1.0.0',
  description: 'Pages, endpoints, layouts, components, links and content collections of Astro sites',
  detect(ctx) {
    const apps = findApps(ctx);
    return apps.length
      ? { applies: true, reason: `astro site in ${apps.map((a) => a.dir || '.').join(', ')}` }
      : { applies: false, reason: 'no package with an astro dependency and an Astro config or src/pages' };
  },
  extract(ctx, emit) {
    const apps = findApps(ctx);
    for (const app of apps) extractSite(ctx, emit, app, apps);
  },
});
