/**
 * Workspace package specifiers ("@org/lib", "@org/lib/sub") resolved to the package's SOURCE
 * without node_modules: package.json `exports` (subpath -> target) or `types`/`module`/`main`,
 * then `dist/...` output paths mapped back to `src/...`, falling back to `src/<subpath>` and `src/index`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { packageNameOfSpecifier } from './externals.js';
import type { PackageIndex } from './routes.js';

/**
 * - `file`: absolute POSIX path of the source file the specifier names.
 * - `declared`: the package declares the subpath (or it is the package root) but no source file was found
 *   (build output only, unusual layout): not a broken link we can prove.
 * - `missing`: the package does not export the subpath and no file matches it.
 */
export type WorkspaceResolution = { kind: 'file'; abs: string } | { kind: 'declared' } | { kind: 'missing' };

const OUTPUT_DIRS = new Set(['dist', 'build', 'lib', 'out', 'esm', 'cjs', 'es', 'module', 'commonjs', 'types', 'typings']);
const OUTPUT_EXT = /\.(d\.ts|d\.mts|d\.cts|mjs|cjs|js|jsx|ts|tsx|mts|cts)$/i;
const SOURCE_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const INDEX_EXTS = ['.ts', '.tsx', '.js', '.jsx'];

function isFile(abs: string): boolean {
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

/** The declaration files a target path can name ("Calendar" -> Calendar.d.ts, Calendar/index.d.ts). */
function declarationCandidates(target: string): string[] {
  const t = target.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '');
  if (!t || t.startsWith('../') || t.startsWith('/')) return [];
  return /\.d\.ts$/i.test(t) ? [t] : [`${t}.d.ts`, `${t}/index.d.ts`];
}

/** Every string target inside an exports condition object, `types`/`source` conditions first. */
function conditionTargets(v: unknown, out: string[]): void {
  if (typeof v === 'string') {
    out.push(v);
    return;
  }
  if (Array.isArray(v)) {
    for (const x of v) conditionTargets(x, out);
    return;
  }
  if (v && typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>);
    const first = entries.filter(([k]) => k === 'source' || k === 'types' || k === 'typings');
    const rest = entries.filter(([k]) => !(k === 'source' || k === 'types' || k === 'typings'));
    for (const [, x] of [...first, ...rest]) conditionTargets(x, out);
  }
}

export class WorkspaceIndex {
  /** package name -> root-relative package dir */
  readonly byName = new Map<string, string>();
  private readonly cache = new Map<string, WorkspaceResolution | null>();
  private readonly otherNames = new Set<string>();

  constructor(
    private readonly rootAbs: string,
    packageDirs: string[],
    private readonly pkgs: PackageIndex,
    /** Workspace packages outside the scan scope: known by name, never resolved. */
    outsideDirs: string[] = [],
  ) {
    for (const dir of packageDirs) {
      const name = pkgs.at(dir)?.name;
      if (name && !this.byName.has(name)) this.byName.set(name, dir);
    }
    for (const dir of outsideDirs) {
      const name = pkgs.at(dir)?.name;
      if (name) this.otherNames.add(name);
    }
  }

  /** A workspace package name, whether or not the package is in scope. */
  isName(pkgName: string): boolean {
    return this.byName.has(pkgName) || this.otherNames.has(pkgName);
  }

  has(pkgName: string): boolean {
    return this.byName.has(pkgName);
  }

  /** Undefined when the specifier is not a workspace package specifier. */
  resolve(spec: string): WorkspaceResolution | undefined {
    const pkgName = packageNameOfSpecifier(spec);
    if (!pkgName) return undefined;
    const dir = this.byName.get(pkgName);
    if (dir === undefined) return undefined;
    const hit = this.cache.get(spec);
    if (hit !== undefined) return hit ?? undefined;
    const subpath = spec.slice(pkgName.length);
    let r = this.resolveIn(dir, subpath, (t) => this.sourceCandidates(t));
    // No source file answers: a types package holds declarations only. A pass of its own, so that a
    // declaration (often build output) never wins over source that another entry leads to.
    if (r.kind === 'missing') {
      const declaration = this.resolveIn(dir, subpath, declarationCandidates);
      if (declaration.kind === 'file') r = declaration;
    }
    this.cache.set(spec, r);
    return r;
  }

  private resolveIn(dir: string, subpath: string, candidates: (target: string) => string[]): WorkspaceResolution {
    const pkgAbs = dir ? `${this.rootAbs}/${dir}` : this.rootAbs;
    const json = this.pkgs.at(dir)?.json ?? {};
    const sub = subpath === '' ? '.' : `.${subpath}`;
    const tried = new Set<string>();
    const probe = (rel: string): string | undefined => {
      for (const c of candidates(rel)) {
        if (tried.has(c)) continue;
        tried.add(c);
        const abs = path.posix.join(pkgAbs, c);
        if (isFile(abs)) return abs;
      }
      return undefined;
    };

    const exportsField = json.exports;
    let declared = sub === '.';
    if (exportsField !== undefined && exportsField !== null) {
      const map: Record<string, unknown> =
        typeof exportsField === 'object' && !Array.isArray(exportsField) && Object.keys(exportsField).some((k) => k.startsWith('.'))
          ? (exportsField as Record<string, unknown>)
          : { '.': exportsField };
      let entry: unknown;
      let capture: string | undefined;
      if (Object.prototype.hasOwnProperty.call(map, sub)) entry = map[sub];
      else {
        // longest matching wildcard pattern wins
        const keys = Object.keys(map)
          .filter((k) => k.includes('*'))
          .sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
        for (const k of keys) {
          const star = k.indexOf('*');
          const pre = k.slice(0, star);
          const post = k.slice(star + 1);
          if (sub.startsWith(pre) && sub.endsWith(post) && sub.length >= pre.length + post.length) {
            entry = map[k];
            capture = sub.slice(pre.length, sub.length - post.length);
            break;
          }
        }
      }
      if (entry === undefined || entry === null) {
        // Not exported. Bundlers without exports support still find real files: only "missing" if none exists.
        const f = sub === '.' ? probe('src/index') ?? probe('index') : probe(`src/${subpath.slice(1)}`) ?? probe(subpath.slice(1));
        return f ? { kind: 'file', abs: f } : { kind: 'missing' };
      }
      declared = true;
      const targets: string[] = [];
      conditionTargets(entry, targets);
      for (const t of targets) {
        const f = probe(capture !== undefined ? t.split('*').join(capture) : t);
        if (f) return { kind: 'file', abs: f };
      }
    }
    if (sub === '.') {
      for (const k of ['source', 'types', 'typings', 'module', 'main']) {
        const v = json[k];
        if (typeof v === 'string' && v) {
          const f = probe(v);
          if (f) return { kind: 'file', abs: f };
        }
      }
      const f = probe('src/index') ?? probe('index');
      return f ? { kind: 'file', abs: f } : { kind: 'declared' };
    }
    const rest = subpath.slice(1);
    const f = probe(`src/${rest}`) ?? probe(rest);
    if (f) return { kind: 'file', abs: f };
    return declared ? { kind: 'declared' } : { kind: 'missing' };
  }

  /** Package-relative candidate files for a target path ("./dist/index.d.ts" -> src/index.ts, ...). */
  private sourceCandidates(target: string): string[] {
    let t = target.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!t || t.startsWith('../') || t.startsWith('/')) return [];
    if (t.endsWith('/')) t = t.slice(0, -1);
    const out: string[] = [];
    const stems: string[] = [];
    const m = OUTPUT_EXT.exec(t);
    const stem = m ? t.slice(0, -m[0].length) : t;
    if (m && !/^d\./i.test(m[1]) && SOURCE_EXTS.includes(`.${m[1].toLowerCase()}`)) out.push(t);
    stems.push(stem);
    const segs = stem.split('/');
    let i = 0;
    while (i < segs.length - 1 && OUTPUT_DIRS.has(segs[i])) i++;
    if (i > 0) {
      const inner = segs.slice(i).join('/');
      stems.push(`src/${inner}`, inner);
    }
    for (const s of stems) {
      for (const e of SOURCE_EXTS) out.push(s + e);
      for (const e of INDEX_EXTS) out.push(`${s}/index${e}`);
    }
    return out;
  }
}
