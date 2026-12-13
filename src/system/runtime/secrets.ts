/**
 * Files that hold real secrets, recognised by name. The System layer never opens them, whatever a
 * pack, a declarative rule or a config option asks for: environment files (.env, .env.local,
 * prod.env, .dev.vars, .envrc), private keys and key stores, and credential files. Committed
 * templates (*.example, *.sample, *.template, example.env) stay readable.
 *
 * This guards the PackContext file reads. A code pack that imports node:fs itself runs outside it.
 */
import * as fs from 'node:fs';

/** `.env.example`, `env.sample`, `credentials.template.json`, `example.env`. */
const TEMPLATE = /\.(example|sample|template)(\.(json|jsonc|ya?ml|toml|ini|txt|properties))?$|(^|\.)(example|sample|template)\.env$/;

/** Source code is never a secrets file by name (`env.ts`, `server.env.ts`, `credentials.ts`). */
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

const ENV_FILE: readonly RegExp[] = [
  /^\.env($|[._-])/, // .env, .env.local, .env-production (also .env.js and the like)
  /^\.envrc$/,
  /^\.dev\.vars($|\.)/,
];

const SECRET_FILE: readonly RegExp[] = [
  /\.env$/, // prod.env, stack.env
  /\.env\.(local|production|prod|development|dev|staging|stage|test|live|secrets?)(\.local)?$/,
  /^env\.(local|production|prod|development|staging|secrets?)$/,
  /\.(pem|key|p8|p12|pfx|ppk|jks|keystore|kdbx|gpg|asc)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$)/,
  /^([._]netrc|\.npmrc|\.yarnrc\.yml|\.pypirc|\.git-credentials|\.htpasswd|\.pgpass|credentials)$/,
  /^\.?(secrets?|credentials?|service[-_.]?account[\w-]*|client[-_]secret[\w-]*)(\.[\w-]+)*\.(json|jsonc|ya?ml|toml|ini|txt|properties)$/,
  /\.(tfvars|tfstate)(\.backup)?$/,
];

/**
 * The file name a path opens: lower case, without the parts Windows ignores (trailing dots and
 * spaces) or reads as an NTFS stream (".env::$DATA").
 */
function fileName(path: string): string {
  const base = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  return base.split(':')[0].replace(/[. ]+$/, '').toLowerCase();
}

/** True when the name of `path` says it holds real secrets. Looks at the name only. */
export function isSecretName(path: string): boolean {
  const name = fileName(path);
  if (ENV_FILE.some((r) => r.test(name))) return !TEMPLATE.test(name);
  if (TEMPLATE.test(name) || SOURCE.test(name)) return false;
  return SECRET_FILE.some((r) => r.test(name));
}

/** `isSecretName` of the path, or of the file it really is (a link or a Windows short name). */
export function isSecretFile(abs: string): boolean {
  if (isSecretName(abs)) return true;
  try {
    return isSecretName(fs.realpathSync.native(abs));
  } catch {
    return false; // does not exist: nothing to read
  }
}
