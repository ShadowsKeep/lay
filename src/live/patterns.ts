/** Path patterns in the syntaxes frameworks declare routes with (contract: MatchPathPattern). */
import type { MatchPathPattern } from './types.js';

type SegmentType = 'literal' | 'param' | 'optional' | 'rest' | 'rest-optional';

export interface PatternSegment {
  type: SegmentType;
  /** Literal text, or a required extension after a parameter (":id.json"). */
  value: string;
}

export interface PatternMatch {
  /** One entry per matched path segment: literal 2, parameter 1, catch-all 0. */
  score: number[];
  /** Optional pattern segments that matched nothing. */
  skipped: number;
}

/** Normalization placeholders: they stand for something removed, so they only fit a parameter. */
const PLACEHOLDER = /^:(id|date)(\.[a-z]{2,5})?$/;
const SUFFIXED_PARAM = /^(:[A-Za-z0-9_-]+|\{[A-Za-z0-9_.-]+\}|\[[A-Za-z0-9_.-]+\])(\.[a-z0-9]{2,5})$/;

function parseSegment(segment: string): PatternSegment {
  if (segment.startsWith('[[...')) return { type: 'rest-optional', value: '' };
  if (segment.startsWith('[...') || segment.startsWith('*') || segment.startsWith('{*')) return { type: 'rest', value: '' };
  if (segment.startsWith('[[')) return { type: 'optional', value: '' };
  const suffixed = SUFFIXED_PARAM.exec(segment);
  if (suffixed) return { type: 'param', value: suffixed[2]! };
  if (segment.startsWith('[') && segment.endsWith(']')) return { type: 'param', value: '' };
  if (segment.startsWith('{') && segment.endsWith('}')) {
    return { type: segment.endsWith('+}') ? 'rest' : segment.endsWith('*}') ? 'rest-optional' : segment.endsWith('?}') ? 'optional' : 'param', value: '' };
  }
  if (segment.length > 1 && segment.startsWith(':')) {
    return { type: segment.endsWith('*') || segment.endsWith('+') ? 'rest' : segment.endsWith('?') ? 'optional' : 'param', value: '' };
  }
  return { type: 'literal', value: segment };
}

export function pathSegments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

export function parsePattern(pattern: string): PatternSegment[] {
  return pathSegments(pattern).map(parseSegment);
}

/** Higher specificity first, then fewer unused optional segments. */
export function compareMatches(a: PatternMatch, b: PatternMatch): number {
  const length = Math.max(a.score.length, b.score.length);
  for (let i = 0; i < length; i++) {
    const diff = (a.score[i] ?? -1) - (b.score[i] ?? -1);
    if (diff) return diff;
  }
  return b.skipped - a.skipped;
}

function matchFrom(segments: PatternSegment[], i: number, path: string[], j: number): PatternMatch | null {
  if (i === segments.length) return j === path.length ? { score: [], skipped: 0 } : null;
  const segment = segments[i]!;
  const observed = path[j];
  let best: PatternMatch | null = null;
  const consider = (rest: PatternMatch | null, head: number[], skipped = 0): void => {
    if (!rest) return;
    const candidate = { score: [...head, ...rest.score], skipped: rest.skipped + skipped };
    if (!best || compareMatches(candidate, best) > 0) best = candidate;
  };
  switch (segment.type) {
    case 'literal':
      if (observed === segment.value && !PLACEHOLDER.test(observed)) consider(matchFrom(segments, i + 1, path, j + 1), [2]);
      break;
    case 'param':
    case 'optional':
      if (observed !== undefined && (!segment.value || (observed.endsWith(segment.value) && observed.length > segment.value.length))) {
        consider(matchFrom(segments, i + 1, path, j + 1), [1]);
      }
      if (segment.type === 'optional') consider(matchFrom(segments, i + 1, path, j), [], 1);
      break;
    case 'rest':
    case 'rest-optional':
      for (let k = path.length; k >= (segment.type === 'rest' ? j + 1 : j); k--) {
        consider(matchFrom(segments, i + 1, path, k), new Array<number>(k - j).fill(0), k === j ? 1 : 0);
      }
      break;
  }
  return best;
}

/** A concrete (normalized) path against a declared pattern. */
export function matchPath(segments: PatternSegment[], path: string): PatternMatch | null {
  const observed = pathSegments(path);
  // ":overflow" stands for a path that was not kept.
  if (path === ':overflow') return null;
  return matchFrom(segments, 0, observed, 0);
}

/** A route template against a declared pattern: same shape, parameter names ignored. */
export function matchTemplate(segments: PatternSegment[], route: string): PatternMatch | null {
  const other = parsePattern(route);
  if (other.length !== segments.length) return null;
  const score: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i]!;
    const b = other[i]!;
    if (a.type !== b.type || a.value !== b.value) return null;
    score.push(a.type === 'literal' ? 2 : a.type === 'param' || a.type === 'optional' ? 1 : 0);
  }
  return { score, skipped: 0 };
}

export const matchPathPattern: MatchPathPattern = (pattern, path) => {
  const match = matchPath(parsePattern(pattern), path);
  return match ? { score: match.score } : null;
};
