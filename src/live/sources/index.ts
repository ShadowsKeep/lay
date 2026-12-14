/** Source registry: builtins and local modules are loaded on demand, so a missing one is just unavailable. */
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isStoreFile } from '../../system/kit/where.js';
import type { LiveSource } from '../types.js';

export const BUILTIN_SOURCES: readonly string[] = ['ingest', 'otlp', 'logfile', 'proxy', 'twenty'];

export class SourceUnavailableError extends Error {
  override name = 'SourceUnavailableError';
}

function isSource(value: unknown): value is LiveSource {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<LiveSource>;
  return (
    typeof s.name === 'string' &&
    typeof s.description === 'string' &&
    (s.start === undefined || typeof s.start === 'function') &&
    (s.pull === undefined || typeof s.pull === 'function')
  );
}

/** A builtin name, or a module path relative to `baseDir` whose default export is a LiveSource. */
export async function loadSource(name: string, baseDir: string): Promise<LiveSource> {
  const builtin = BUILTIN_SOURCES.includes(name);
  const specifier = builtin ? `./${name}.js` : pathToFileURL(path.resolve(baseDir, name)).href;
  if (!builtin && isStoreFile(path.resolve(baseDir, name))) {
    throw new SourceUnavailableError(`source "${name}" is a file of an installed kit, which lay runs only as a pack, after "lay kit trust"`);
  }
  let mod: Record<string, unknown>;
  try {
    mod = (await import(/* @vite-ignore */ specifier)) as Record<string, unknown>;
  } catch (err) {
    throw new SourceUnavailableError(`source "${name}" could not be loaded: ${(err as Error).message.split('\n')[0]}`, { cause: err });
  }
  const source = builtin ? mod[`${name}Source`] : mod.default;
  if (!isSource(source)) throw new SourceUnavailableError(`source "${name}" does not export a LiveSource`);
  return source;
}
