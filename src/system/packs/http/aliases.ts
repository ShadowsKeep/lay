/**
 * Where a non-relative import can point inside the repo: `paths` and `baseUrl` of the nearest
 * tsconfig.json, and the names of the repo's own packages. Candidates only, without extensions
 * resolved; the caller takes the first that is a file.
 */
import type { PackContext, PackageInfo } from '../../types.js';

interface Aliases {
  /** Folder `baseUrl` points at, root-relative. */
  base?: string;
  /** Patterns of `paths`, and the folder their targets are relative to. */
  paths: Array<[string, string[]]>;
  from: string;
}

const NONE: Aliases = { paths: [], from: '' };

const dirOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');

export function joinRel(dir: string, spec: string): string | undefined {
  const out = dir ? dir.split('/') : [];
  for (const seg of spec.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!out.length) return undefined;
      out.pop();
    } else out.push(seg);
  }
  return out.join('/');
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `compilerOptions` of a tsconfig, with what it extends from a relative path underneath. */
function read(ctx: PackContext, file: string, seen: Set<string>): Aliases | undefined {
  if (seen.has(file)) return undefined;
  seen.add(file);
  const json = ctx.readJson<{ extends?: unknown; compilerOptions?: unknown }>(file);
  if (!isRecord(json)) return undefined;
  const dir = dirOf(file);
  let out: Aliases = { ...NONE, from: dir };
  for (const parent of [json.extends].flat()) {
    if (typeof parent !== 'string' || !parent.startsWith('.')) continue;
    const target = joinRel(dir, parent);
    if (target === undefined) continue;
    const found = read(ctx, ctx.readText(target) === undefined ? `${target}.json` : target, seen);
    if (found) out = { ...out, ...(found.base !== undefined ? { base: found.base } : {}), ...(found.paths.length ? { paths: found.paths, from: found.from } : {}) };
  }
  const options = isRecord(json.compilerOptions) ? json.compilerOptions : {};
  const base = typeof options.baseUrl === 'string' ? joinRel(dir, options.baseUrl) : undefined;
  if (base !== undefined) out.base = base;
  if (isRecord(options.paths)) {
    out.paths = Object.entries(options.paths).map(([pattern, targets]) => [pattern, Array.isArray(targets) ? targets.filter((t): t is string => typeof t === 'string') : []]);
    out.from = dir;
  }
  return out;
}

const configs = new WeakMap<PackContext, Map<string, Aliases>>();

function aliasesAt(ctx: PackContext, dir: string): Aliases {
  let cache = configs.get(ctx);
  if (!cache) configs.set(ctx, (cache = new Map()));
  let found = cache.get(dir);
  if (!found) {
    const file = dir ? `${dir}/tsconfig.json` : 'tsconfig.json';
    found = ctx.readText(file) !== undefined ? (read(ctx, file, new Set()) ?? NONE) : dir ? aliasesAt(ctx, dirOf(dir)) : NONE;
    cache.set(dir, found);
  }
  return found;
}

/** What `paths` and `baseUrl` turn `spec` into; the pattern with the longest fixed start wins. */
export function tsconfigCandidates(ctx: PackContext, fromRel: string, spec: string): string[] {
  const { base, paths, from } = aliasesAt(ctx, dirOf(fromRel));
  let best: { fixed: number; targets: string[] } | undefined;
  for (const [pattern, targets] of paths) {
    const star = pattern.indexOf('*');
    const head = star < 0 ? pattern : pattern.slice(0, star);
    const tail = star < 0 ? '' : pattern.slice(star + 1);
    const fits = star < 0 ? spec === pattern : spec.length >= head.length + tail.length && spec.startsWith(head) && spec.endsWith(tail);
    if (!fits || (best && best.fixed >= head.length)) continue;
    const middle = star < 0 ? '' : spec.slice(head.length, spec.length - tail.length);
    best = { fixed: head.length, targets: targets.map((t) => t.replace('*', () => middle)) };
  }
  const out = (best?.targets ?? []).map((t) => joinRel(base ?? from, t));
  if (base !== undefined) out.push(joinRel(base, spec));
  return out.filter((c): c is string => c !== undefined);
}

/** The file paths an `exports` entry can mean: a string, or its import/default/types condition. */
function targetsOf(entry: unknown, depth = 0): string[] {
  if (typeof entry === 'string') return [entry];
  if (depth > 4) return [];
  if (Array.isArray(entry)) return entry.flatMap((e) => targetsOf(e, depth + 1));
  if (!isRecord(entry)) return [];
  return ['import', 'default', 'types'].flatMap((key) => targetsOf(entry[key], depth + 1));
}

/** The `exports` entry for "." or "./sub", patterns included. */
function exportsEntry(exports: unknown, sub: string): string[] {
  if (!isRecord(exports) || !Object.keys(exports).some((k) => k.startsWith('.'))) return sub === '.' ? targetsOf(exports) : [];
  if (sub in exports) return targetsOf(exports[sub]);
  for (const [key, entry] of Object.entries(exports)) {
    const star = key.indexOf('*');
    if (star < 0) continue;
    const head = key.slice(0, star);
    const tail = key.slice(star + 1);
    if (!sub.startsWith(head) || !sub.endsWith(tail) || sub.length < head.length + tail.length) continue;
    const middle = sub.slice(head.length, sub.length - tail.length);
    return targetsOf(entry).map((t) => t.replace('*', () => middle));
  }
  return [];
}

/** `@scope/name` or `@scope/name/sub` of a package of this repo; of several with that name, the one in the importer's repository. */
export function workspaceCandidates(ctx: PackContext, fromRel: string, spec: string): string[] {
  const named = ctx.packages.filter((p: PackageInfo) => !!p.name && (spec === p.name || spec.startsWith(`${p.name}/`)));
  // "?.": the expo pack bundles this, and a copy of it in a project can meet an older lay
  const own = named.length > 1 ? ctx.repositoryFor?.(fromRel) : undefined;
  const pkg = named.find((p) => own !== undefined && ctx.repositoryFor(`${p.dir}/package.json`) === own) ?? named[0];
  if (!pkg?.name) return [];
  const rest = spec.slice(pkg.name.length + 1);
  let targets = exportsEntry(pkg.json.exports, rest ? `./${rest}` : '.');
  if (!targets.length) {
    if (rest) targets = [rest, `src/${rest}`];
    else targets = [...(typeof pkg.json.main === 'string' ? [pkg.json.main] : []), 'index', 'src/index'];
  }
  const out: string[] = [];
  for (const target of targets) {
    const file = joinRel(pkg.dir, target.replace(/\.d\.[cm]?ts$/, ''));
    if (file === undefined) continue;
    // what is built into dist/ is written in src/
    out.push(file, file.replace(/(^|\/)dist\//, '$1src/'));
  }
  return out;
}
