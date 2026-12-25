/**
 * Where lay writes. Nothing lay produces may land in a project: the default folder is under LAY_HOME
 * (or ~/.lay), every output folder is judged by its real path, and lay never writes through a link or
 * into a file that has another name somewhere else.
 */
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync, promises as fsp, type Dirent, type Stats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** What Windows says for a moment while another program has a file open, any system when it may not be read, and one that has too much to do. */
const BUSY = ['EPERM', 'EACCES', 'EBUSY', 'EMFILE', 'ENFILE', 'EAGAIN', 'EIO'];

/** A file that cannot be opened or replaced in this moment: that says nothing about what is in it. */
export class FileBusy extends Error {
  override name = 'FileBusy';
}

/** The same error, or one that says that another program may hold the file. */
export function asBusy(file: string, err: unknown): unknown {
  const code = (err as NodeJS.ErrnoException).code ?? '';
  return BUSY.includes(code) ? new FileBusy(`${file} cannot be opened (${code}): another program may be using it, or you may not read it`) : err;
}

/** Does all of it again as long as another program holds a file, for two seconds. Whoever reads and writes has to wait here: lay serve answers others meanwhile. */
export async function patiently<T>(work: () => T | Promise<T>): Promise<T> {
  const start = performance.now();
  for (;;) {
    try {
      return await work();
    } catch (err) {
      if (!(err instanceof FileBusy) || performance.now() - start > 2000) throw err;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/** Marks a folder as lay's own output. Retention deletes nothing in a folder without it. */
export const MARKER_FILE = '.lay-output';
const MARKER_TEXT = 'lay writes its output into this folder.\n';

/** The names lay writes: in the output folder, and in its live/ folder. */
const MODEL_NAMES = ['model.ndjson', 'system.json', 'security.json', 'security-settings.json', 'security-history.json', 'security-history.json.bad', '.gitignore', MARKER_FILE];
const LIVE_NAME = /^(\d{4}-\d{2}-\d{2}\.ndjson|recent\.ndjson|state\.json)$/;
const TEMP_NAME = /^(?:(?:\.(?:model\.ndjson|system\.json)|security(?:-settings|-history)?\.json)\.[\w.]+\.tmp|security-(?:settings|history)\.json\.lock)$/;
const LIVE_TEMP_NAME = /^(\d{4}-\d{2}-\d{2}\.ndjson|recent\.ndjson|state\.json)\.[\w.]+\.tmp$/;
/** Files a file manager drops into any folder. */
const NOISE = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/** lay will not write there. Exit code 2; the message is one sentence. */
export class OutputRefused extends Error {
  override name = 'OutputRefused';
}

const refuse = (why: string): never => {
  throw new OutputRefused(`refused: ${why}`);
};

const fold = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);

function lstatOf(p: string): Stats | undefined {
  try {
    return lstatSync(p);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    return refuse(`cannot check ${p} (${code ?? 'error'}), so lay does not write there`);
  }
}

function listDir(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** A path that does not depend on where lay runs. On win32 "\x" still depends on the current drive. */
export function isFullPath(p: string): boolean {
  return process.platform === 'win32' ? /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(p) : path.isAbsolute(p);
}

/** win32 only: a name ending in a dot or a space, or with ":" in it, is not the folder it reads as. */
function assertPlainNames(full: string, what: string): void {
  if (process.platform !== 'win32') return;
  // after \\?\ or \\.\ come a drive or a volume, then ordinary names
  const rest = full.replace(/^\\\\[?.]\\/, '');
  const bad = rest
    .slice(path.parse(rest).root.length)
    .split(/[\\/]+/)
    .find((name) => /[. ]$/.test(name) || name.includes(':'));
  if (bad !== undefined) refuse(`${what} has the name "${bad}", which Windows tools read as another one; choose a path without it`);
}

/** `p` with every junction, symlink and 8.3 short name in its existing part resolved. */
export function realPath(p: string): string {
  let current = path.resolve(p);
  const missing: string[] = [];
  for (;;) {
    try {
      // .native: the plain realpathSync leaves Windows short names (PROGRA~1) as they are.
      return path.join(realpathSync.native(current), ...missing);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') refuse(`cannot check where ${current} really is (${code ?? 'error'}), so lay does not write there`);
      if (lstatOf(current)?.isSymbolicLink()) refuse(`${current} is a link that leads nowhere, so lay does not write there`);
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(p);
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

function identity(p: string): string | undefined {
  try {
    const s = statSync(p, { bigint: true });
    return s.ino ? `${s.dev}:${s.ino}` : undefined;
  } catch {
    return undefined;
  }
}

/** True when `child` is `parent` or lies inside it. Both must be real paths. */
export function isSameOrInside(child: string, parent: string): boolean {
  const c = fold(child);
  const p = fold(parent);
  if (c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)) return true;
  // The same folder under another name (a share, a mapped drive): compare what the disk says.
  const wanted = identity(parent);
  if (!wanted) return false;
  for (let current = child; ; current = path.dirname(current)) {
    if (identity(current) === wanted) return true;
    if (path.dirname(current) === current) return false;
  }
}

/** Segments of `p` below `base` ([] when equal), or undefined when `p` is outside it. Case-blind on win32. */
export function segmentsBelow(base: string, p: string): string[] | undefined {
  const rel = path.relative(base, p);
  if (rel === '') return [];
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep);
}

/** True when `a` and `b` name one folder: by their text, or by what the disk says. */
export function isSameFolder(a: string, b: string): boolean {
  if (fold(a) === fold(b)) return true;
  const id = identity(a);
  return id !== undefined && id === identity(b);
}

/** HOME / USERPROFILE as given; '' when there is none. */
function givenHome(): string {
  try {
    return os.homedir();
  } catch {
    return '';
  }
}

/** The home folder's real path. A relative one is no home: it would be a folder wherever lay happens to run. */
function homeFolder(): string | undefined {
  const home = givenHome();
  if (!isFullPath(home)) return undefined;
  try {
    return realpathSync.native(home);
  } catch {
    return undefined;
  }
}

/** True when `dir` is the home folder, above it, or a drive: a "project" that would swallow everything. */
export function holdsHome(dir: string): boolean {
  if (path.dirname(dir) === dir) return true;
  const home = homeFolder();
  return home !== undefined && isSameOrInside(home, dir);
}

/**
 * The one repository lay's rules about repositories let through: a home folder that is the top of its own
 * work tree (dotfiles). Not one that merely holds the home folder, and never a git directory.
 */
export function isHomeWorkTree(repo: string): boolean {
  const home = homeFolder();
  // only a work tree has a .git in it: a git directory and a bare repository do not
  return home !== undefined && lstatOf(path.join(repo, '.git')) !== undefined && isSameFolder(repo, home);
}

/** LAY_HOME, else ~/.lay. */
export function layHome(): string {
  const set = process.env.LAY_HOME;
  if (!set) {
    const home = givenHome();
    if (!isFullPath(home)) {
      refuse(`the home folder (${home || 'not set'}) is not an absolute path; set HOME (USERPROFILE on Windows) or LAY_HOME to an absolute folder outside every project`);
    }
    assertPlainNames(path.resolve(home), `the home folder (${home})`);
    return path.join(home, '.lay');
  }
  // A relative one (or a "~" nobody expanded) is a folder wherever lay happens to run, such as in a project.
  if (set.startsWith('~') || !isFullPath(set)) {
    refuse(`LAY_HOME (${set}) is not an absolute path ("~" is not expanded); set it to an absolute folder outside every project`);
  }
  const full = path.resolve(set);
  assertPlainNames(full, `LAY_HOME (${set})`);
  return full;
}

/** The name of a project's own folder: the same for every way to write its path. */
export function projectKey(root: string): string {
  const real = realPath(root);
  const hash = createHash('sha256').update(fold(real)).digest('hex').slice(0, 12);
  return `${path.basename(real) || 'root'}-${hash}`;
}

/** Whether two keys are of one project: on Windows a folder is the same one when its name is written in other letters. */
export const isSameProject = (a: string, b: string): boolean => fold(a) === fold(b);

/** One name for a file, in whatever way its path is written. */
export const fileKey = (file: string): string => fold(realPath(file));

/** `<LAY_HOME>/projects/<folder name>-<12 hex of the root's real path>`: one folder per project, outside it. */
export function defaultOutDir(root: string): string {
  return path.join(layHome(), 'projects', projectKey(root));
}

/** The repository `dir` is inside (a work tree, or a bare repository), if any. */
export function gitRepoAround(dir: string): string | undefined {
  for (let current = dir; ; current = path.dirname(current)) {
    const has = (name: string) => identity(path.join(current, name)) !== undefined;
    if (lstatOf(path.join(current, '.git')) || (has('HEAD') && has('objects') && has('refs'))) return current;
    if (path.dirname(current) === current) return undefined;
  }
}

const HEAD_BYTES = 4096;
const MAX_BLANK_BYTES = 256 * 1024 * 1024;

function startOf(file: string): string {
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    return buffer.toString('utf8', 0, readSync(fd, buffer, 0, buffer.length, 0));
  } finally {
    closeSync(fd);
  }
}

/** The start of a file, or undefined when it cannot be read. */
function head(file: string): string | undefined {
  try {
    return startOf(file);
  } catch {
    return undefined;
  }
}

/** True when a file that starts like this is lay's own of that name. */
function looksLikeLay(name: string, start = ''): boolean {
  // a live file that was emptied and appended to again starts with a blank line
  const text = start.trimStart();
  if (name === 'model.ndjson') return text.startsWith('{"format":"lay-ndjson-1"');
  if (name === 'model.json') return /"tool"\s*:\s*\{\s*"name"\s*:\s*"lay"/.test(text);
  if (name === 'system.json') return /^\{\s*"version"\s*:\s*\d+\s*,\s*"generatedAt"\s*:\s*"[^"]*"\s*,\s*"root"\s*:/.test(text);
  if (name === 'security.json') return text.startsWith('{"v":1,"security":"check"');
  if (name === 'security-settings.json') return text.startsWith('{"v":1,"security":"settings"');
  if (name === 'security-history.json') return text.startsWith('{"v":1,"security":"history"');
  if (name === 'state.json') return text.startsWith('{"v":1,"state":');
  if (name === 'recent.ndjson') return text.startsWith('{"w":"');
  return /^\{"t":"(bucket|claim)","w":"/.test(text);
}

/**
 * A folder lay may write into again: it carries the marker, or everything in it is a file lay writes
 * and at least one of them is recognisably lay's (folders from before the marker).
 */
export function isLayOutputFolder(dir: string): boolean {
  const entries = listDir(dir);
  if (entries.some((e) => e.name === MARKER_FILE && e.isFile())) return true;
  let proven = false;
  for (const entry of entries) {
    if (NOISE.has(entry.name) || TEMP_NAME.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    if (entry.name === 'live' && entry.isDirectory()) {
      for (const inner of listDir(file)) {
        if (NOISE.has(inner.name) || LIVE_TEMP_NAME.test(inner.name)) continue;
        if (!inner.isFile() || !LIVE_NAME.test(inner.name)) return false;
        proven ||= looksLikeLay(inner.name, head(path.join(file, inner.name)));
      }
    } else if (entry.isFile() && (MODEL_NAMES.includes(entry.name) || entry.name === 'model.json')) {
      proven ||= entry.name !== '.gitignore' && looksLikeLay(entry.name, head(file));
    } else return false;
  }
  return proven;
}

/** Throws when writing `file` would follow a link or change a file that also has another name. */
export function assertPlainFile(file: string): void {
  const stat = lstatOf(file);
  if (!stat) return;
  if (stat.isSymbolicLink()) refuse(`${file} is a link, and lay does not write through links`);
  if (stat.isFile() && stat.nlink > 1) refuse(`${file} has more than one hard link, so writing it would change another file`);
}

/** A file with nothing in it, or nothing but zeros: what a power loss can leave of one lay was writing. */
function isBlank(file: string, size: number, start: string): boolean {
  if (start.replace(/\0/g, '').trim() !== '') return false;
  return size <= HEAD_BYTES || (size <= MAX_BLANK_BYTES && readFileSync(file).every((byte) => byte === 0));
}

function isOwnFile(file: string, size: number): boolean {
  try {
    const start = startOf(file);
    return looksLikeLay(fold(path.basename(file)), start) || isBlank(file, size, start);
  } catch (err) {
    throw asBusy(file, err);
  }
}

/** A file lay is about to replace or append to has to be one it wrote (or an empty one), marker or not. Throws `FileBusy` when nobody can say. */
export function assertOwnFile(file: string): void {
  const stat = lstatOf(file);
  if (!stat?.isFile() || isOwnFile(file, stat.size)) return;
  refuse(`${file} was not written by lay, so lay does not replace it. If it is a damaged file of lay, delete it; if not, choose another folder`);
}

/**
 * Every file lay could write in the output folder, before it writes any: no links, and nobody else's data
 * in the files it always writes. A day file of another date is judged when lay comes to append to it.
 */
export function assertPlainOutput(dir: string): void {
  for (const name of MODEL_NAMES) assertPlainFile(path.join(dir, name));
  for (const name of ['model.ndjson', 'system.json']) assertOwnFile(path.join(dir, name));
  for (const name of ['security.json', 'security-settings.json', 'security-history.json']) {
    try {
      assertOwnFile(path.join(dir, name));
    } catch (err) {
      // only the security check writes these, and it looks again right before
      if (!(err instanceof FileBusy)) throw err;
    }
  }
  const live = path.join(dir, 'live');
  if (lstatOf(live)?.isSymbolicLink()) refuse(`${live} is a link, and lay does not write through links`);
  const written = new Set(['recent.ndjson', 'state.json', `${new Date().toISOString().slice(0, 10)}.ndjson`]);
  for (const entry of listDir(live)) {
    // "RECENT.NDJSON" is the same file as recent.ndjson where names ignore case
    const name = fold(entry.name);
    if (!LIVE_NAME.test(name)) continue;
    assertPlainFile(path.join(live, entry.name));
    if (written.has(name)) assertOwnFile(path.join(live, entry.name));
  }
}

/** Throws when `dir` (a real path) or its live/ folder is the project or inside it. */
function assertOutsideProject(dir: string, root: string, what: string, hint: string): void {
  const project = realPath(root);
  if ([dir, realPath(path.join(dir, 'live'))].some((folder) => isSameOrInside(folder, project))) {
    const where = isSameFolder(dir, project) ? 'is the project itself' : `is inside the project lay reads (${project})`;
    refuse(`${what} ${where}, and lay never writes into it; ${hint}`);
  }
}

/** The git directories of a work tree, read from its .git (a folder, or a "gitdir:" file). */
function gitDirsOf(workTree: string): string[] {
  const dotGit = path.join(workTree, '.git');
  const link = /^gitdir:\s*(.+?)\s*$/m.exec(head(dotGit) ?? '');
  if (!link) return [dotGit];
  const gitDir = path.resolve(workTree, link[1]);
  const common = (head(path.join(gitDir, 'commondir')) ?? '').trim();
  return common ? [gitDir, path.resolve(gitDir, common)] : [gitDir];
}

/**
 * The default folder is under LAY_HOME or ~/.lay, and either can be inside a repository or be a junction into
 * one. lay writes into none (isHomeWorkTree is the exception), and never into a git directory.
 */
function assertOutsideRepositories(dir: string, root: string): void {
  const around = gitRepoAround(realPath(root));
  // the project's git directories too: they need not be inside its work tree
  const own = around && !isHomeWorkTree(around) ? [around, ...gitDirsOf(around).map(realPath)] : [];
  for (const folder of [dir, realPath(path.join(dir, 'live'))]) {
    const repo = own.find((r) => isSameOrInside(folder, r)) ?? gitRepoAround(folder);
    if (repo && !isHomeWorkTree(repo)) {
      refuse(`the output folder ${folder} is inside the git repository ${repo}, and lay does not write into repositories; set LAY_HOME to a folder outside it`);
    }
  }
}

/** The output folders this process judged: the path its writers are given -> where that really was. */
const judged = new Map<string, string>();

function remember(dir: string, real: string): void {
  judged.set(fold(path.resolve(dir)), fold(real));
}

/** Throws when an output folder (or the one around live/) is no longer where it was when it was judged. */
export function assertUnmoved(dir: string): void {
  const full = path.resolve(dir);
  for (const folder of [full, path.dirname(full)]) {
    const was = judged.get(fold(folder));
    if (was !== undefined && fold(realPath(folder)) !== was) {
      refuse(`${folder} was replaced by a link while lay was running, so lay does not write there any more`);
    }
  }
}

export interface OutDirRequest {
  /** The project being read. */
  root: string;
  /** --out, as typed. Without it, the default folder outside the project. */
  out?: string;
  /** What --out is relative to (default: the process folder). */
  cwd?: string;
  /** Another way out to name when the output would be inside the project. */
  orElse?: string;
}

/**
 * The folder to write into, as a real path. Refuses the project itself and everything in it; for --out
 * also a git repository and a folder with other things in it. Creates nothing: see prepareOutDir.
 */
export function resolveOutDir({ root, out, cwd = process.cwd(), orElse }: OutDirRequest): string {
  const hint = (text: string): string => (orElse ? `${text}, or ${orElse}` : text);
  if (!out) {
    const dir = realPath(defaultOutDir(root));
    assertOutsideProject(dir, root, `the output folder ${dir}`, hint('set LAY_HOME to a folder outside it'));
    assertOutsideRepositories(dir, root);
    assertPlainOutput(dir);
    remember(dir, dir);
    return dir;
  }
  const what = `--out ${out}`;
  const full = path.resolve(cwd, out);
  assertPlainNames(full, what);
  const dir = realPath(full);
  assertOutsideProject(dir, root, what, hint('choose a folder outside it'));
  const live = path.join(dir, 'live');
  if (lstatOf(live)?.isSymbolicLink()) refuse(`${live} is a link, and lay does not write through links`);
  // its live/ folder can be a repository of its own
  for (const folder of [dir, realPath(live)]) {
    const repo = gitRepoAround(folder);
    if (repo) {
      const where = folder === dir ? 'is inside' : 'has its live folder inside';
      refuse(`${what} ${where} the git repository ${repo}, and lay does not write into repositories; choose a folder outside it`);
    }
  }
  const stat = lstatOf(dir);
  if (stat && !stat.isDirectory()) refuse(`${what} is a file, not a folder`);
  if (stat && listDir(dir).some((e) => !NOISE.has(e.name)) && !isLayOutputFolder(dir)) {
    refuse(`${what} is not empty and was not made by lay; choose a new or empty folder`);
  }
  assertPlainOutput(dir);
  remember(dir, dir);
  return dir;
}

/** The checks that need no knowledge of where the folder came from: outside the project, no links. */
export function assertOutDir(dir: string, root: string): void {
  assertUnmoved(dir);
  const real = realPath(dir);
  assertOutsideProject(real, root, `the output folder ${dir}`, 'choose a folder outside it');
  assertPlainOutput(real);
  remember(dir, real);
}

async function createFile(file: string, text: string): Promise<void> {
  try {
    await fsp.writeFile(file, text, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
}

/** mkdir -p; a folder lay creates here also gets a "*" .gitignore, one that already existed never does. */
export async function ensureDir(dir: string): Promise<void> {
  if ((await fsp.mkdir(dir, { recursive: true })) !== undefined) await createFile(path.join(dir, '.gitignore'), '*\n');
}

/** Create the output folder and mark it as lay's. Call only after resolveOutDir. */
export async function prepareOutDir(dir: string): Promise<void> {
  assertUnmoved(dir);
  assertPlainOutput(dir);
  await ensureDir(dir);
  await createFile(path.join(dir, MARKER_FILE), MARKER_TEXT);
}
