/**
 * The env pack: environment variables read by code against the places that declare them.
 *  - one 'config' node per declaration file (env examples, compose, wrangler, turbo, eas, app
 *    manifests...), with the variable names in attrs.keys (never values);
 *  - 'uses' links from the code that reads a variable to the declaration closest to it;
 *  - env/undeclared (warn): read but declared nowhere; env/unused (info): in an env example, never read.
 * Options (packOptions.env): files (extra declaration files/globs), ignore (variable names or
 * "PREFIX_*" never reported), includeTests (default false).
 */
import { compareStrings } from '../../../model/types.js';
import { readEasProfiles } from '../../runtime/expo-config.js';
import { type PackContext, type PackEmitter, type SystemSnapshot, definePack } from '../../types.js';
import { ownerKeys, sortedSet } from '../http/group.js';
import { isGenerated, isTestFile } from '../http/sources.js';
import { type DeclarationFile, type DeclarationType, EXAMPLE_ENV_FILE, findDeclarations } from './declarations.js';
import { ENV_HINT, type EnvRead, findReads, mentioned } from './reads.js';

/** Set by the OS, the shell, CI or the hosting platform: nobody declares these. */
export const BUILTIN_ENV: ReadonlySet<string> = new Set(
  (
    'NODE_ENV CI PORT HOST HOSTNAME HOME PATH TZ PWD SHELL USER USERNAME USERPROFILE APPDATA LOCALAPPDATA TEMP TMP TMPDIR LANG LC_ALL TERM COLORTERM ' +
    'DEBUG FORCE_COLOR NO_COLOR COMSPEC SYSTEMROOT SystemRoot WINDIR windir OS PROCESSOR_ARCHITECTURE NODE_OPTIONS NODE_DEBUG INIT_CWD ' +
    'NODE_TLS_REJECT_UNAUTHORIZED NODE_EXTRA_CA_CERTS HTTP_PROXY HTTPS_PROXY NO_PROXY ' +
    'VERCEL NETLIFY RENDER K_SERVICE K_REVISION DYNO AWS_REGION AWS_DEFAULT_REGION AWS_EXECUTION_ENV LAMBDA_TASK_ROOT ' +
    'NEXT_RUNTIME NEXT_PHASE EXPO_OS JEST_WORKER_ID VITEST VITEST_WORKER_ID'
  ).split(' '),
);
/** Same, by prefix. EXPO_PUBLIC_, NEXT_PUBLIC_, VITE_ and PUBLIC_ are NOT here: they are user variables. */
export const BUILTIN_ENV_PREFIXES: readonly string[] = ['npm_', 'GITHUB_', 'RUNNER_', 'VERCEL_', 'CF_PAGES', 'RAILWAY_', 'RENDER_', 'FLY_', 'AWS_LAMBDA_', 'EAS_BUILD_'];
/** import.meta.env built-ins of Vite and Astro (process.env.BASE_URL is an ordinary variable). */
export const IMPORT_META_BUILTINS: ReadonlySet<string> = new Set(['MODE', 'DEV', 'PROD', 'SSR', 'BASE_URL', 'SITE', 'ASSETS_PREFIX']);
/** Injected by the Twenty runtime into logic functions and front components of an app. */
export const TWENTY_INJECTED: ReadonlySet<string> = new Set(['TWENTY_API_URL', 'TWENTY_APP_ACCESS_TOKEN']);
/** Variables a library reads by itself, so an example file declaring them is not "unused". */
const READ_BY_LIBRARY: Array<[RegExp, RegExp]> = [
  [/^openai$/, /^OPENAI_/],
  [/^@anthropic-ai\//, /^ANTHROPIC_/],
  [/^(@aws-sdk\/|aws-sdk$)/, /^AWS_/],
  [/^(next-auth|@auth\/)/, /^(NEXTAUTH|AUTH)_/],
  [/^(prisma|@prisma\/client)$/, /^DATABASE_URL$/],
  [/^@sentry\//, /^SENTRY_/],
];

/** Lower = preferred when several files at the same depth declare a variable. */
const PRIORITY: Record<DeclarationType, number> = { 'app-manifest': 0, wrangler: 1, 'astro-env': 2, custom: 3, example: 4, compose: 5, eas: 6, 'settings-example': 7, turbo: 8 };

const dirOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const configId = (file: string): string => `env:config:${file}`;

const declares = (file: DeclarationFile, name: string): boolean =>
  file.vars.some((v) => v.name === name || (v.name.endsWith('*') && name.startsWith(v.name.slice(0, -1))));

/** Does the file speak for its whole repository, and is the reader in it? One in a package speaks for that package. */
function isWide(ctx: PackContext, file: string, reader: string): boolean {
  const repository = ctx.repositoryFor(file);
  if (repository !== '' && repository !== ctx.repositoryFor(reader)) return false;
  const owner = ctx.packageFor(file)?.dir ?? '';
  return owner === repository || !(repository === '' || owner.startsWith(`${repository}/`));
}

/** The declaration a read refers to: the closest one above it, else a repo-wide one (never a sibling package's). */
function declarationFor(ctx: PackContext, files: readonly DeclarationFile[], name: string, reader: string): { file: DeclarationFile; near: boolean } | undefined {
  const scored = files
    .filter((f) => declares(f, name))
    .flatMap((f) => {
      // a manifest speaks for its whole package, wherever in it the object is written
      const dir = f.type === 'app-manifest' ? (ctx.packageFor(f.file)?.dir ?? '') : dirOf(f.file);
      const near = dir === '' || reader.startsWith(`${dir}/`);
      return near || isWide(ctx, f.file, reader) ? [{ file: f, near, depth: near ? dir.length : -1 }] : [];
    });
  scored.sort((a, b) => Number(b.near) - Number(a.near) || b.depth - a.depth || PRIORITY[a.file.type] - PRIORITY[b.file.type] || compareStrings(a.file.file, b.file.file));
  return scored[0];
}

function isIgnored(ctx: PackContext, read: EnvRead, ignore: readonly string[]): boolean {
  const { name, meta } = read;
  if (BUILTIN_ENV.has(name) || BUILTIN_ENV_PREFIXES.some((p) => name.startsWith(p))) return true;
  if (meta && IMPORT_META_BUILTINS.has(name)) return true;
  if (ignore.some((i) => (i.endsWith('*') ? name.startsWith(i.slice(0, -1)) : i === name))) return true;
  if (!TWENTY_INJECTED.has(name)) return false;
  return !!ctx.packageFor(read.site.file)?.deps.some((d) => d === 'twenty-sdk' || d === 'twenty-client-sdk');
}

interface Options {
  files?: string[];
  ignore?: string[];
  includeTests?: boolean;
}

interface State {
  declarations: DeclarationFile[];
}

const states = new WeakMap<PackContext, State>();

function links(ctx: PackContext, emit: PackEmitter, system: SystemSnapshot, declarations: readonly DeclarationFile[], reads: readonly EnvRead[]): void {
  const ownerOf = ownerKeys(ctx, system);
  const groups = new Map<string, { to: string; names: Set<string>; sites: Array<{ read: EnvRead; near: boolean }> }>();
  for (const read of reads) {
    const target = declarationFor(ctx, declarations, read.name, read.site.file);
    if (!target) continue;
    const to = configId(target.file.file);
    const key = `${to}\u0000${ownerOf(read.site)}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { to, names: new Set(), sites: [] }));
    g.names.add(read.name);
    g.sites.push({ read, near: target.near && target.file.type !== 'settings-example' });
  }
  for (const g of groups.values()) {
    const vars = sortedSet(g.names);
    for (const { read, near } of g.sites) {
      emit.linkFromSite({ kind: 'uses', to: g.to, site: read.site, evidence: [read.site], confidence: near ? 'declared' : 'inferred', attrs: { vars } });
    }
  }
}

export default definePack({
  name: 'env',
  version: '1.0.0',
  description: 'Environment variables: where they are declared, who reads them, and which are missing or unused',

  detect(ctx) {
    const example = ctx.glob(['**/*env*', '**/.dev.vars.*']).find((f) => EXAMPLE_ENV_FILE.test(f.slice(f.lastIndexOf('/') + 1)));
    if (example) return { applies: true, reason: `env example ${example}` };
    const reader = ctx.sourceFiles.find((f) => !isGenerated(ctx, f) && ENV_HINT.test(ctx.readText(f) ?? ''));
    return reader ? { applies: true, reason: `environment variables read, e.g. in ${reader}` } : { applies: false, reason: 'no environment variables' };
  },

  detectLate(_ctx, system) {
    const [first] = system.envReads;
    return first ? { applies: true, reason: `environment variables read, e.g. in ${first.site.file}` } : false;
  },

  extract(ctx, emit) {
    const declarations = findDeclarations(ctx, ctx.options<Options>().files ?? []);
    states.set(ctx, { declarations });
    for (const d of declarations) {
      emit.node({
        id: configId(d.file),
        kind: 'config',
        name: d.file,
        file: d.file,
        line: 1,
        entity: ctx.sourceFiles.includes(d.file) ? `file:${d.file}` : undefined,
        attrs: { keys: sortedSet(d.vars.map((v) => v.name)), source: d.type },
      });
    }
  },

  finalize(ctx, emit, system) {
    const state = states.get(ctx);
    if (!state) return;
    states.delete(ctx);
    const { declarations } = state;
    const options = ctx.options<Options>();
    // and what other packs saw in languages this one does not read
    const fromPacks = system.envReads.filter((r) => options.includeTests || !isTestFile(r.site.file));
    const reads: EnvRead[] = [...findReads(ctx, options.includeTests ? 'too' : 'skip'), ...fromPacks.map((r) => ({ name: r.name, site: r.site, meta: false, optional: r.hasDefault }))];
    links(ctx, emit, system, declarations, reads);

    const reported = new Set<string>();
    const ignore = options.ignore ?? [];
    const stored = new Map<string, boolean>();
    // EAS keeps public variables on its servers when a build profile names an environment
    const onEas = (read: EnvRead): boolean => {
      if (!read.name.startsWith('EXPO_PUBLIC_')) return false;
      const dir = ctx.packageFor(read.site.file)?.dir ?? '';
      let found = stored.get(dir);
      if (found === undefined) stored.set(dir, (found = readEasProfiles(ctx, dir).some((p) => !!p.environment)));
      return found;
    };
    for (const read of reads) {
      const key = `${read.site.file}\u0000${read.name}`;
      if (read.optional || reported.has(key) || isIgnored(ctx, read, ignore) || declarations.some((d) => declares(d, read.name)) || onEas(read)) continue;
      reported.add(key);
      emit.issue({
        kind: 'env/undeclared',
        severity: 'warn',
        message: `${read.name} is read here but declared in no env example, compose file, app manifest or deploy config`,
        ...read.site,
        target: read.name,
      });
    }

    const readNames = new Set(reads.map((r) => r.name));
    const examples = declarations.filter((d) => d.type === 'example');
    const candidates = new Set(examples.flatMap((d) => d.vars.map((v) => v.name)).filter((n) => !readNames.has(n)));
    for (const pkg of ctx.packages) {
      for (const [library, names] of READ_BY_LIBRARY) if (pkg.deps.some((d) => library.test(d))) for (const n of candidates) if (names.test(n)) candidates.delete(n);
    }
    const elsewhere = mentioned(ctx, candidates, new Set(declarations.filter((d) => d.type !== 'compose').map((d) => d.file)));
    for (const d of examples) {
      const seen = new Set<string>();
      for (const v of d.vars) {
        if (!candidates.has(v.name) || elsewhere.has(v.name) || seen.has(v.name)) continue;
        seen.add(v.name);
        emit.issue({
          kind: 'env/unused',
          severity: 'info',
          message: `${v.name} is declared in ${d.file} but never read`,
          ...v.site,
          target: v.name,
          node: configId(d.file),
        });
      }
    }
  },
});
