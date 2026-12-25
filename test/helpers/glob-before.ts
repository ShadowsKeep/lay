/**
 * How "include" and "exclude" were matched up to 0.6.1, with regular expressions. Kept as it was, only to compare the
 * matcher of today with it: never give it a pattern that is made to be slow.
 */
import { toPosix } from '../../src/analyze/util.js';

/** The regular expression a pattern became. */
export function scopeGlob(pattern: string, ignoreCase: boolean): RegExp {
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
    } else re += /[.+^$()|\\{}\]]/.test(c!) ? `\\${c}` : c;
    i++;
  }
  try {
    return new RegExp(`^${re}$`, ignoreCase ? 'i' : '');
  } catch {
    return /^(?!)/;
  }
}

export function normalizeScopePattern(raw: string): string {
  let p = toPosix(raw.trim());
  p = p.replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  for (;;) {
    const next = p.replace(/\/\*\*(\/\*)?$/, '').replace(/\/+$/, '');
    if (next === p) break;
    p = next;
  }
  return p === '.' || p === '**' || p === '**/*' ? '' : p;
}

const GLOB_CHARS = /[*?{[]/;

/** `file` and `dir` of the scope of one pattern, or undefined when it names the whole root. */
export function createScope(raw: string, ignoreCase: boolean): { file(rel: string): boolean; dir(relDir: string): boolean } | undefined {
  const fold = (s: string): string => (ignoreCase ? s.toLowerCase() : s);
  const p = normalizeScopePattern(raw);
  if (p === '') return undefined;
  const list = p === '..' || p.startsWith('../') || /^[A-Za-z]:/.test(p) ? [] : [p];
  const literals = list.filter((x) => !GLOB_CHARS.test(x)).map(fold);
  const globs = list.filter((x) => GLOB_CHARS.test(x)).map((x) => ({ re: scopeGlob(x, ignoreCase), segs: x.split('/') }));

  const inside = (rel: string): boolean => {
    const k = fold(rel);
    if (literals.some((x) => k === x || k.startsWith(x + '/'))) return true;
    if (!globs.length) return false;
    let prefix = rel;
    for (;;) {
      if (globs.some((g) => g.re.test(prefix))) return true;
      const i = prefix.lastIndexOf('/');
      if (i < 0) return false;
      prefix = prefix.slice(0, i);
    }
  };

  const couldContain = (relDir: string): boolean => {
    if (relDir === '') return true;
    if (inside(relDir)) return true;
    const k = fold(relDir);
    if (literals.some((x) => x.startsWith(k + '/'))) return true;
    const dsegs = relDir.split('/');
    return globs.some((g) => {
      for (let i = 0; i < dsegs.length; i++) {
        const seg = g.segs[i];
        if (seg === undefined) return false;
        if (seg === '**' || (seg.includes('{') && !seg.includes('}'))) return true;
        if (!scopeGlob(seg, ignoreCase).test(dsegs[i]!)) return false;
      }
      return g.segs.length > dsegs.length;
    });
  };
  return { file: inside, dir: couldContain };
}

const hasGlob = (s: string): boolean => /[*?{]/.test(s);

function globExcludes(pattern: string, segs: string[], ignoreCase: boolean): boolean {
  const re = scopeGlob(pattern, ignoreCase);
  if (!pattern.includes('/')) return segs.some((s) => re.test(s));
  for (let i = segs.length; i > 0; i--) if (re.test(segs.slice(0, i).join('/'))) return true;
  return false;
}

export function isExcluded(rel: string, excludes: string[], ignoreCase: boolean): boolean {
  if (!excludes.length) return false;
  const segs = rel.split('/');
  const relKey = ignoreCase ? rel.toLowerCase() : rel;
  for (const ex of excludes) {
    if (hasGlob(ex)) {
      if (globExcludes(ex, segs, ignoreCase)) return true;
      continue;
    }
    const exKey = ignoreCase ? ex.toLowerCase() : ex;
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

export function isExcludedDir(relDir: string, excludes: string[], ignoreCase: boolean): boolean {
  if (relDir === '') return false;
  if (isExcluded(relDir + '/x', excludes.filter((e) => !hasGlob(e)), ignoreCase)) return true;
  const segs = relDir.split('/');
  return excludes.some((e) => hasGlob(e) && globExcludes(e, segs, ignoreCase));
}
