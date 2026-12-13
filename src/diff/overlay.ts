/**
 * The ref's folder sees the project's node_modules, in memory only: no junction or symlink is created.
 *
 * While mounted, the synchronous *read* functions of `fs` answer a path `<ref folder>/.../node_modules/...`
 * with the same path below the repository. Both sides of a diff then resolve imports and types from the same
 * installed packages and keep the same folder shape. Every other path, and every write, is left alone, so
 * the rest of the process is not affected.
 */
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { segmentsBelow } from './git.js';

interface Mount {
  /** The folder the ref was written to. */
  virtual: string;
  /** The repository it was read from. */
  real: string;
  /** Repository paths already resolved (null: nothing there). TypeScript probes many missing files. */
  resolved: Map<string, string | null>;
}

type AnyFn = (...args: unknown[]) => unknown;

/** Folders that hold build output or generated code, usually untracked. */
const OUTPUT_DIRS = new Set(['dist', 'build', 'lib', 'out', 'esm', 'cjs', 'es', 'module', 'commonjs', 'types', 'typings', 'generated', '__generated__']);

// The CommonJS object of `fs`: TypeScript calls through it, and syncBuiltinESMExports() carries the change
// to `import * as fs`.
const cfs = createRequire(import.meta.url)('node:fs') as Record<string, AnyFn> & { constants: { W_OK: number } };

const mounts = new Set<Mount>();
let uninstall: (() => void) | undefined;

const MENTIONS = /node_modules/i;

function isNodeModules(segment: string): boolean {
  return process.platform === 'win32' ? segment.toLowerCase() === 'node_modules' : segment === 'node_modules';
}

function install(sys: { realpath?: (p: string) => string }): () => void {
  const names = ['existsSync', 'statSync', 'lstatSync', 'readFileSync', 'readdirSync', 'accessSync', 'realpathSync'] as const;
  const original = Object.fromEntries(names.map((n) => [n, cfs[n]])) as Record<(typeof names)[number], AnyFn>;
  const originalNative = (cfs.realpathSync as AnyFn & { native: AnyFn }).native;
  const exists = (p: string): boolean => original.existsSync(p) as boolean;

  const mountOf = (p: string): { mount: Mount; segments: string[] } | undefined => {
    const abs = path.resolve(p);
    for (const mount of mounts) {
      const segments = segmentsBelow(mount.virtual, abs);
      if (segments) return { mount, segments };
    }
    return undefined;
  };

  /** `p` with links followed. For a link that leads nowhere (its folder was deleted): where it points. */
  const follow = (p: string): string | null => {
    try {
      if (exists(p)) return originalNative(p) as string;
      const stat = original.lstatSync(p, { throwIfNoEntry: false }) as { isSymbolicLink(): boolean } | undefined;
      return stat?.isSymbolicLink() ? path.resolve(path.dirname(p), cfs.readlinkSync(p) as string) : null;
    } catch {
      return null;
    }
  };

  /** Like realpath, but also for what was deleted since the ref: it still belongs where its folder leads. */
  const realOf = (mount: Mount, target: string): string | undefined => {
    const rest: string[] = [];
    for (let p = target; ; p = path.dirname(p)) {
      let found = mount.resolved.get(p);
      if (found === undefined) mount.resolved.set(p, (found = follow(p)));
      if (found !== null) return path.join(found, ...rest);
      if (path.dirname(p) === p) return undefined;
      rest.unshift(path.basename(p));
    }
  };

  /**
   * A dependency that links back into the repository (a workspace package) is read from the ref's folder, also
   * where the ref has no such file: the working tree must not answer for it. The one exception is an output
   * folder the ref does not have at all (untracked build output), which both sides then share.
   */
  const refCopy = (mount: Mount, target: string): string | undefined => {
    const resolved = realOf(mount, target);
    const back = resolved === undefined ? undefined : segmentsBelow(mount.real, resolved);
    if (!back || back.some(isNodeModules)) return undefined;
    const lacking = back.findIndex((_, i) => !exists(path.join(mount.virtual, ...back.slice(0, i + 1))));
    if (lacking >= 0 && OUTPUT_DIRS.has(back[lacking])) {
      const folder = path.join(mount.real, ...back.slice(0, lacking + 1));
      const stat = original.statSync(folder, { throwIfNoEntry: false }) as { isDirectory(): boolean } | undefined;
      // A folder with its own package.json is a package added since, not output.
      if (stat?.isDirectory() && !exists(path.join(folder, 'package.json'))) return undefined;
    }
    return path.join(mount.virtual, ...back);
  };

  /** Where to read `p` from. */
  const toReal = (p: unknown, followLinks = true): unknown => {
    if (typeof p !== 'string' || !MENTIONS.test(p)) return p;
    const hit = mountOf(p);
    if (!hit) return p;
    const { mount, segments } = hit;
    const at = segments.findIndex(isNodeModules);
    // Only below a folder the ref has, and only when the project has packages there.
    if (at < 0 || !exists(path.join(mount.virtual, ...segments.slice(0, at))) || !exists(path.join(mount.real, ...segments.slice(0, at + 1)))) return p;
    const target = path.join(mount.real, ...segments);
    return (followLinks ? refCopy(mount, target) : undefined) ?? target;
  };

  /**
   * A resolved path back inside the repository is reported at the same place below the ref's folder: the
   * folder then has the shape of the working tree, and a package is only seen as linked where it is linked.
   */
  const toVirtual = (requested: string, resolved: string): string => {
    const mount = mountOf(requested)?.mount;
    if (!mount || segmentsBelow(mount.virtual, resolved)) return resolved;
    const back = segmentsBelow(mount.real, resolved);
    if (!back) return resolved; // a package store outside the repository: the same on both sides
    const at = back.findIndex(isNodeModules);
    const present = at < 0 ? exists(path.join(mount.virtual, ...back)) : exists(path.join(mount.virtual, ...back.slice(0, at)));
    return present ? path.join(mount.virtual, ...back) : resolved;
  };

  const realpathWith = (impl: AnyFn): AnyFn => {
    return (p: unknown, options?: unknown) => {
      const mapped = toReal(p);
      const resolved = impl(mapped, options);
      return mapped === p || typeof resolved !== 'string' ? resolved : toVirtual(p as string, resolved);
    };
  };

  const writes = (flag: unknown): boolean => typeof flag === 'string' && flag !== 'r' && flag !== 'rs';
  const wrappers: Record<(typeof names)[number], AnyFn> = {
    existsSync: (p) => original.existsSync(toReal(p)),
    statSync: (p, options) => original.statSync(toReal(p), options),
    lstatSync: (p, options) => original.lstatSync(toReal(p, false), options),
    readFileSync: (p, options) => original.readFileSync(writes((options as { flag?: unknown } | undefined)?.flag) ? p : toReal(p), options),
    readdirSync: (p, options) => original.readdirSync(toReal(p), options),
    accessSync: (p, mode) => original.accessSync(((mode as number) ?? 0) & cfs.constants.W_OK ? p : toReal(p), mode),
    realpathSync: Object.assign(realpathWith(original.realpathSync), { native: realpathWith(originalNative) }),
  };
  Object.assign(cfs, wrappers);
  syncBuiltinESMExports();

  // Outside win32 TypeScript holds the realpath function itself, so it is replaced on ts.sys too.
  const tsRealpath = sys.realpath;
  if (tsRealpath) {
    sys.realpath = (p: string): string => {
      if (!MENTIONS.test(p)) return tsRealpath(p);
      try {
        return (wrappers.realpathSync as AnyFn & { native: AnyFn }).native(p) as string;
      } catch {
        return p;
      }
    };
  }

  return () => {
    for (const n of names) if (cfs[n] === wrappers[n]) cfs[n] = original[n];
    syncBuiltinESMExports();
    if (tsRealpath) sys.realpath = tsRealpath;
  };
}

/** Forget every mount at once (the process is ending). */
export function unmountAll(): void {
  mounts.clear();
  uninstall?.();
  uninstall = undefined;
}

/** Run `fn` while the folder `virtual` sees the node_modules of the repository `real`. */
export async function withNodeModules<T>(virtual: string, real: string, fn: () => Promise<T>): Promise<T> {
  const { default: ts } = await import('typescript');
  const mount: Mount = { virtual, real, resolved: new Map() };
  mounts.add(mount);
  uninstall ??= install(ts.sys);
  try {
    return await fn();
  } finally {
    mounts.delete(mount);
    if (mounts.size === 0) unmountAll();
  }
}
