/**
 * The temporary folder a ref is written to: outside the project, and removed when the work ends, on process
 * exit and on a signal. A hard kill cannot be caught; what stays then is a copy in the temp folder only.
 */
import { existsSync, mkdtempSync, promises as fsp, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitRepoAround, isFullPath, isHomeWorkTree, isSameOrInside } from '../store/outdir.js';
import { GitError } from './git.js';
import { unmountAll } from './overlay.js';

const SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];
const live = new Set<TempFolder>();

function removeNow(): void {
  unmountAll();
  for (const folder of live) {
    try {
      rmSync(folder.dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* nothing more can be done while ending */
    }
  }
}

function onSignal(signal: NodeJS.Signals): void {
  for (const folder of live) folder.signal = signal;
  removeNow();
  // Another listener decides what the signal does; the diff itself fails at its next step.
  if (process.listenerCount(signal) > 1) return;
  unhook();
  try {
    process.kill(process.pid, signal);
  } catch {
    process.exit(1);
  }
}

function hook(): void {
  process.on('exit', removeNow);
  // First in line, so that `once` listeners of others are still counted.
  for (const signal of SIGNALS) process.prependListener(signal, onSignal);
}

function unhook(): void {
  process.off('exit', removeNow);
  for (const signal of SIGNALS) process.off(signal, onSignal);
}

export class TempFolder {
  signal: NodeJS.Signals | undefined;

  private constructor(readonly dir: string) {}

  /**
   * A new folder in the OS temp folder, refused when that is (really) inside a project or a git directory.
   * `projects`: the folders of the scanned project, its repository and git directories included.
   */
  static create(projects: string[]): TempFolder {
    const set = os.tmpdir();
    // a relative one is relative to wherever lay happens to run, which may be another project
    if (!isFullPath(set)) throw new GitError(`the temporary folder ${set} is not an absolute path; set TEMP (or TMPDIR) to a folder outside every project`);
    if (!existsSync(set)) throw new GitError(`the temporary folder ${set} does not exist; make it, or set TEMP (or TMPDIR) to another folder`);
    const base = realpathSync.native(set);
    if (projects.some((p) => isSameOrInside(base, p))) {
      throw new GitError(`the temporary folder ${base} is inside the scanned project or its repository; set TEMP (or TMPDIR) to a folder outside it`);
    }
    // A home folder that is itself a repository (dotfiles) holds every temp folder; that one is let through.
    // Bare repositories and git directories kept apart from their work tree count too.
    const repository = gitRepoAround(base);
    if (repository !== undefined && !isHomeWorkTree(repository)) {
      throw new GitError(`the temporary folder ${base} is inside the git repository ${repository}; set TEMP (or TMPDIR) to a folder outside every project`);
    }
    if (live.size === 0) hook();
    const folder = new TempFolder(realpathSync.native(mkdtempSync(path.join(base, 'lay-git-'))));
    live.add(folder);
    return folder;
  }

  check(): void {
    if (this.signal) throw new GitError(`interrupted by ${this.signal}`);
  }

  /** The analysis is synchronous: a signal that arrived during it is delivered only after a turn of the loop. */
  settle(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 10));
  }

  /** Remove the folder. Returns what went wrong, if it could not be removed. */
  async remove(): Promise<string | undefined> {
    await this.settle();
    try {
      await fsp.rm(this.dir, { recursive: true, force: true, maxRetries: 3 });
      return undefined;
    } catch (err) {
      return (err as Error).message;
    } finally {
      live.delete(this);
      if (live.size === 0) unhook();
    }
  }
}
