/**
 * Route core shared by the UI-routing packs (expo-router, next, astro): file-system route segments,
 * href classification and matching. Pure functions: no context, no I/O.
 */
import { compareStrings } from '../../../model/types.js';

/** Stands for one run-time substitution inside a template href. */
export const HOLE = '\u0000';

export type Segment =
  | { kind: 'static'; value: string }
  /** A partly dynamic file name ("post-[id]"). */
  | { kind: 'pattern'; value: string; re: RegExp }
  | { kind: 'param'; value: string }
  /** Catch-all; optional ones also match zero segments. */
  | { kind: 'rest'; value: string; optional: boolean }
  /** "(tabs)": not part of the URL, but an href may spell it out. */
  | { kind: 'group'; value: string };

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parseSegment(raw: string, restOptional = false): Segment {
  if (/^\[\[\.\.\.[^\]]+\]\]$/.test(raw)) return { kind: 'rest', value: raw, optional: true };
  if (/^\[\.\.\.[^\]]+\]$/.test(raw)) return { kind: 'rest', value: raw, optional: restOptional };
  if (/^\[[^\]]+\]$/.test(raw)) return { kind: 'param', value: raw };
  if (/^\([^()]+\)$/.test(raw)) return { kind: 'group', value: raw };
  if (/\[[^\]]+\]/.test(raw)) return { kind: 'pattern', value: raw, re: new RegExp('^' + raw.split(/\[[^\]]+\]/).map(escapeRe).join('.+') + '$') };
  return { kind: 'static', value: raw };
}

/** A redirect or rewrite source as hosts write them: "/blog/:slug*", "/old/(.*)", "/docs/*". */
export function sourceSegments(source: string): Segment[] {
  return source
    .split('/')
    .filter(Boolean)
    .map((part): Segment => {
      const named = /^:[A-Za-z0-9_]+([*+?])?(\(.*\))?$/.exec(part);
      if (named) return named[1] === '*' || named[1] === '?' ? { kind: 'rest', value: part, optional: true } : named[1] === '+' ? { kind: 'rest', value: part, optional: false } : { kind: 'param', value: part };
      if (part.includes('(.*)') || part === '*') return { kind: 'rest', value: part, optional: true };
      if (part.includes(':')) return { kind: 'param', value: part };
      return { kind: 'static', value: part };
    });
}

/** URL path of a route: groups dropped, parameters kept in bracket form ("/profile/[id]"). */
export function routePath(segments: readonly Segment[]): string {
  return '/' + segments.filter((s) => s.kind !== 'group').map((s) => s.value).join('/');
}

export function groupedPath(segments: readonly Segment[]): string {
  return '/' + segments.map((s) => s.value).join('/');
}

export function groupsOf(segments: readonly Segment[]): string[] {
  return segments.filter((s) => s.kind === 'group').map((s) => s.value);
}

/** Schemes (https:, mailto:, myapp:) and protocol-relative URLs leave the app. */
export function isExternalHref(href: string): boolean {
  return /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href);
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Path segments of an absolute href: query, hash, empty and "." segments removed, percent-decoded. */
export function hrefSegments(href: string): string[] {
  return href
    .split(/[?#]/)[0]
    .split('/')
    .filter((s) => s !== '' && s !== '.')
    .map(decode);
}

const isGroupText = (s: string) => s.length > 2 && s.startsWith('(') && s.endsWith(')');

/** How well one href segment fits one route segment (0 = not at all). */
function weight(seg: Segment, part: string): number {
  if (seg.kind === 'group' || isGroupText(part)) return 0;
  const hole = part.indexOf(HOLE);
  if (part === HOLE) return seg.kind === 'param' ? 4 : seg.kind === 'rest' ? 3 : seg.kind === 'pattern' ? 2 : 1;
  if (hole >= 0) {
    if (seg.kind !== 'static') return seg.kind === 'param' ? 3 : 2;
    // "/password${query}": a trailing substitution after a complete name is usually a query or hash
    if (hole === part.length - 1 && seg.value === part.slice(0, hole)) return 4;
    return new RegExp('^' + part.split(HOLE).map(escapeRe).join('.*') + '$').test(seg.value) ? 1 : 0;
  }
  switch (seg.kind) {
    case 'static':
      return part === seg.value ? 4 : 0;
    case 'pattern':
      return part === seg.value ? 4 : seg.re.test(part) ? 3 : 0;
    case 'param':
      // { pathname: '/users/[id]' } names the route itself
      return /^\[\.\.\./.test(part) ? 0 : /^\[[^\]]+\]$/.test(part) ? 4 : 2;
    case 'rest':
      return /^\[\[?\.\.\./.test(part) ? 4 : 1;
  }
}

interface Fit {
  score: number[];
  catchAll: boolean;
}

/** Higher is better: segment by segment (static > parameter > catch-all), then no catch-all. */
function compareFit(a: Fit, b: Fit): number {
  for (let i = 0; i < Math.min(a.score.length, b.score.length); i++) if (a.score[i] !== b.score[i]) return a.score[i] - b.score[i];
  return Number(b.catchAll) - Number(a.catchAll);
}

function fit(route: readonly Segment[], parts: readonly string[]): Fit | undefined {
  let best: Fit | undefined;
  const take = (f: Fit) => {
    if (!best || compareFit(f, best) > 0) best = f;
  };
  const step = (r: number, p: number, score: number[], catchAll: boolean): void => {
    if (r === route.length) {
      if (p === parts.length) take({ score, catchAll });
      return;
    }
    const seg = route[r];
    if (seg.kind === 'group') {
      if (parts[p] === seg.value) step(r + 1, p + 1, [...score, 4], catchAll);
      step(r + 1, p, score, catchAll);
      return;
    }
    if (seg.kind === 'rest') {
      // "[[...x]]" left empty serves its parent path by design; so does an href naming the segment itself
      if (seg.optional) step(r + 1, p, score, catchAll || !seg.value.startsWith('[['));
      const taken: number[] = [];
      let literal = false;
      for (let q = p; q < parts.length; q++) {
        const w = weight(seg, parts[q]);
        if (!w) break;
        taken.push(w);
        literal ||= !/^\[\[?\.\.\./.test(parts[q]);
        step(r + 1, q + 1, [...score, ...taken], catchAll || literal);
      }
      return;
    }
    if (p >= parts.length) return;
    const w = weight(seg, parts[p]);
    if (w) step(r + 1, p + 1, [...score, w], catchAll);
  };
  step(0, 0, [], false);
  return best;
}

/** True when a route could continue the given literal segments. */
function startsWith(route: readonly Segment[], prefix: readonly string[]): boolean {
  const step = (r: number, p: number): boolean => {
    if (p === prefix.length) return true;
    if (r === route.length) return false;
    const seg = route[r];
    if (seg.kind === 'group') return (prefix[p] === seg.value && step(r + 1, p + 1)) || step(r + 1, p);
    if (seg.kind === 'rest') return true;
    return weight(seg, prefix[p]) > 0 && step(r + 1, p + 1);
  };
  return step(0, 0);
}

interface Entry {
  segments: readonly Segment[];
  id: string;
  /** Lower wins a tie (parallel-route slots, derived variants). */
  rank: number;
}

export type Resolution =
  /** inferred: a template, several equally good routes, or only a catch-all took the href. */
  | { kind: 'match'; ids: string[]; inferred: boolean }
  /** No route can serve it; `target` is the path without query or hash. */
  | { kind: 'unknown'; target: string }
  /** Nothing can be said (external, relative, ambiguous template, known non-page path). */
  | { kind: 'skip' };

/** The routes of one app. */
export class RouteTable {
  private readonly routes: Entry[] = [];
  private readonly fallbacks: Entry[] = [];
  private readonly known: Array<readonly Segment[]> = [];
  private readonly knownPaths = new Set<string>();
  private readonly redirects = new Map<string, string>();
  private readonly tolerated = new Set<string>();

  add(segments: readonly Segment[], id: string, rank = 0): void {
    this.routes.push({ segments, id, rank });
  }

  /** Used only when no route matches (a directory that has a layout but no index). */
  addFallback(segments: readonly Segment[], id: string): void {
    this.fallbacks.push({ segments, id, rank: 0 });
  }

  /** A path that works but has no node (redirect source, built-in route). */
  addKnown(segments: readonly Segment[]): void {
    this.known.push(segments);
  }

  /** An exact path that works (a file under public/). */
  addKnownPath(path: string): void {
    this.knownPaths.add('/' + hrefSegments(path).join('/'));
  }

  /** A literal redirect the framework applies before it looks for a route. */
  addRedirect(source: string, destination: string): void {
    this.redirects.set('/' + hrefSegments(source).join('/'), destination);
  }

  /** A path something else may handle: never reported, but a real route still takes it. */
  tolerate(path: string): void {
    this.tolerated.add('/' + hrefSegments(path).join('/'));
  }

  private best(entries: readonly Entry[], parts: readonly string[], fromGroups: readonly string[]): { ids: string[]; catchAll: boolean } | undefined {
    let top: Fit | undefined;
    let tied: Entry[] = [];
    for (const e of entries) {
      const f = fit(e.segments, parts);
      if (!f) continue;
      const order = top ? compareFit(f, top) : 1;
      if (order > 0) {
        top = f;
        tied = [e];
      } else if (order === 0) tied.push(e);
    }
    if (!top) return undefined;
    const rank = Math.min(...tied.map((e) => e.rank));
    tied = tied.filter((e) => e.rank === rank);
    // the navigator prefers the groups the user is already in
    const shared = (e: Entry) => groupsOf(e.segments).filter((g) => fromGroups.includes(g)).length;
    const most = Math.max(...tied.map(shared));
    const ids = Array.from(new Set(tied.filter((e) => shared(e) === most).map((e) => e.id))).sort(compareStrings);
    return { ids, catchAll: top.catchAll };
  }

  /** Resolve an absolute href. `template`: it contains HOLEs. `fromGroups`: route groups of the calling file. */
  resolve(href: string, template: boolean, fromGroups: readonly string[] = [], hops = 0): Resolution {
    if (!href.startsWith('/') || isExternalHref(href)) return { kind: 'skip' };
    const parts = hrefSegments(href);
    const path = '/' + parts.join('/');
    // substitutions in the query or hash do not change which route is meant
    template &&= parts.some((p) => p.includes(HOLE));
    const redirect = this.redirects.get(path);
    if (redirect !== undefined) {
      if (hops >= 3) return { kind: 'skip' };
      // a broken destination is the redirect's fault, not this call site's
      const next = this.resolve(redirect, false, fromGroups, hops + 1);
      return next.kind === 'match' ? { ...next, inferred: true } : { kind: 'skip' };
    }
    if (this.knownPaths.has(path)) return { kind: 'skip' };
    let hit = this.best(this.routes, parts, fromGroups);
    if (!hit && parts[parts.length - 1] === 'index') hit = this.best(this.routes, parts.slice(0, -1), fromGroups);
    if (hit && hit.catchAll && this.known.some((k) => fit(k, parts))) return { kind: 'skip' };
    if (hit) {
      if (template) return hit.ids.length === 1 ? { kind: 'match', ids: hit.ids, inferred: true } : { kind: 'skip' };
      return { kind: 'match', ids: hit.ids, inferred: hit.ids.length > 1 || hit.catchAll };
    }
    const dir = this.best(this.fallbacks, parts, fromGroups);
    if (dir) return { kind: 'match', ids: dir.ids, inferred: true };
    if (this.tolerated.has(path) || this.known.some((k) => fit(k, parts))) return { kind: 'skip' };
    if (template) {
      const firstHole = parts.findIndex((p) => p.includes(HOLE));
      const prefix = firstHole < 0 ? parts : parts.slice(0, firstHole);
      const possible = !prefix.length || [...this.routes, ...this.fallbacks].some((e) => startsWith(e.segments, prefix)) || this.known.some((k) => startsWith(k, prefix));
      if (possible) return { kind: 'skip' };
    }
    return { kind: 'unknown', target: path.split(HOLE).join('*') };
  }
}
