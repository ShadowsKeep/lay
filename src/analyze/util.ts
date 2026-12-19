/**
 * Small shared helpers for the analyzer: paths, hashing, text, ignore rules.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { compareStrings } from '../model/types.js';

export const IS_WIN = process.platform === 'win32';

/** Source extensions the analyzer understands (order matters for `.d.ts` detection). */
export const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'] as const;
export const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'] as const;

/** Directory names that are never analyzed (any path segment). */
export const IGNORED_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.lay',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.expo',
  '.turbo',
  '.vercel',
  '.twenty', // Twenty app build output (.twenty/output bundles)
  // v0.2 scale defaults: agent worktrees, tool caches and generated sites
  '.worktrees',
  'worktrees',
  '.claude',
  'tmp',
  '.cache',
  'storybook-static',
  '.docusaurus',
]);

/** Multi-segment ignored path fragments (matched at any depth). */
export const IGNORED_DIR_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['ios', 'Pods'],
  ['android', 'build'],
];

/** Forward slashes, no trailing slash (except a bare drive root). */
export function toPosix(p: string): string {
  let s = p.replace(/\\/g, '/');
  if (s.length > 1 && s.endsWith('/') && !/^[A-Za-z]:\/$/.test(s)) s = s.slice(0, -1);
  return s;
}

/** Normalized absolute POSIX path (resolves `.`/`..`). */
export function absPosix(p: string): string {
  return toPosix(path.resolve(p));
}

/** Key used to compare paths: lowercased on win32. */
export function pathKey(p: string): string {
  const s = toPosix(p);
  return IS_WIN ? s.toLowerCase() : s;
}

/**
 * Root-relative POSIX path of `abs`, keeping the casing of `abs` (the on-disk file casing),
 * comparing against `root` case-insensitively on win32. Undefined if outside root.
 */
export function relativeTo(rootAbsPosix: string, abs: string): string | undefined {
  const a = toPosix(abs);
  const r = rootAbsPosix.endsWith('/') ? rootAbsPosix.slice(0, -1) : rootAbsPosix;
  const ak = IS_WIN ? a.toLowerCase() : a;
  const rk = IS_WIN ? r.toLowerCase() : r;
  if (ak === rk) return '';
  if (!ak.startsWith(rk + '/')) return undefined;
  return a.slice(r.length + 1);
}

export function sha1Hex12(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 12);
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Truncate to `max` characters (the result is at most `max` chars long). */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max - 1) + '…';
}

export function hasSourceExtension(p: string): boolean {
  const lower = p.toLowerCase();
  return SOURCE_EXTENSIONS.some((e) => lower.endsWith(e));
}

export function isDeclarationFile(p: string): boolean {
  return /\.d\.(ts|mts|cts)$/i.test(p) || /\.d\.[^/]+\.ts$/i.test(p);
}

export function isJsFile(p: string): boolean {
  const lower = p.toLowerCase();
  return JS_EXTENSIONS.some((e) => lower.endsWith(e));
}

export function isJsxLikeFile(p: string): boolean {
  const lower = p.toLowerCase();
  return lower.endsWith('.tsx') || lower.endsWith('.jsx');
}

/** Strip a source extension (".d.ts" counts as one extension). */
export function stripSourceExtension(p: string): string {
  const m = /\.d\.(ts|mts|cts)$/i.exec(p);
  if (m) return p.slice(0, -m[0].length);
  const lower = p.toLowerCase();
  for (const e of SOURCE_EXTENSIONS) if (lower.endsWith(e)) return p.slice(0, -e.length);
  return p;
}

export function basename(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i < 0 ? rel : rel.slice(i + 1);
}

export function dirname(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
}

/** Glob (`*`, `**`, `?`, `{a,b}`, `[abc]`) matched against a whole relative path. */
export function scopeGlob(pattern: string): RegExp {
  let re = '';
  let i = 0;
  let depth = 0;
  while (i < pattern.length) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        let j = i + 2;
        while (pattern[j] === '*') j++;
        const prevSlash = i === 0 || pattern[i - 1] === '/';
        if (prevSlash && pattern[j] === '/') {
          re += '(?:[^/]*/)*';
          i = j + 1;
          continue;
        }
        re += prevSlash && j === pattern.length ? '.*' : '[^/]*';
        i = j;
        continue;
      }
      re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      depth++;
      re += '(?:';
    } else if (c === '}' && depth > 0) {
      depth--;
      re += ')';
    } else if (c === ',' && depth > 0) re += '|';
    else if (c === '[') {
      const j = pattern.indexOf(']', i + 1);
      if (j < 0) re += '\\[';
      else {
        let cls = pattern.slice(i + 1, j);
        if (cls.startsWith('!')) cls = '^' + cls.slice(1);
        re += `[${cls.replace(/\\/g, '\\\\')}]`;
        i = j;
      }
    } else re += /[.+^$()|\\{}\]]/.test(c) ? `\\${c}` : c;
    i++;
  }
  try {
    return new RegExp(`^${re}$`, IS_WIN ? 'i' : '');
  } catch {
    return /^(?!)/;
  }
}

/**
 * Normalize user supplied exclude patterns: dir names ("fixtures"), path prefixes ("src/legacy", "./tmp/")
 * or globs ("*.gen.ts", or a path glob such as packages, then *, then fixtures).
 */
export function normalizeExcludes(exclude: string[] | undefined): string[] {
  if (!exclude) return [];
  const out: string[] = [];
  for (const raw of exclude) {
    let s = toPosix(raw.trim());
    s = s.replace(/^\.\//, '').replace(/\/\*\*?$/, '');
    // "**/name" means "name at any depth", which is what a slash-free entry already does; a deeper
    // glob ("**/a/*.ts") keeps its prefix.
    const rest = s.replace(/^\*\*\//, '');
    if (!rest.includes('/') || !hasGlob(rest)) s = rest;
    if (s.endsWith('/')) s = s.slice(0, -1);
    if (s) out.push(s);
  }
  return out;
}

/** A vendor/ folder holds other people's code where one of these lies beside it (PHP, Go). */
const VENDOR_MANIFESTS = ['composer.json', 'go.mod'];

/** Whether the folder segs[i] is one that a package manager filled. */
export function isVendorDir(rootAbs: string, segs: readonly string[], i: number): boolean {
  return segs[i] === 'vendor' && VENDOR_MANIFESTS.some((m) => existsSync(path.join(rootAbs, ...segs.slice(0, i), m)));
}

/**
 * True if a root-relative POSIX path is in an ignored location (never analyzed as a model file).
 * `excludes` are dir names (matched as any segment) or path prefixes (contain a "/").
 */
export function isIgnoredRel(rel: string, excludes: string[], rootAbs?: string): boolean {
  if (rel === '' || rel.startsWith('../') || rel === '..') return true;
  const segs = rel.split('/');
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i];
    if (IGNORED_DIR_NAMES.has(s)) return true;
    if (rootAbs !== undefined && isVendorDir(rootAbs, segs, i)) return true;
    for (const [a, b] of IGNORED_DIR_PAIRS) {
      if (s === a && segs[i + 1] === b && i + 1 < segs.length - 1) return true;
    }
  }
  return isExcluded(rel, excludes);
}

/** Whether the user's (normalized) exclude patterns alone rule out a file; default ignores aside. */
export function isExcluded(rel: string, excludes: string[]): boolean {
  if (!excludes.length) return false;
  const segs = rel.split('/');
  const relKey = IS_WIN ? rel.toLowerCase() : rel;
  for (const ex of excludes) {
    if (hasGlob(ex)) {
      if (globExcludes(ex, segs)) return true;
      continue;
    }
    const exKey = IS_WIN ? ex.toLowerCase() : ex;
    if (exKey.includes('/')) {
      if (relKey === exKey || relKey.startsWith(exKey + '/')) return true;
    } else {
      const segKeys = relKey.split('/');
      for (let i = 0; i < segKeys.length - 1; i++) if (segKeys[i] === exKey) return true;
      if (relKey === exKey) return true;
    }
  }
  return false;
}

/** True if a directory (root-relative) should not be descended into. */
export function isIgnoredDirRel(relDir: string, excludes: string[], rootAbs?: string): boolean {
  if (relDir === '') return false;
  return isIgnoredRel(relDir + '/x', [], rootAbs) || isExcludedDir(relDir, excludes);
}

/** Directory form of isExcluded: true when nothing under the directory is wanted. */
export function isExcludedDir(relDir: string, excludes: string[]): boolean {
  if (relDir === '') return false;
  if (isExcluded(relDir + '/x', excludes.filter((e) => !hasGlob(e)))) return true;
  const segs = relDir.split('/');
  return excludes.some((e) => hasGlob(e) && globExcludes(e, segs));
}

function hasGlob(s: string): boolean {
  // "[id]" style route segments are literal names, so brackets alone do not make a glob.
  return /[*?{]/.test(s);
}

const excludeGlobs = new Map<string, RegExp>();

/** A slash-free glob matches any segment; one with a slash matches the path or a parent dir of it. */
function globExcludes(pattern: string, segs: string[]): boolean {
  let re = excludeGlobs.get(pattern);
  if (!re) excludeGlobs.set(pattern, (re = scopeGlob(pattern)));
  if (!pattern.includes('/')) return segs.some((s) => re.test(s));
  for (let i = segs.length; i > 0; i--) if (re.test(segs.slice(0, i).join('/'))) return true;
  return false;
}

/** Test-file heuristic on the root-relative path. */
export function isTestPath(rel: string): boolean {
  const base = basename(rel);
  if (/\.(test|spec)\.[^/]+$/i.test(base)) return true;
  const segs = rel.split('/');
  segs.pop();
  return segs.some((s) => s === '__tests__' || s === 'test' || s === 'tests' || s === 'e2e');
}

/** Generated-file heuristic: looks at the first few lines. */
export function looksGenerated(text: string): boolean {
  const head = text.slice(0, 600);
  return /@generated|auto-?generated|do not edit|generated by/i.test(head);
}

export function sortedUnique(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort(compareStrings);
}

/** Line starts table for fast offset -> line/col and line text lookups. */
export class LineIndex {
  readonly starts: number[];
  constructor(readonly text: string) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 10) starts.push(i + 1);
      else if (c === 13) {
        if (text.charCodeAt(i + 1) === 10) i++;
        starts.push(i + 1);
      }
    }
    this.starts = starts;
  }
  get lineCount(): number {
    // A trailing newline does not start a new (counted) line.
    const n = this.starts.length;
    if (this.text.length === 0) return 0;
    if (n > 1 && this.starts[n - 1] === this.text.length) return n - 1;
    return n;
  }
  /** 0-based line of an offset. */
  lineOf(pos: number): number {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  /** 1-based line/col of an offset. */
  position(pos: number): { line: number; col: number } {
    const l = this.lineOf(pos);
    return { line: l + 1, col: pos - this.starts[l] + 1 };
  }
  /** Raw text of a 0-based line without its line terminator. */
  lineText(line0: number): string {
    const start = this.starts[line0] ?? this.text.length;
    let end = line0 + 1 < this.starts.length ? this.starts[line0 + 1] : this.text.length;
    while (end > start && (this.text.charCodeAt(end - 1) === 10 || this.text.charCodeAt(end - 1) === 13)) end--;
    return this.text.slice(start, end);
  }
  /** Evidence text for a 1-based line: trimmed, max 200 chars. */
  evidenceText(line1: number): string {
    return truncate(this.lineText(line1 - 1).trim(), 200);
  }
}
