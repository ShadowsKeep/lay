/**
 * Scan scope (lay.config.json "include" / "packInclude"): root-relative directories or globs.
 * Shared by the analyzer and the System layer so "what is in scope" has exactly one definition.
 */
import { IS_WIN, scopeGlob, toPosix } from './util.js';

export { scopeGlob } from './util.js';

export interface Scope {
  /** Normalized patterns. */
  readonly patterns: readonly string[];
  /** True if the root-relative file is inside any included dir / matches any included glob. */
  file(rel: string): boolean;
  /** True if the root-relative directory can contain (or is inside) an included path. */
  dir(relDir: string): boolean;
  /** Literal directory prefixes to start walking from ('' = the root). Nested prefixes are folded. */
  readonly walkRoots: readonly string[];
}

const GLOB_CHARS = /[*?{[]/;
/** What at the end of a pattern says no more than the folder before it. */
const TAILS = ['/', '/**', '/**/*'];
const fold = (s: string): string => (IS_WIN ? s.toLowerCase() : s);

/** "./apps/web/**" -> "apps/web". '' means the whole root. */
export function normalizeScopePattern(raw: string): string {
  let p = toPosix(raw.trim());
  p = p.replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  let end = p.length;
  for (let tail: string | undefined; (tail = TAILS.find((t) => p.endsWith(t, end))); ) end -= tail.length;
  p = p.slice(0, end);
  return p === '.' || p === '**' || p === '**/*' ? '' : p;
}

/** Literal leading directory of a pattern (segments before the first glob segment). */
export function literalPrefix(pattern: string): string {
  const out: string[] = [];
  for (const seg of pattern.split('/')) {
    if (GLOB_CHARS.test(seg)) break;
    out.push(seg);
  }
  return out.join('/');
}

/**
 * Undefined when there is nothing to restrict (no patterns, or one of them names the whole root).
 * Patterns that try to escape the root ("../x") are dropped.
 */
export function createScope(patterns: readonly string[] | undefined): Scope | undefined {
  if (!patterns?.length) return undefined;
  const list: string[] = [];
  for (const raw of patterns) {
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const p = normalizeScopePattern(raw);
    if (p === '') return undefined;
    if (p === '..' || p.startsWith('../') || /^[A-Za-z]:/.test(p)) continue;
    if (!list.includes(p)) list.push(p);
  }
  const literals = list.filter((p) => !GLOB_CHARS.test(p)).map(fold);
  const globs = list.filter((p) => GLOB_CHARS.test(p)).map(scopeGlob);

  const inside = (rel: string): boolean => {
    const k = fold(rel);
    return literals.some((p) => k === p || k.startsWith(p + '/')) || globs.some((g) => g.covers(rel));
  };

  const couldContain = (relDir: string): boolean => {
    if (relDir === '') return true;
    if (inside(relDir)) return true;
    const k = fold(relDir);
    return literals.some((p) => p.startsWith(k + '/')) || globs.some((g) => g.reaches(relDir));
  };

  const prefixes = Array.from(new Set(list.map(literalPrefix))).sort();
  const walkRoots = prefixes.includes('')
    ? ['']
    : prefixes.filter((p) => !prefixes.some((q) => q !== p && fold(p).startsWith(fold(q) + '/')));

  return { patterns: list, file: inside, dir: couldContain, walkRoots };
}
