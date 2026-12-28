/**
 * Several repositories in one folder are several programs. A call that does not say which server it goes to
 * is drawn into another one than its own only where the code gives a reason for it. The endpoints of the
 * caller's own repository are never held back here. Where this is too strict, packOptions.http.apiEnv names
 * the variable as an address of the folder.
 */
import { isPhoneApp } from '../../runtime/expo-config.js';
import type { Evidence, PackContext, SystemSnapshot } from '../../types.js';
import { basePrefix } from './base.js';
import type { HttpCall } from './calls.js';
import { type Endpoint, isCatchAll, matchEndpoints } from './match.js';
import { targetOf } from './target.js';
import type { Alt } from './values.js';

/** One request asked through a variable, with the paths it may have at the server. */
interface Request {
  /** As the code writes it, without what stands in front. */
  path: string;
  /** What it may be at the server. */
  paths: string[];
  method?: string;
  open?: boolean;
}

const segments = (path: string): string[] => path.split(/[?#]/)[0].split('/').filter(Boolean);

/** Known only when the code runs. */
const atRunTime = (segment: string): boolean => segment.includes('*') || segment.includes('${');

/** What is written of a segment: "latest*" is a word with something unknown glued to it, usually a query string. */
const wordOf = (segment: string): string => segment.replace(/([a-z])\*$/i, '$1');

/** Its last part is known only when the code runs: it tells where it goes by being served, not by being missing. */
function endsAtRunTime(path: string): boolean {
  const last = segments(path).at(-1);
  return !!last && atRunTime(wordOf(last));
}

/** A word of the call ("latest") sits where the route takes a value ("[id]"). A number or an id is a value. */
function wordAsValue(call: string, route: string): boolean {
  const asked = segments(call);
  const declared = segments(route);
  // the base path of the address goes in front of the call, so the two are compared from the end
  const skip = declared.length - asked.length;
  return asked.some((part, i) => {
    const word = wordOf(part);
    return declared[skip + i] !== undefined && declared[skip + i] !== word && !atRunTime(word) && !/\d/.test(word);
  });
}

export class Repositories {
  /** By repository and variable: what the code of the one asks through the other. */
  private readonly asked = new Map<string, Request[]>();
  /** By repository, variable and the other repository: may that one be the server. */
  private readonly servers = new Map<string, boolean>();

  constructor(
    private readonly ctx: PackContext,
    private readonly system: SystemSnapshot,
    calls: ReadonlyArray<{ call: HttpCall; site: Evidence }>,
  ) {
    const seen = new Set<string>();
    for (const { call, site } of calls) {
      if (call.linkless || call.unrouted) continue;
      for (const alt of call.url) {
        const target = targetOf(alt.parts);
        if (target?.kind !== 'env' || !target.path) continue;
        // a path that is not known says nothing about where it goes
        const parts = segments(target.path);
        if (parts.every(atRunTime) || (alt.open && parts.some(atRunTime))) continue;
        const key = `${ctx.repositoryFor(site.file)}\u0000${target.env}`;
        const once = `${key}\u0000${call.method ?? '*'} ${target.path}`;
        if (seen.has(once)) continue;
        seen.add(once);
        const request = { path: target.path, paths: this.pathsAt(site.file, target.env, alt, target.path), method: call.method, open: alt.open };
        const list = this.asked.get(key);
        if (list) list.push(request);
        else this.asked.set(key, [request]);
      }
    }
  }

  /**
   * What may answer a call whose server nobody names. Of another repository, not a catch-all ("/api/[...slug]"),
   * which fits every call, and not a route that would have to take a word of the path for a value.
   */
  guessable(endpoints: readonly Endpoint[], caller: string, path: string): readonly Endpoint[] {
    const own = this.ctx.repositoryFor(caller);
    return endpoints.filter((e) => this.of(e) === own || (!isCatchAll(e.path) && !wordAsValue(path, e.path)));
  }

  /**
   * What may stand behind the address in `env` for a call of `path`. One variable is one server: another
   * repository is it only where it serves more of what the caller's asks through the variable than it misses.
   * Where one written path is all there is to go by, and the caller's repository serves it as well as another
   * does, a call of that path is drawn into neither.
   */
  behind(endpoints: readonly Endpoint[], caller: string, env: string, path: string): readonly Endpoint[] {
    const own = this.ctx.repositoryFor(caller);
    const key = `${own}\u0000${env}`;
    const asked = this.asked.get(key) ?? [];
    const written = asked.filter((request) => !endsAtRunTime(request.path));
    const kept = endpoints.filter((e) => {
      const theirs = this.of(e);
      if (theirs === own) return true;
      const id = `${key}\u0000${theirs}`;
      let may = this.servers.get(id);
      if (may === undefined) {
        const routes = endpoints.filter((other) => this.of(other) === theirs);
        const served = new Set(asked.filter((request) => this.serves(routes, caller, request)));
        this.servers.set(id, (may = served.size > written.filter((request) => !served.has(request)).length));
      }
      return may;
    });
    const telling = written.length ? written : asked;
    if (!telling.length || telling.some((request) => request.path !== path)) return kept;
    const either = (mine: boolean) => this.serves(kept.filter((e) => (this.of(e) === own) === mine), caller, telling[0]);
    return either(true) && either(false) ? [] : kept;
  }

  private of(endpoint: Endpoint): string {
    return this.ctx.repositoryFor(this.system.node(endpoint.nodeId)?.file ?? '');
  }

  private serves(endpoints: readonly Endpoint[], caller: string, request: Request): boolean {
    return request.paths.some((path) => matchEndpoints(this.guessable(endpoints, caller, path), path, request.method, request.open).matches.length > 0);
  }

  /** With what is written in front of it, or for a phone app that writes nothing also with "/api". */
  private pathsAt(caller: string, env: string, alt: Alt, path: string): string[] {
    const info = this.ctx.packageFor(caller);
    const prefix = basePrefix(this.ctx, info?.dir ?? '', env, alt, path);
    if (prefix !== undefined) return [prefix + path];
    return info && isPhoneApp(info) && !path.startsWith('/api/') ? [path, `/api${path}`] : [path];
  }
}
