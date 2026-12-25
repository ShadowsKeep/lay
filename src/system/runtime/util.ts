/**
 * Shared helpers for the System runtime: POSIX paths, ignore rules, a small glob matcher, a cached
 * directory walk and line tables for exact evidence. Self-contained on purpose (no imports from
 * src/analyze, which another team edits).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Evidence } from '../../model/types.js';
import { isExcluded, isExcludedDir, isVendorDir, normalizeExcludes } from '../../analyze/util.js';
import { compareStrings } from '../../model/types.js';
import { isSecretFile } from './secrets.js';

export const IS_WIN = process.platform === 'win32';

/** Directory names never descended into (any path segment). */
export const DEFAULT_IGNORED_DIRS: ReadonlySet<string> = new Set([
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
  '.twenty',
  '.worktrees',
  'worktrees',
  '.cache',
]);

/** Two-segment ignored fragments, matched at any depth. */
export const DEFAULT_IGNORED_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['ios', 'Pods'],
  ['android', 'build'],
];

export const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'] as const;

export function toPosix(p: string): string {
  let s = p.replace(/\\/g, '/');
  if (s.length > 1 && s.endsWith('/') && !/^[A-Za-z]:\/$/.test(s)) s = s.slice(0, -1);
  return s;
}

export function absPosix(p: string): string {
  return toPosix(path.resolve(p));
}

/** Root-relative POSIX path (case-insensitive root comparison on win32), undefined if outside root. */
export function relativeTo(rootAbsPosix: string, abs: string): string | undefined {
  const a = toPosix(abs);
  const r = rootAbsPosix.endsWith('/') ? rootAbsPosix.slice(0, -1) : rootAbsPosix;
  const ak = IS_WIN ? a.toLowerCase() : a;
  const rk = IS_WIN ? r.toLowerCase() : r;
  if (ak === rk) return '';
  if (!ak.startsWith(rk + '/')) return undefined;
  return a.slice(r.length + 1);
}

export function basename(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i < 0 ? rel : rel.slice(i + 1);
}

export function dirname(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
}

/** Normalize a relative POSIX path ("a/./b/../c" -> "a/c"); may start with "../" when it escapes. */
export function normalizeRel(rel: string): string {
  const out: string[] = [];
  for (const seg of toPosix(rel).split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop();
      else out.push('..');
    } else out.push(seg);
  }
  return out.join('/');
}

/** A safe root-relative path (no absolute paths, no escaping the root). */
export function safeRel(rel: string): string | undefined {
  if (typeof rel !== 'string' || rel === '') return undefined;
  const p = toPosix(rel);
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return undefined;
  const n = normalizeRel(p);
  if (n === '' || n === '..' || n.startsWith('../')) return undefined;
  return n;
}

export function sortedUnique(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort(compareStrings);
}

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

export function isTestPath(rel: string): boolean {
  const base = basename(rel);
  if (/\.(test|spec)\.[^/]+$/i.test(base)) return true;
  const segs = rel.split('/');
  segs.pop();
  return segs.some((s) => s === '__tests__' || s === 'test' || s === 'tests' || s === 'e2e');
}

// ---------------------------------------------------------------------------------------------
// Line tables / evidence
// ---------------------------------------------------------------------------------------------

/** Offsets of line starts for 1-based line/col lookups and exact line text. */
export class LineTable {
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
    return this.starts.length;
  }
  /** Raw text of a 1-based line without its line terminator ('' when out of range). */
  lineText(line: number): string {
    if (line < 1 || line > this.starts.length) return '';
    const start = this.starts[line - 1];
    let end = line < this.starts.length ? this.starts[line] : this.text.length;
    while (end > start && (this.text.charCodeAt(end - 1) === 10 || this.text.charCodeAt(end - 1) === 13)) end--;
    return this.text.slice(start, end);
  }
  /** 1-based line/col of a 0-based offset. */
  position(offset: number): { line: number; col: number } {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - this.starts[lo] + 1 };
  }
}

/** Column (1-based) of the first non-whitespace character of a line, 1 for blank lines. */
export function firstNonSpaceCol(lineText: string): number {
  const m = /\S/.exec(lineText);
  return m ? m.index + 1 : 1;
}

export function makeEvidence(file: string, line: number, col: number, rawLine: string): Evidence {
  return { file, line, col, text: truncate(rawLine.trim(), 200) };
}

export function canonicalEvidence(e: Evidence): Evidence {
  return { file: e.file, line: e.line, col: e.col, text: e.text };
}

export function isEvidence(e: unknown): e is Evidence {
  if (!e || typeof e !== 'object') return false;
  const o = e as Record<string, unknown>;
  return (
    typeof o.file === 'string' &&
    o.file !== '' &&
    typeof o.line === 'number' &&
    Number.isFinite(o.line) &&
    o.line >= 1 &&
    typeof o.col === 'number' &&
    Number.isFinite(o.col) &&
    typeof o.text === 'string'
  );
}

// ---------------------------------------------------------------------------------------------
// Glob
// ---------------------------------------------------------------------------------------------

const REGEX_SPECIALS = /[.+^$()|\\]/;

function globSource(p: string): string {
  let re = '';
  let i = 0;
  while (i < p.length) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') {
        const prevSlash = i === 0 || p[i - 1] === '/';
        let j = i + 2;
        while (p[j] === '*') j++;
        if (prevSlash && p[j] === '/') {
          re += '(?:[^/]*/)*';
          i = j + 1;
          continue;
        }
        if (prevSlash && j === p.length) {
          re += '.*';
          i = j;
          continue;
        }
        re += '[^/]*';
        i = j;
        continue;
      }
      re += '[^/]*';
      i++;
      continue;
    }
    if (c === '?') {
      re += '[^/]';
      i++;
      continue;
    }
    if (c === '{') {
      let depth = 0;
      let j = i;
      for (; j < p.length; j++) {
        if (p[j] === '{') depth++;
        else if (p[j] === '}') {
          depth--;
          if (depth === 0) break;
        }
      }
      if (j >= p.length) {
        re += '\\{';
        i++;
        continue;
      }
      const body = p.slice(i + 1, j);
      const alts: string[] = [];
      let d = 0;
      let last = 0;
      for (let k = 0; k < body.length; k++) {
        if (body[k] === '{') d++;
        else if (body[k] === '}') d--;
        else if (body[k] === ',' && d === 0) {
          alts.push(body.slice(last, k));
          last = k + 1;
        }
      }
      alts.push(body.slice(last));
      re += '(?:' + alts.map(globSource).join('|') + ')';
      i = j + 1;
      continue;
    }
    if (c === '[') {
      const j = p.indexOf(']', i + 1);
      if (j < 0) {
        re += '\\[';
        i++;
        continue;
      }
      let cls = p.slice(i + 1, j);
      if (cls.startsWith('!')) cls = '^' + cls.slice(1);
      re += '[' + cls.replace(/\\/g, '\\\\') + ']';
      i = j + 1;
      continue;
    }
    re += REGEX_SPECIALS.test(c) ? '\\' + c : c;
    i++;
  }
  return re;
}

const globCache = new Map<string, RegExp>();

/** Compile a POSIX glob (`*`, `**`, `?`, `{a,b}`, `[abc]`) matched against a whole relative path. */
export function compileGlob(pattern: string): RegExp {
  let p = toPosix(pattern.trim());
  if (p.startsWith('./')) p = p.slice(2);
  while (p.startsWith('/')) p = p.slice(1);
  const cached = globCache.get(p);
  if (cached) return cached;
  const re = new RegExp('^' + globSource(p) + '$');
  globCache.set(p, re);
  return re;
}

export function hasGlobChars(s: string): boolean {
  return /[*?{[]/.test(s);
}

/** Matcher for one or more globs; patterns starting with "!" exclude. */
export function globMatcher(patterns: string | readonly string[]): (rel: string) => boolean {
  const list = (typeof patterns === 'string' ? [patterns] : [...patterns]).filter((p) => typeof p === 'string' && p.trim() !== '');
  const inc = list.filter((p) => !p.startsWith('!')).map(compileGlob);
  const exc = list.filter((p) => p.startsWith('!')).map((p) => compileGlob(p.slice(1)));
  return (rel: string) => inc.some((r) => r.test(rel)) && !exc.some((r) => r.test(rel));
}

// ---------------------------------------------------------------------------------------------
// Ignore rules + directory walk
// ---------------------------------------------------------------------------------------------

export interface IgnoreRules {
  /** True if a root-relative directory must not be descended into. */
  dir(relDir: string): boolean;
  /** True if a root-relative file is ignored. */
  file(rel: string): boolean;
}

/**
 * Default ignores + user excludes. Excludes mean exactly what they mean to the analyzer: a bare
 * directory name (any depth), a path prefix ("src/legacy") or a glob ("*.gen.ts").
 */
export function createIgnore(excludes: readonly string[] | undefined, rootAbs?: string): IgnoreRules {
  const user = normalizeExcludes((excludes ?? []).filter((x): x is string => typeof x === 'string'));
  const segIgnored = (segs: string[], upto: number): boolean => {
    for (let i = 0; i < upto; i++) {
      const s = segs[i];
      if (DEFAULT_IGNORED_DIRS.has(s)) return true;
      if (rootAbs !== undefined && isVendorDir(rootAbs, segs, i)) return true;
      for (const [a, b] of DEFAULT_IGNORED_PAIRS) if (s === a && segs[i + 1] === b && i + 1 < upto) return true;
    }
    return false;
  };
  return {
    dir(relDir: string): boolean {
      if (relDir === '') return false;
      const segs = relDir.split('/');
      return segIgnored(segs, segs.length) || isExcludedDir(relDir, user);
    },
    file(rel: string): boolean {
      const segs = rel.split('/');
      return segIgnored(segs, segs.length - 1) || isExcluded(rel, user);
    },
  };
}

/** The names of user map files (packs/map). */
export const MAP_FILE_GLOBS = ['**/lay.{ts,tsx,mts,cts,js,jsx,mjs,cjs}', '**/*.lay.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'];

/** Hard cap so a mis-pointed root (a home directory) cannot hang the walk. */
export const MAX_WALK_FILES = 250_000;

/**
 * Every non-ignored file under root (POSIX relative, sorted). Does not follow symlinked directories.
 * Deterministic: directory entries are sorted, never relying on fs order.
 * `onSkip` hears of every folder that is not walked for another reason than `ignore`.
 */
export function walkFiles(rootAbs: string, ignore: IgnoreRules, onLimit?: (n: number) => void, start = '', onSkip?: (relDir: string, why: 'link' | 'unreadable') => void): string[] {
  const out: string[] = [];
  const stack: string[] = [start];
  while (stack.length) {
    const relDir = stack.pop()!;
    const absDir = relDir ? path.join(rootAbs, relDir) : rootAbs;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      onSkip?.(relDir, 'unreadable');
      continue;
    }
    const dirs: string[] = [];
    for (const ent of entries) {
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      let isDir = ent.isDirectory();
      let isFile = ent.isFile();
      if (ent.isSymbolicLink()) {
        try {
          const st = fs.statSync(path.join(absDir, ent.name));
          isFile = st.isFile();
          isDir = false; // never follow symlinked directories (cycles, huge trees)
          if (st.isDirectory()) onSkip?.(rel, 'link');
        } catch {
          continue;
        }
      }
      if (isDir) {
        if (!ignore.dir(rel)) dirs.push(rel);
      } else if (isFile) {
        if (!ignore.file(rel)) out.push(rel);
        if (out.length >= MAX_WALK_FILES) {
          onLimit?.(out.length);
          return out.sort(compareStrings);
        }
      }
    }
    dirs.sort(compareStrings);
    for (let i = dirs.length - 1; i >= 0; i--) stack.push(dirs[i]);
  }
  return out.sort(compareStrings);
}

/** Read a UTF-8 text file, stripping a BOM. undefined if unreadable, or a secrets file. */
export function readTextFile(abs: string): string | undefined {
  if (isSecretFile(abs)) return undefined;
  try {
    const t = fs.readFileSync(abs, 'utf8');
    return t.charCodeAt(0) === 0xfeff ? t.slice(1) : t;
  } catch {
    return undefined;
  }
}

/** JSON.parse with a lenient fallback (comments, trailing commas) for tsconfig-style files. */
export function parseJsonLenient(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // one pass that drops comments and trailing commas outside strings; what a string holds stays as written
    const out: string[] = [];
    let comma = -1; // where in `out` a comma is that nothing but space and comments has followed
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === '"') {
        let end = i + 1;
        while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
        out.push(text.slice(i, end + 1));
        comma = -1;
        i = end + 1;
        continue;
      }
      if (c === '/' && text[i + 1] === '/') {
        while (i < text.length && text[i] !== '\n') i++;
        continue;
      }
      if (c === '/' && text[i + 1] === '*') {
        i += 2;
        while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
        i += 2;
        out.push(' ');
        continue;
      }
      if (c === ',') comma = out.length;
      else if (!/\s/.test(c)) {
        if ((c === '}' || c === ']') && comma >= 0) out[comma] = '';
        comma = -1;
      }
      out.push(c);
      i++;
    }
    return JSON.parse(out.join(''));
  }
}

/** Plain-object check (not array/null). */
export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
