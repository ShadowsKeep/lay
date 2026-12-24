/**
 * The last look at a package before its name leaves this computer. A mistake anywhere else in lay could put a
 * path or an address where a name belongs: only what looks like a public package in a version gets through.
 */
import type { Question } from './types.js';
import { normalizeComposer } from './versions/composer.js';
import { isExactNpm } from './versions/npm.js';

const NPM_NAME = /^(?:@[a-z0-9~_-][a-z0-9._~-]*\/)?[a-z0-9~_-][a-z0-9._~-]*$/i;
const PHP_NAME = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
const PHP_VERSION = /^\d[0-9A-Za-z.+_-]*$/;
const MAX_NAME = 214;
const MAX_VERSION = 100;

/** Why this may not be sent, or undefined when it may. */
export function whyNotSendable({ ecosystem, name, version }: Question): 'name' | 'version' | undefined {
  if (name.length > MAX_NAME || !(ecosystem === 'npm' ? NPM_NAME : PHP_NAME).test(name)) return 'name';
  if (version.length > MAX_VERSION) return 'version';
  if (ecosystem === 'npm') return isExactNpm(version) ? undefined : 'version';
  const normal = PHP_VERSION.test(version) ? normalizeComposer(version) : undefined;
  return normal === undefined || normal.includes('.9999999') ? 'version' : undefined;
}
