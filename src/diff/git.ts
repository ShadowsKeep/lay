/**
 * The only way lay runs git, and it only reads: `rev-parse`, `ls-tree` and `cat-file`. None of the three runs
 * a hook or a filter or writes into a repository.
 *
 * git is taken from PATH, never from the current folder or the scanned project. It gets only the environment
 * variables it needs (nothing that makes it write to a file, points it at another repository or injects
 * config), and lazy fetching (partial clones), optional locks and trace2 are off.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { holdsHome, isFullPath, isHomeWorkTree, isSameFolder, isSameOrInside, segmentsBelow } from '../store/outdir.js';

export { holdsHome, segmentsBelow };

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitError';
  }
}

export type GitCommand = 'rev-parse' | 'ls-tree' | 'cat-file';

export interface GitObject {
  type: string;
  data: Buffer;
}

/**
 * All that git gets from the environment (and LC_*). A list of what to remove cannot keep up: GIT_TRACE* and
 * GIT_REDIRECT_* make git write to a file they name, GIT_DIR and friends point it at another repository,
 * GIT_CONFIG_* inject config.
 */
const PASSED_ENV = new Set([
  // where the person's own and the machine's configuration are (safe.directory lives there)
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'XDG_CONFIG_HOME', 'PROGRAMDATA', 'ALLUSERSPROFILE',
  // what a program needs to run at all
  'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'USERNAME', 'USERDOMAIN', 'USER', 'LOGNAME',
  'LD_LIBRARY_PATH', 'DYLD_LIBRARY_PATH',
  'LANG', 'LANGUAGE', 'TZ',
  // only ever make git look for a repository in fewer places
  'GIT_CEILING_DIRECTORIES',
]);

const FORCED_ENV: Record<string, string> = {
  GIT_NO_LAZY_FETCH: '1',
  GIT_OPTIONAL_LOCKS: '0',
  // No transport at all: also stops the lazy fetch of a git too old to know GIT_NO_LAZY_FETCH.
  GIT_ALLOW_PROTOCOL: 'none',
  GIT_TERMINAL_PROMPT: '0',
  // environment wins over config: without these, trace2.*Target in a gitconfig names files git writes
  GIT_TRACE2: '0',
  GIT_TRACE2_EVENT: '0',
  GIT_TRACE2_PERF: '0',
  NoDefaultCurrentDirectoryInExePath: '1',
};

function realOf(p: string): string | undefined {
  try {
    return realpathSync.native(p);
  } catch {
    return undefined;
  }
}

/** The nearest folder at or above `dir` that holds a .git (found without running anything). */
export function repositoryAround(dir: string): string | undefined {
  for (let d = dir; ; d = path.dirname(d)) {
    if (existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return undefined;
  }
}

/** The scanned folder and the repository around it: no program is taken from either. */
function projectFolders(root: string): string[] {
  const realRoot = realOf(root) ?? path.resolve(root);
  const repository = repositoryAround(realRoot);
  return [
    ...(holdsHome(realRoot) ? [] : [realRoot]),
    // a drive that is a repository would bar every program there is
    ...(repository && path.dirname(repository) !== repository && !isHomeWorkTree(repository) ? [repository] : []),
  ];
}

/**
 * git as an absolute path, plus the PATH folders it may see. Skipped: relative entries, the current folder,
 * node_modules folders and everything inside the scanned project (npm and shells put those on PATH).
 */
export function findGit(root: string): { exe: string; dirs: string[] } {
  const win = process.platform === 'win32';
  const barred = projectFolders(root);
  // by what the disk says too: a share (\\localhost\C$\...) or a mapped drive is another name for the same folder
  const inside = (p: string): boolean => barred.some((b) => isSameOrInside(p, b));
  const cwd = realOf(process.cwd());
  const dirs: string[] = [];
  let exe: string | undefined;
  for (const raw of (process.env.PATH ?? '').split(path.delimiter)) {
    const dir = raw.replace(/^"(.*)"$/, '$1');
    if (!isFullPath(dir)) continue;
    const real = realOf(dir);
    if (!real || inside(real) || /(?:^|[\\/])node_modules(?:[\\/]|$)/i.test(real)) continue;
    if (cwd && isSameFolder(cwd, real)) continue;
    dirs.push(dir);
    if (exe) continue;
    for (const name of win ? ['git.exe', 'git.com'] : ['git']) {
      const candidate = path.join(dir, name);
      try {
        if (!statSync(candidate).isFile()) continue;
        if (!win) accessSync(candidate, constants.X_OK);
      } catch {
        continue;
      }
      if (inside(realOf(candidate) ?? candidate)) continue;
      exe = candidate;
      break;
    }
  }
  if (!exe) throw new GitError('git was not found on PATH (the current folder and the scanned project are not searched)');
  return { exe, dirs };
}

/** The environment of every git call. Names are compared without case (win32 environments ignore it). */
export function gitEnv(dirs: string[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const k = key.toUpperCase();
    if (PASSED_ENV.has(k) || k.startsWith('LC_')) env[key] = value;
  }
  return Object.assign(env, FORCED_ENV, { PATH: dirs.join(path.delimiter) });
}

/** git's own message, plus what lay deliberately ignores when that is why git could not do it. */
export function explainGitError(message: string, env: NodeJS.ProcessEnv = process.env, root?: string): string {
  let hint: string | undefined;
  if (/safe\.directory/.test(message)) {
    hint = 'git configuration from the environment is ignored: put safe.directory in your user or system gitconfig';
  } else if (/^git rev-parse failed/.test(message) && Object.keys(env).some((k) => /^GIT_(?:DIR|WORK_TREE)$/i.test(k) && env[k])) {
    hint = 'GIT_DIR and GIT_WORK_TREE are ignored by design, so lay only finds a repository through a .git at or above the folder';
  }
  if (root !== undefined && /not a git repository/.test(message)) message = `${root} is not a git repository, nor in one, so there is no older state to compare with`;
  // on the first line: the command line shows only that one
  return hint ? message.replace(/$/m, ` (${hint})`) : message;
}

/** Reads exact lines and byte counts from a stream of chunks. */
class ByteReader {
  private chunks: Buffer[] = [];
  private size = 0;
  constructor(private readonly source: AsyncIterator<Buffer>) {}

  private async more(): Promise<boolean> {
    const next = await this.source.next();
    if (next.done) return false;
    this.chunks.push(next.value);
    this.size += next.value.length;
    return true;
  }

  private joined(): Buffer {
    if (this.chunks.length !== 1) this.chunks = [Buffer.concat(this.chunks)];
    return this.chunks[0];
  }

  private consume(n: number): Buffer {
    const all = this.joined();
    this.chunks = [all.subarray(n)];
    this.size -= n;
    return all.subarray(0, n);
  }

  async line(): Promise<string | undefined> {
    for (;;) {
      const end = this.size ? this.joined().indexOf(10) : -1;
      if (end >= 0) return this.consume(end + 1).toString('utf8', 0, end);
      if (!(await this.more())) return undefined;
    }
  }

  async bytes(n: number): Promise<Buffer | undefined> {
    while (this.size < n) if (!(await this.more())) return undefined;
    return this.consume(n);
  }
}

/** One repository (the one around `root`), read with plumbing commands only. */
export class Git {
  private constructor(
    private readonly exe: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly root: string,
  ) {}

  static open(root: string): Git {
    const { exe, dirs } = findGit(root);
    return new Git(exe, gitEnv(dirs), root);
  }

  private start(args: string[]): ChildProcessWithoutNullStreams {
    // Started in git's own folder, so nothing is ever looked up in the project.
    return spawn(this.exe, args, { cwd: path.dirname(this.exe), env: this.env, windowsHide: true });
  }

  private run(command: GitCommand, args: string[]): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const child = this.start(args);
      const out: Buffer[] = [];
      let err = '';
      child.stdout.on('data', (d: Buffer) => out.push(d));
      child.stderr.on('data', (d: Buffer) => (err = (err + d.toString('utf8')).slice(-4000)));
      child.stdin.on('error', () => {});
      child.stdin.end();
      child.on('error', (e) => reject(new GitError(`git ${command} failed: ${e.message}`)));
      child.on('close', (code) => {
        if (code === 0) resolve(Buffer.concat(out));
        else reject(new GitError(explainGitError(`git ${command} failed: ${err.trim() || `exit code ${code}`}`, process.env, this.root)));
      });
    });
  }

  output(command: GitCommand, ...args: string[]): Promise<Buffer> {
    return this.run(command, ['-C', this.root, command, ...args]);
  }

  async line(command: GitCommand, ...args: string[]): Promise<string> {
    return (await this.output(command, ...args)).toString('utf8').replace(/\r?\n$/, '');
  }

  /**
   * The objects in the order asked for, through one `cat-file --batch`; undefined = not in the local
   * repository. Raw stored bytes: no filter, no end-of-line conversion.
   */
  async *objects(oids: readonly string[]): AsyncGenerator<GitObject | undefined> {
    if (!oids.length) return;
    const child = this.start(['-C', this.root, 'cat-file', '--batch']);
    let err = '';
    child.stderr.on('data', (d: Buffer) => (err = (err + d.toString('utf8')).slice(-4000)));
    const closed = new Promise<void>((resolve) => {
      child.on('error', (e) => {
        err += e.message;
        resolve();
      });
      child.on('close', () => resolve());
    });
    const reader = new ByteReader(child.stdout[Symbol.asyncIterator]());
    child.stdin.on('error', () => {});
    child.stdin.end(oids.map((o) => `${o}\n`).join(''));
    const failed = async (): Promise<GitError> => {
      await closed;
      return new GitError(explainGitError(`git cat-file failed: ${err.trim() || 'output ended early'}`));
    };
    try {
      for (let i = 0; i < oids.length; i++) {
        const header = await reader.line();
        if (header === undefined) throw await failed();
        const [, type, size] = header.split(' ');
        if (type === 'missing') {
          yield undefined;
          continue;
        }
        const data = await reader.bytes(Number(size) + 1); // + the closing newline
        if (data === undefined) throw await failed();
        yield { type, data: data.subarray(0, data.length - 1) };
      }
    } finally {
      child.stdout.destroy();
      child.kill();
      await closed;
    }
  }
}
