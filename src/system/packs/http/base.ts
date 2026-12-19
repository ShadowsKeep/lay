/**
 * The base address is part of the path: `${API}/widgets` with API ending "/api" reaches /api/widgets.
 * It is read from what the repo writes down (the `??` default, eas.json build profiles, extra of the
 * app config) and, for a phone app that writes nothing, guessed as "" or "/api".
 *
 * No TypeScript value import: the "expo" library pack bundles this.
 */
import { readEasProfiles, readExpoConfig } from '../../runtime/expo-config.js';
import type { PackContext } from '../../types.js';
import { type Endpoint, type Match, matchEndpoints } from './match.js';
import { type Alt, keyOf } from './values.js';

/** The path of a written base address: "https://host/api/" -> "/api". undefined when it is none. */
function basePath(value: string): string | undefined {
  const text = value.trim();
  const found = /^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#]*(.*)$/i.exec(text) ?? /^(\/.*)$/.exec(text);
  return found ? found[1].split(/[?#]/)[0].replace(/\/{2,}/g, '/').replace(/\/+$/, '') : undefined;
}

/** Every path the written values of `env` put before `callPath`. */
function written(ctx: PackContext, packageDir: string, env: string, alt: Alt, callPath: string): Set<string> {
  const out = new Set<string>();
  const add = (value: string | undefined) => {
    const path = value === undefined ? undefined : basePath(value);
    if (path !== undefined) out.add(path);
  };
  // the `??` default is the whole URL with the default in place
  const whole = alt.fallback ? basePath(keyOf(alt.fallback)) : undefined;
  const call = callPath.replace(/\/+$/, '');
  if (whole !== undefined && whole.endsWith(call)) out.add(whole.slice(0, whole.length - call.length));
  for (const profile of readEasProfiles(ctx, packageDir)) add(profile.env[env]);
  if (env.startsWith('extra.')) {
    const extra = readExpoConfig(ctx, packageDir).extra[env.slice('extra.'.length)];
    if (extra?.kind === 'written') add(extra.value);
  }
  return out;
}

/** The path written values of `env` put before a call path: "" or "/api"; undefined when nothing is written or they disagree. */
export function basePrefix(ctx: PackContext, packageDir: string, env: string, alt: Alt, callPath: string): string | undefined {
  const all = written(ctx, packageDir, env, alt, callPath);
  return all.size === 1 ? [...all][0] : undefined;
}

/** Endpoints a call through `env` can mean, with the base rules applied. */
export function matchThroughBase(
  ctx: PackContext,
  packageDir: string,
  env: string,
  alt: Alt,
  callPath: string,
  method: string | undefined,
  endpoints: readonly Endpoint[],
  guessApi: boolean,
): { match?: Match; path: string } {
  const all = written(ctx, packageDir, env, alt, callPath);
  // the builds reach different paths: none of them is the call
  if (all.size > 1) return { path: callPath };
  const prefix = basePrefix(ctx, packageDir, env, alt, callPath);
  const paths = prefix !== undefined ? [prefix + callPath] : guessApi && !callPath.startsWith('/api/') ? [callPath, `/api${callPath}`] : [callPath];
  const found = paths.flatMap((path) => matchEndpoints(endpoints, path, method, alt.open).matches.map((match) => ({ match, path })));
  if (found.length === 1) return found[0];
  if (found.length > 1) ctx.log(`${callPath} matches ${found.length} endpoints; not linked`);
  return { path: callPath };
}
