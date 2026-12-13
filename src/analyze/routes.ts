/**
 * package.json lookups, Expo Router / Next route derivation, and entry-point detection.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { basename, dirname, isDeclarationFile, isTestPath, stripSourceExtension, toPosix } from './util.js';

export interface PackageInfo {
  /** Root-relative dir ("" for root). */
  dir: string;
  name?: string;
  deps: Set<string>;
  json: Record<string, unknown>;
  /** Has a name or a dependency field (not just a `{"type":"module"}` marker). */
  isManifest: boolean;
}

export class PackageIndex {
  private readonly cache = new Map<string, PackageInfo | null>();
  constructor(private readonly rootAbs: string) {}

  /** package.json in exactly this root-relative dir. */
  at(dir: string): PackageInfo | undefined {
    const hit = this.cache.get(dir);
    if (hit !== undefined) return hit ?? undefined;
    let info: PackageInfo | null = null;
    const file = path.join(this.rootAbs, dir, 'package.json');
    try {
      const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      const deps = new Set<string>();
      let hasDepField = false;
      for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        const v = json[k];
        if (v && typeof v === 'object') {
          hasDepField = true;
          for (const d of Object.keys(v as object)) deps.add(d);
        }
      }
      const name = typeof json.name === 'string' ? json.name : undefined;
      info = { dir, name, deps, json, isManifest: name !== undefined || hasDepField };
    } catch {
      info = null;
    }
    this.cache.set(dir, info);
    return info ?? undefined;
  }

  /** Manifests (package.json with a name or dependency field) at or above a root-relative dir, nearest first. */
  manifestChain(dir: string): PackageInfo[] {
    const out: PackageInfo[] = [];
    let d = dir;
    for (;;) {
      const p = this.at(d);
      if (p && p.isManifest) out.push(p);
      if (d === '') return out;
      d = dirname(d);
    }
  }

  private readonly installed = new Map<string, Set<string> | null>();

  /**
   * Runtime dependencies (dependencies, peer, optional) of the installed package `name` as seen from a
   * root-relative dir: node_modules/<name>/package.json at that dir or above (within root).
   */
  installedDeps(name: string, dir: string): Set<string> | undefined {
    let d = dir;
    for (;;) {
      const key = `${d}\u0000${name}`;
      let hit = this.installed.get(key);
      if (hit === undefined) {
        hit = null;
        try {
          const file = path.join(this.rootAbs, d, 'node_modules', ...name.split('/'), 'package.json');
          const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
          hit = new Set<string>();
          for (const k of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
            const v = json[k];
            if (v && typeof v === 'object') for (const dep of Object.keys(v as object)) hit.add(dep);
          }
        } catch {
          hit = null;
        }
        this.installed.set(key, hit);
      }
      if (hit) return hit;
      if (d === '') return undefined;
      d = dirname(d);
    }
  }

  /** Nearest package.json at or above a root-relative dir (within root). */
  nearest(dir: string): PackageInfo | undefined {
    let d = dir;
    for (;;) {
      const p = this.at(d);
      if (p) return p;
      if (d === '') return undefined;
      d = dirname(d);
    }
  }
}

interface AppFile {
  expo: boolean;
  next: boolean;
  isPages: boolean;
  /** Directory segments below the app/pages dir, `(group)` segments kept. */
  dirSegs: string[];
  /** File name without extension. */
  last: string;
}

/** Location of a file under an `app/` (or `src/app/`) dir of an Expo Router / Next package, or a Next `pages/` dir. */
function appFileOf(rel: string, pkgs: PackageIndex): AppFile | undefined {
  if (isTestPath(rel) || isDeclarationFile(rel)) return undefined;
  const pkg = pkgs.nearest(dirname(rel));
  if (!pkg) return undefined;
  const expo = pkg.deps.has('expo-router');
  const next = pkg.deps.has('next');
  if (!expo && !next) return undefined;
  const inPkg = pkg.dir ? rel.slice(pkg.dir.length + 1) : rel;
  let rest: string | undefined;
  let isPages = false;
  for (const base of ['app/', 'src/app/']) {
    if (inPkg.startsWith(base)) {
      rest = inPkg.slice(base.length);
      break;
    }
  }
  if (rest === undefined && next) {
    for (const base of ['pages/', 'src/pages/']) {
      if (inPkg.startsWith(base)) {
        rest = inPkg.slice(base.length);
        isPages = true;
        break;
      }
    }
  }
  if (rest === undefined || rest === '') return undefined;
  const segs = rest.split('/');
  const last = stripSourceExtension(segs.pop() as string);
  return { expo, next, isPages, dirSegs: segs, last };
}

/** Expo Router files that configure the app rather than define a screen. */
const EXPO_ENTRY_FILES = new Set(['+html', '+native-intent']);

/** True for Expo Router special entry files (`app/+html.tsx`, `app/+native-intent.ts`). */
export function isExpoSpecialEntry(rel: string, pkgs: PackageIndex): boolean {
  const a = appFileOf(rel, pkgs);
  return !!a && a.expo && !a.isPages && EXPO_ENTRY_FILES.has(a.last);
}

/**
 * Route of a file under an `app/` (or `src/app/`) dir of an Expo Router / Next package, or a Next
 * `pages/` dir. Returns undefined if the file is not a route. Layouts get "<path> (layout)",
 * Expo API routes (`*+api.ts`) get "<path> (api)"; `+html` / `+native-intent` are entries, not routes.
 */
export function routeOf(rel: string, pkgs: PackageIndex): string | undefined {
  const a = appFileOf(rel, pkgs);
  if (!a) return undefined;
  const { expo, next, isPages, last } = a;
  const dirSegs = a.dirSegs.filter((s) => !/^\(.*\)$/.test(s));
  const join = (parts: string[]) => '/' + parts.join('/');
  if (expo && !isPages) {
    if (EXPO_ENTRY_FILES.has(last)) return undefined;
    if (last.endsWith('+api')) {
      const base = last.slice(0, -'+api'.length);
      const p = base === '' || base === 'index' ? join(dirSegs) : join([...dirSegs, base]);
      return `${p} (api)`;
    }
  }
  if (last === '_layout' || (next && !isPages && last === 'layout')) {
    return `${join(dirSegs)} (layout)`;
  }
  if (/^\(.*\)$/.test(last)) return join(dirSegs);
  if (last === 'index' || (next && !isPages && last === 'page')) return join(dirSegs);
  return join([...dirSegs, last]);
}

function collectTargets(v: unknown, out: string[], key?: string): void {
  if (typeof v === 'string') {
    if (key !== 'types' && key !== 'typings') out.push(v);
    return;
  }
  if (Array.isArray(v)) {
    for (const x of v) collectTargets(x, out);
    return;
  }
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) collectTargets(x, out, k);
  }
}

/**
 * Root-relative paths of entry files: package.json main/module/bin/exports targets mapped back to
 * source, `index.ts(x)` at a package root, Expo `App.tsx`, Expo Router `+html` / `+native-intent`.
 */
export function entryFiles(files: string[], packageDirs: string[], pkgs: PackageIndex): Set<string> {
  const out = new Set<string>();
  const byKey = new Map<string, string>();
  for (const f of files) byKey.set(f.toLowerCase(), f);
  const has = (p: string) => byKey.get(p.toLowerCase());
  for (const f of files) if (isExpoSpecialEntry(f, pkgs)) out.add(f);

  for (const dir of ['', ...packageDirs]) {
    const pkg = pkgs.at(dir);
    const prefix = dir ? `${dir}/` : '';
    for (const idx of ['index.ts', 'index.tsx']) {
      const f = has(prefix + idx);
      if (f) out.add(f);
    }
    if (pkg && (pkg.deps.has('expo') || pkg.deps.has('react-native'))) {
      for (const app of ['App.tsx', 'App.ts', 'App.jsx', 'App.js']) {
        const f = has(prefix + app);
        if (f) out.add(f);
      }
    }
    if (!pkg) continue;
    const targets: string[] = [];
    for (const k of ['main', 'module', 'bin', 'exports']) collectTargets(pkg.json[k], targets);
    const srcFiles = files.filter((f) => f.startsWith(`${prefix}src/`));
    for (const raw of targets) {
      if (raw.includes('*')) continue;
      const t = toPosix(raw).replace(/^\.\//, '');
      if (!t || t.startsWith('../')) continue;
      const full = prefix + t;
      const stem = stripSourceExtension(full);
      const candidates = [full, ...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx'].map((e) => stem + e), ...['ts', 'tsx', 'js'].map((e) => `${full}/index.${e}`)];
      let found: string | undefined;
      for (const c of candidates) {
        found = has(c);
        if (found) break;
      }
      if (!found) {
        // Points at build output: mirror the subpath under src/, else match the basename under src/.
        const segs = t.split('/');
        if (segs.length > 1 && ['dist', 'build', 'out', 'lib', 'esm', 'cjs'].includes(segs[0])) {
          const sub = stripSourceExtension(segs.slice(1).join('/'));
          for (const e of ['.ts', '.tsx', '.mts', '.cts']) {
            found = has(`${prefix}src/${sub}${e}`);
            if (found) break;
          }
          if (!found) {
            const want = basename(sub);
            found = srcFiles.find((f) => stripSourceExtension(basename(f)) === want && !isDeclarationFile(f));
          }
        }
      }
      if (found) out.add(found);
    }
  }
  return out;
}
