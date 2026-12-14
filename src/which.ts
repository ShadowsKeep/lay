/**
 * Which program a name means. A name with a folder in it is taken as written; a bare name is looked up
 * on PATH only, never in the current folder (usually the project) or a relative PATH entry.
 */
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { gitRepoAround, holdsHome, isHomeWorkTree, isSameOrInside } from './store/outdir.js';

/** A file, and outside Windows one that may be run: a PATH lookup passes over the others. */
function isProgram(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    if (process.platform !== 'win32') accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** True when the name says where the program is, instead of leaving it to PATH. */
export const namesAFolder = (name: string): boolean => (process.platform === 'win32' ? /[\\/:]/.test(name) : name.includes('/'));

/** The endings to try, in order. win32 runs a name as written only when it already ends in one of PATHEXT. */
function endings(name: string, env: NodeJS.ProcessEnv): string[] {
  if (process.platform !== 'win32') return [''];
  const known = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const given = path.extname(name).toLowerCase();
  if (known.some((ending) => ending.toLowerCase() === given)) return ['', ...known];
  // "tool.v2" means tool.v2.cmd; a written path is still tried as it is, last
  return namesAFolder(name) ? [...known, ''] : known;
}

export function findProgram(name: string, cwd: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const pathKey = process.platform === 'win32' ? Object.keys(env).find((k) => k.toUpperCase() === 'PATH') : 'PATH';
  const dirs = namesAFolder(name)
    ? [cwd]
    : ((pathKey && env[pathKey]) || '')
        .split(path.delimiter)
        .map((dir) => dir.replace(/^"(.*)"$/, '$1'))
        .filter((dir) => path.isAbsolute(dir));
  const suffixes = endings(name, env);
  for (const dir of dirs) {
    for (const suffix of suffixes) {
      const candidate = path.resolve(dir, name + suffix);
      if (isProgram(candidate)) return candidate;
    }
  }
  return undefined;
}

function realOf(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * True when a program belongs to the project lay is run in: it lies in the current folder or its
 * repository, or in a node_modules of that folder or one above it (npm puts node_modules/.bin on PATH).
 * The home folder and what is above it are not a project, and neither is the repository of a home folder
 * that is its top (dotfiles). Folders are compared by what the disk says, not only by their names.
 */
export function isProjectProgram(file: string, cwd: string): boolean {
  const here = realOf(cwd);
  const folders: string[] = [];
  for (let dir = here; !holdsHome(dir); dir = path.dirname(dir)) folders.push(dir);
  const repository = gitRepoAround(here);
  const places = [
    ...(holdsHome(here) ? [] : [here]),
    // a drive that is a repository would bar every program there is
    ...(repository && path.dirname(repository) !== repository && !isHomeWorkTree(repository) ? [repository] : []),
    ...folders.map((dir) => path.join(dir, 'node_modules')),
  ];
  // where PATH found it, and where a link there leads
  const spellings = [path.join(realOf(path.dirname(file)), path.basename(file)), realOf(file)];
  return spellings.some((p) => places.some((place) => isSameOrInside(p, place)));
}
