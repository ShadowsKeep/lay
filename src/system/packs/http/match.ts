/** Which registered endpoint does a call path reach? */
import type { SystemSnapshot } from '../../types.js';

export type Endpoint = SystemSnapshot['endpoints'][number];

export interface Match {
  endpoint: Endpoint;
  /** Every segment matched by name: no parameter or catch-all was involved. */
  literal: boolean;
}

const segments = (path: string): string[] => path.split(/[?#]/)[0].split('/').filter(Boolean);

type Pattern = { t: 'lit'; v: string } | { t: 'param' } | { t: 'rest'; min: number };

function pattern(segment: string): Pattern {
  if (/^\[\[\.\.\..*\]\]$/.test(segment)) return { t: 'rest', min: 0 };
  if (/^\[\.\.\..*\]$/.test(segment) || segment === '*' || segment === '**' || /^:.*\+$/.test(segment)) return { t: 'rest', min: 1 };
  if (/^:.*\*$/.test(segment)) return { t: 'rest', min: 0 };
  if (/^\[.*\]$|^\{.*\}$|^:/.test(segment)) return { t: 'param' };
  return { t: 'lit', v: segment };
}

/** Does it take any number of segments somewhere: "/api/[...slug]"? */
export const isCatchAll = (path: string): boolean => segments(path).some((s) => pattern(s).t === 'rest');

/** A call segment that is only known at run time. */
const dynamic = (segment: string): boolean => segment.includes('*') || segment.includes('${');

/**
 * Which declared segment each call segment is matched by. A catch-all takes what the segments after
 * it leave over, so "/[...slug]/index.md" still needs "index.md" at the end. undefined = no match.
 */
function align(call: readonly string[], declared: readonly Pattern[]): Array<[Pattern, string]> | undefined {
  const rest = declared.findIndex((p) => p.t === 'rest');
  const head = rest < 0 ? declared : declared.slice(0, rest);
  const tail = rest < 0 ? [] : declared.slice(rest + 1);
  const left = call.length - head.length - tail.length;
  if (rest < 0 ? left !== 0 : left < (declared[rest] as { min: number }).min) return undefined;
  return [
    ...head.map((p, i): [Pattern, string] => [p, call[i]]),
    ...tail.map((p, i): [Pattern, string] => [p, call[call.length - tail.length + i]]),
  ];
}

/** Higher is more specific; undefined = no match. */
function score(call: readonly string[], declared: readonly string[], open: boolean): { score: number; literal: boolean } | undefined {
  const patterns = declared.map(pattern);
  const aligned = align(call, patterns);
  if (!aligned) return undefined;
  let points = 0;
  let exact = !patterns.some((p) => p.t === 'rest');
  for (const [p, part] of aligned) {
    if (p.t === 'lit') {
      // "/users/*" does not reach "/users/me": a run-time value is not a fixed word
      if (part !== p.v) return undefined;
      points += 2;
    } else {
      // a value that may be a path is not one segment's worth of parameter
      if (open && dynamic(part)) return undefined;
      points += 1;
      exact = false;
    }
  }
  return { score: points, literal: exact };
}

export interface MatchResult {
  matches: Match[];
  /** The path is served, but not with this method. */
  wrongMethod: boolean;
}

/**
 * The most specific endpoints serving `path` (several = ambiguous). Catch-alls with nothing fixed in
 * front of them ("*", "/[...slug]") are never matched: they would swallow every call. `open`: a
 * parameter nobody bound supplies part of the path.
 */
export function matchEndpoints(endpoints: readonly Endpoint[], path: string, method: string | undefined, open = false): MatchResult {
  const call = segments(path);
  if (!call.length || call.every(dynamic)) return { matches: [], wrongMethod: false };
  // "orders*": a word with something unknown glued to it, usually a query string
  const word = /^([^*$]+)\*$/.exec(call[call.length - 1])?.[1];
  if (word !== undefined) {
    // unless that something may be a path of its own
    if (open) return { matches: [], wrongMethod: false };
    // the route written as the word wins over one that takes anything there
    const named = endpoints.filter((e) => segments(e.path).at(-1) === word);
    const written = best(named, [...call.slice(0, -1), word], method, false);
    if (written.matches.length) return { matches: written.matches.map((m) => ({ ...m, literal: false })), wrongMethod: false };
  }
  return best(endpoints, call, method, open);
}

function best(endpoints: readonly Endpoint[], call: readonly string[], method: string | undefined, open: boolean): MatchResult {
  let wrongMethod = false;
  let top = -1;
  let matches: Match[] = [];
  for (const endpoint of endpoints) {
    const declared = segments(endpoint.path);
    if (declared.length && !declared.some((s) => pattern(s).t === 'lit')) continue;
    const hit = score(call, declared, open);
    if (!hit) continue;
    const allowed = endpoint.method === '*' || method === undefined || endpoint.method === method || (method === 'HEAD' && endpoint.method === 'GET');
    if (!allowed) {
      wrongMethod = true;
      continue;
    }
    const points = hit.score * 2 + (endpoint.method === method ? 1 : 0);
    if (points > top) {
      top = points;
      matches = [];
    }
    if (points === top && !matches.some((m) => m.endpoint.nodeId === endpoint.nodeId)) matches.push({ endpoint, literal: hit.literal });
  }
  return { matches, wrongMethod: wrongMethod && !matches.length };
}

/** Would some endpoint serve the path if its run-time segments took the right values? */
export function couldServe(endpoints: readonly Endpoint[], path: string): boolean {
  const call = segments(path);
  return endpoints.some((endpoint) => {
    const aligned = align(call, segments(endpoint.path).map(pattern));
    return !!aligned && aligned.every(([p, part]) => p.t !== 'lit' || part === p.v || dynamic(part));
  });
}
