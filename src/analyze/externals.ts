/**
 * External module naming: bare specifiers and node_modules declaration paths -> `ext:<pkg>` ids.
 */
import { builtinModules } from 'node:module';
import { toPosix } from './util.js';

const BUILTINS = new Set(builtinModules.filter((m) => !m.startsWith('_')).map((m) => m.replace(/^node:/, '').split('/')[0]));

export function isBareSpecifier(spec: string): boolean {
  if (!spec) return false;
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('\\')) return false;
  if (/^[A-Za-z]:[\\/]/.test(spec)) return false; // absolute windows path
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(spec)) return false; // url
  return true;
}

export function isNodeBuiltin(name: string): boolean {
  return BUILTINS.has(name);
}

/**
 * Package name of a bare specifier: scoped = first two segments, else first segment;
 * `node:` prefix kept; bare node builtins normalized to `node:<name>`.
 */
export function packageNameOfSpecifier(spec: string): string | undefined {
  if (!isBareSpecifier(spec)) return undefined;
  if (spec.startsWith('node:')) {
    const rest = spec.slice(5).split('/')[0];
    return rest ? `node:${rest}` : undefined;
  }
  const segs = spec.split('/');
  if (spec.startsWith('@')) {
    if (segs.length < 2 || !segs[1]) return undefined;
    return `${segs[0]}/${segs[1]}`;
  }
  const first = segs[0];
  if (!first) return undefined;
  if (BUILTINS.has(first)) return `node:${first}`;
  return first;
}

/** Map an `@types/*` package name back to the real package. */
export function untypedPackageName(pkg: string): string {
  if (!pkg.startsWith('@types/')) return pkg;
  const inner = pkg.slice('@types/'.length);
  if (inner.includes('__')) {
    const [scope, name] = inner.split('__');
    return `@${scope}/${name}`;
  }
  return inner;
}

/**
 * Package name for a file under node_modules, taken from the path after the LAST `node_modules/`
 * segment. Returns undefined if the path is not inside node_modules. `@types/x` is returned as-is.
 */
export function packageNameOfNodeModulesPath(fileName: string): string | undefined {
  const p = toPosix(fileName);
  const idx = p.lastIndexOf('/node_modules/');
  if (idx < 0) return undefined;
  const rest = p.slice(idx + '/node_modules/'.length);
  const segs = rest.split('/');
  if (!segs[0]) return undefined;
  if (segs[0].startsWith('@')) {
    if (segs.length < 3) return undefined;
    return `${segs[0]}/${segs[1]}`;
  }
  if (segs.length < 2) return undefined;
  return segs[0];
}

/** Normalize an ambient module name from `declare module "fs"` / `"node:fs/promises"` to `node:fs` if builtin. */
export function nodeModuleFromAmbientName(name: string): string | undefined {
  const bare = name.replace(/^node:/, '').split('/')[0];
  if (BUILTINS.has(bare)) return `node:${bare}`;
  return undefined;
}

export function extId(pkg: string): string {
  return `ext:${pkg}`;
}

/**
 * True for a plausible npm package name ("react", "@scope/pkg", "lodash.merge").
 * Rejects bundler aliases and other non-package bare specifiers ("@/x", "~/x", "#internal", "virtual:x").
 */
export function isValidPackageName(pkg: string): boolean {
  if (pkg.startsWith('node:')) return true;
  return /^(@[A-Za-z0-9][\w.-]*\/)?[A-Za-z0-9][\w.-]*$/.test(pkg);
}

/** The DefinitelyTyped package of a package: "react" -> "@types/react", "@scope/pkg" -> "@types/scope__pkg". */
export function typesPackageName(pkg: string): string {
  if (pkg.startsWith('@')) {
    const [scope, name] = pkg.slice(1).split('/');
    return `@types/${scope}__${name}`;
  }
  return `@types/${pkg}`;
}
