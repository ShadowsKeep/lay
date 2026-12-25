/**
 * Where environment variables are declared. Only variable NAMES are taken from these files, and only
 * example files are ever opened: .env, .env.local, .env.production and the like are never read.
 */
import type ts from 'typescript';
import type { Evidence } from '../../../model/types.js';
import { compareStrings } from '../../../model/types.js';
import type { PackContext } from '../../types.js';
import { COMPOSE_GLOBS } from '../compose/index.js';
import { type Located, readComposeYaml } from '../compose/yaml.js';
import { type Decl, type FileScope, Sources, isGenerated } from '../http/sources.js';

export type DeclarationType = 'app-manifest' | 'wrangler' | 'compose' | 'eas' | 'astro-env' | 'custom' | 'example' | 'settings-example' | 'turbo';

export interface Declared {
  /** A variable name, or a "PREFIX_*" pattern (turbo.json). */
  name: string;
  site: Evidence;
}

export interface DeclarationFile {
  file: string;
  type: DeclarationType;
  vars: Declared[];
}

/** .env.example, .env.local.sample, env.template, example.env, .dev.vars.example */
export const EXAMPLE_ENV_FILE = /^(?:\.env(?:\.[\w-]+)*\.(?:example|sample|template)|(?:example|sample)\.env|env\.(?:example|sample|template)|\.dev\.vars\.(?:example|sample|template))$/i;

const NAME = /^[A-Za-z_]\w*$/;
const basename = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1);

/** `KEY=value` lines; a `# KEY=value` line documents an optional variable and counts too, also with a "# remark" behind it. */
function dotenv(ctx: PackContext, rel: string): Declared[] {
  const out: Declared[] = [];
  const lines = (ctx.readText(rel) ?? '').split(/\r\n|\n|\r/);
  let open: string | undefined; // inside a quoted multi-line value
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (open) {
      if (line.includes(open)) open = undefined;
      continue;
    }
    const comment = /^\s*#/.test(line);
    const m = comment ? /^\s*#\s?([A-Z][A-Z0-9_]+)=\S*(?:\s+#.*)?\s*$/.exec(line) : /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=(.*)$/.exec(line);
    if (!m) continue;
    out.push({ name: m[1], site: ctx.evidenceAtLine(rel, i + 1, line.indexOf(m[1]) + 1) });
    const value = comment ? '' : m[2].trim();
    const quote = /^["'`]/.exec(value)?.[0];
    if (quote && value.indexOf(quote, 1) < 0) open = quote;
  }
  return out;
}

/** The line of the first `"key"` at or after `from` (JSON has no positions once parsed). */
function jsonKey(ctx: PackContext, rel: string, lines: readonly string[], key: string, from = 0): { site: Evidence; line: number } {
  const quoted = JSON.stringify(key);
  for (let i = from; i < lines.length; i++) {
    const at = lines[i].indexOf(quoted);
    if (at >= 0) return { site: ctx.evidenceAtLine(rel, i + 1, at + 1), line: i };
  }
  return { site: ctx.evidenceAtLine(rel, 1, 1), line: from };
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** JSON objects of variable -> value: `keys` found in the sections, each located on its line. */
function jsonVars(ctx: PackContext, rel: string, sections: Array<{ header: string[]; keys: string[] }>): Declared[] {
  const lines = (ctx.readText(rel) ?? '').split(/\r\n|\n|\r/);
  const out: Declared[] = [];
  for (const section of sections) {
    let from = 0;
    for (const h of section.header) from = jsonKey(ctx, rel, lines, h, from).line;
    for (const key of section.keys) if (NAME.test(key) || key.endsWith('*')) out.push({ name: key, site: jsonKey(ctx, rel, lines, key, from).site });
  }
  return out;
}

function wranglerToml(ctx: PackContext, rel: string): Declared[] {
  const out: Declared[] = [];
  const lines = (ctx.readText(rel) ?? '').split(/\r\n|\n|\r/);
  let inVars = false;
  lines.forEach((line, i) => {
    const section = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?/.exec(line);
    if (section) {
      inVars = /^(env\.[\w-]+\.)?vars$/.test(section[1]);
      return;
    }
    const inline = /^\s*vars\s*=\s*\{(.*)\}/.exec(line);
    const names = inline ? Array.from(inline[1].matchAll(/(?:^|,)\s*([A-Za-z_]\w*)\s*=/g), (m) => m[1]) : inVars ? [/^\s*([A-Za-z_]\w*)\s*=/.exec(line)?.[1]] : [];
    for (const name of names) if (name) out.push({ name, site: ctx.evidenceAtLine(rel, i + 1, line.indexOf(name) + 1) });
  });
  return out;
}

function wranglerJson(ctx: PackContext, rel: string): Declared[] {
  const json = record(ctx.readJson(rel));
  const sections = [{ header: [] as string[], keys: Object.keys(record(json.vars)) }];
  for (const [env, value] of Object.entries(record(json.env))) sections.push({ header: ['env', env], keys: Object.keys(record(record(value).vars)) });
  return jsonVars(ctx, rel, sections);
}

function turbo(ctx: PackContext, rel: string): Declared[] {
  const json = record(ctx.readJson(rel));
  const names = new Set([...strings(json.globalEnv), ...strings(json.globalPassThroughEnv)]);
  for (const task of Object.values({ ...record(json.pipeline), ...record(json.tasks) })) {
    for (const n of [...strings(record(task).env), ...strings(record(task).passThroughEnv)]) names.add(n);
  }
  const keys = Array.from(names).filter((n) => !n.startsWith('!') && !n.startsWith('$') && n !== '*');
  const lines = (ctx.readText(rel) ?? '').split(/\r\n|\n|\r/);
  return keys.filter((k) => NAME.test(k) || k.endsWith('*')).map((name) => ({ name, site: jsonKey(ctx, rel, lines, name).site }));
}

function eas(ctx: PackContext, rel: string): Declared[] {
  const build = record(record(ctx.readJson(rel)).build);
  return jsonVars(
    ctx,
    rel,
    Object.entries(build).map(([profile, value]) => ({ header: ['build', profile], keys: Object.keys(record(record(value).env)) })),
  );
}

/** A *.example.json that is nothing but UPPER_CASE settings documents environment variables. */
function settingsExample(ctx: PackContext, rel: string): Declared[] {
  const keys = Object.keys(record(ctx.readJson(rel)));
  if (keys.length < 3 || !keys.every((k) => /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(k))) return [];
  return jsonVars(ctx, rel, [{ header: [], keys }]);
}

function compose(ctx: PackContext, rel: string): Declared[] {
  const text = ctx.readText(rel);
  const yaml = text === undefined ? undefined : readComposeYaml(rel, text);
  if (!yaml || 'error' in yaml) return [];
  const out: Declared[] = [];
  const add = (name: string, at: Located) => {
    if (NAME.test(name)) out.push({ name, site: ctx.evidenceAtLine(at.file, at.line, at.col) });
  };
  for (const service of yaml.entries(yaml.root.get('services')).values()) {
    const env = yaml.entries(service).get('environment');
    if (!env) continue;
    for (const item of yaml.items(env)) add(yaml.text(item)?.split('=')[0] ?? '', item);
    for (const [name, at] of yaml.entries(env)) add(name, at);
  }
  return out;
}

/** `defineApp({ applicationVariables, serverVariables })` (Twenty apps): the platform sets these. */
function appManifests(ctx: PackContext, sources: Sources): Declared[] {
  const { ts } = sources;
  const out: Declared[] = [];
  const keysOf = (file: FileScope, expr: ts.Expression, depth: number): void => {
    const e = sources.unwrap(expr);
    if (depth > 4) return;
    if (ts.isIdentifier(e)) {
      const decl: Decl | undefined = sources.resolve(file, e);
      if (decl?.kind === 'const') keysOf(decl.file, decl.init, depth + 1);
      return;
    }
    if (!ts.isObjectLiteralExpression(e)) return;
    for (const p of e.properties) {
      if (ts.isSpreadAssignment(p)) keysOf(file, p.expression, depth + 1);
      else if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && NAME.test(p.name.text)) {
        out.push({ name: p.name.text, site: ctx.evidenceAt(file.sf, p.name) });
      }
    }
  };
  for (const rel of ctx.sourceFiles) {
    const text = isGenerated(ctx, rel) ? undefined : ctx.readText(rel);
    if (!text || !/applicationVariables|serverVariables/.test(text) || !/\bdefineApp(lication)?\b/.test(text)) continue;
    const file = sources.file(rel);
    if (!file) continue;
    ctx.walk(file.sf, (node) => {
      if (!ts.isCallExpression(node) || !/(^|\.)defineApp(lication)?$/.test(ctx.calleeText(node))) return;
      const config = node.arguments[0] && sources.unwrap(node.arguments[0]);
      if (!config || !ts.isObjectLiteralExpression(config)) return;
      for (const p of config.properties) {
        const name = p.name && ts.isIdentifier(p.name) ? p.name.text : undefined;
        if (name !== 'applicationVariables' && name !== 'serverVariables') continue;
        if (ts.isPropertyAssignment(p)) keysOf(file, p.initializer, 0);
        else if (ts.isShorthandPropertyAssignment(p)) keysOf(file, p.name, 0);
      }
    });
  }
  return out;
}

/** astro.config `env.schema` (envField) declarations. */
function astroEnv(ctx: PackContext, sources: Sources, rel: string): Declared[] {
  const { ts } = sources;
  const file = sources.file(rel);
  if (!file || !file.sf.text.includes('envField')) return [];
  const out: Declared[] = [];
  ctx.walk(file.sf, (node) => {
    if (!ts.isPropertyAssignment(node) || node.name.getText() !== 'schema' || !ts.isObjectLiteralExpression(node.initializer)) return;
    for (const p of node.initializer.properties) {
      if (p.name && ts.isIdentifier(p.name)) out.push({ name: p.name.text, site: ctx.evidenceAt(file.sf, p.name) });
    }
  });
  return out;
}

/** Declaration files by path, deterministic. `extra`: packOptions.env.files (dotenv or JSON keys). */
export function findDeclarations(ctx: PackContext, extra: readonly string[] = []): DeclarationFile[] {
  const sources = new Sources(ctx);
  const byFile = new Map<string, DeclarationFile>();
  const add = (file: string, type: DeclarationType, vars: Declared[]) => {
    if (!vars.length || isGenerated(ctx, file)) return;
    const existing = byFile.get(file);
    if (existing) existing.vars.push(...vars);
    else byFile.set(file, { file, type, vars: [...vars] });
  };
  for (const rel of extra.length ? ctx.glob(extra) : []) {
    // never a real env file, whatever the option says
    if (/^\.env(\.|$)/.test(basename(rel)) && !EXAMPLE_ENV_FILE.test(basename(rel))) continue;
    add(rel, 'custom', /\.json$/i.test(rel) ? jsonVars(ctx, rel, [{ header: [], keys: Object.keys(record(ctx.readJson(rel))) }]) : dotenv(ctx, rel));
  }
  for (const rel of ctx.glob(['**/*env*', '**/*ENV*', '**/.dev.vars.*'])) if (EXAMPLE_ENV_FILE.test(basename(rel)) && !byFile.has(rel)) add(rel, 'example', dotenv(ctx, rel));
  for (const rel of ctx.glob(COMPOSE_GLOBS)) add(rel, 'compose', compose(ctx, rel));
  for (const rel of ctx.glob('**/wrangler.toml')) add(rel, 'wrangler', wranglerToml(ctx, rel));
  for (const rel of ctx.glob('**/wrangler.{json,jsonc}')) add(rel, 'wrangler', wranglerJson(ctx, rel));
  for (const rel of ctx.glob('**/turbo.json')) add(rel, 'turbo', turbo(ctx, rel));
  for (const rel of ctx.glob('**/eas.json')) add(rel, 'eas', eas(ctx, rel));
  for (const rel of ctx.glob('**/*.{example,sample,template}.json')) if (!byFile.has(rel)) add(rel, 'settings-example', settingsExample(ctx, rel));
  for (const rel of ctx.glob('**/astro.config.{mjs,js,ts,mts,cjs}')) add(rel, 'astro-env', astroEnv(ctx, sources, rel));
  // one file can hold the keys of several manifests
  const manifest = new Map<string, Declared[]>();
  for (const v of appManifests(ctx, sources)) manifest.set(v.site.file, [...(manifest.get(v.site.file) ?? []), v]);
  for (const [file, vars] of manifest) add(file, 'app-manifest', vars);
  return Array.from(byFile.values()).sort((a, b) => compareStrings(a.file, b.file));
}
