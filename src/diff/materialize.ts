/**
 * Writes the files of a commit into an empty temporary folder from `ls-tree` + `cat-file`: no checkout, so no
 * hook and no filter runs. Symbolic links and submodules are skipped, and no link is ever created.
 *
 * Files a sparse checkout leaves out are not written: the working tree does not have them either.
 *
 * A file that git stores through a filter is not the same bytes as its blob. It is not compared: the folder
 * gets the working copy's bytes, so both sides are alike (a Git LFS pointer that matches the working copy
 * is simply replaced by it).
 */
import { createHash } from 'node:crypto';
import { lstatSync, promises as fsp, readFileSync } from 'node:fs';
import path from 'node:path';
import { type AttributeSource, Attributes, outsideTree, readRegular } from './attributes.js';
import { type Git, GitError } from './git.js';
import { sparseCheckout } from './sparse.js';

const counted = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

export interface TreeFile {
  path: string;
  segments: string[];
  oid: string;
}

/** win32 device names: opening one reaches the device, with any extension. */
const DEVICE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)$/i;

/**
 * A tree entry name that could leave the folder it is written to, name git's own folder, or mean something
 * else on win32. git's checkout refuses these; writing blobs by hand has to do the same.
 */
export function unsafeName(segment: string, platform: NodeJS.Platform = process.platform): boolean {
  // "\" and ":" separate or redirect a name on win32; elsewhere they are ordinary characters.
  if ((platform === 'win32' ? /[\\/:\u0000-\u001f]/ : /[/\u0000-\u001f]/).test(segment)) return true;
  // win32 drops trailing dots and spaces: ".. " is "..", ".git." is ".git".
  const trimmed = segment.replace(/[. ]+$/, '');
  if (trimmed === '' || /^(?:\.git|git~\d+)$/i.test(trimmed)) return true;
  return platform === 'win32' && (trimmed !== segment || DEVICE.test(segment.split('.')[0].replace(/ +$/, '')));
}

/** Parse `ls-tree -r -z --full-tree`. Throws on an unsafe name, before anything is written. */
export function parseTree(listing: Buffer): { files: TreeFile[]; symlinks: string[]; submodules: string[] } {
  const files: TreeFile[] = [];
  const symlinks: string[] = [];
  const submodules: string[] = [];
  for (const record of listing.toString('utf8').split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const [mode, type, oid] = record.slice(0, tab).split(' ');
    const name = record.slice(tab + 1);
    const segments = name.split('/');
    if (segments.some((s) => unsafeName(s))) throw new GitError(`refusing this ref: it contains the unsafe path ${JSON.stringify(name)}`);
    if (type === 'commit') submodules.push(name);
    else if (mode === '120000') symlinks.push(name);
    else files.push({ path: name, segments, oid });
  }
  return { files, symlinks, submodules };
}

const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
/** What the analyzer reads. A difference in anything else never shows. */
const ANALYZED = /\.(?:[cm]?[jt]s|[jt]sx|json)$/i;

/**
 * A checkout may convert LF to CRLF (core.autocrlf, the default on Windows); stored blobs are not converted.
 * File hashes cover the raw text, so give the ref's copy the line endings of the working tree file, or every
 * file would count as changed.
 */
function alignLineEndings(blob: Buffer, work: Buffer | undefined): Buffer {
  if (blob.includes(0) || blob.includes(13)) return blob; // binary, or stored with CR: git converts neither
  if (!work?.includes('\r\n')) return blob;
  // latin1 maps bytes one to one, so this works for any encoding without NUL.
  const lf = blob.toString('latin1');
  if (work.toString('latin1').replace(/\r\n/g, '\n') === lf) return work; // unchanged, mixed endings included
  return Buffer.from(lf.replace(/\n/g, '\r\n'), 'latin1');
}

/** The working tree's copy of a file (read only; a link is not followed). */
function readWork(file: string): Buffer | undefined {
  try {
    return lstatSync(file).isFile() ? readFileSync(file) : undefined;
  } catch {
    return undefined;
  }
}

const lf = (data: Buffer): string => data.toString('latin1').replace(/\r\n/g, '\n');
const sameText = (a: Buffer, b: Buffer): boolean => a.equals(b) || lf(a) === lf(b);

/** The sha256 a Git LFS pointer stands for, when `blob` is one. */
function lfsOid(blob: Buffer): string | undefined {
  if (blob.length > 1024) return undefined;
  const pointer = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?\n(?:ext-.*\r?\n)*oid sha256:([0-9a-f]{64})\r?\nsize \d+\r?\n?$/;
  return pointer.exec(blob.toString('utf8'))?.[1];
}

/** Which files go through a filter, by the ref's own .gitattributes files and by the working tree's. */
async function filteredFiles(git: Git, files: TreeFile[], opts: MaterializeOptions): Promise<(file: string) => boolean> {
  const outside = outsideTree(opts.commonDir);
  const listed = files.filter((f) => f.segments.at(-1) === '.gitattributes').sort((a, b) => a.segments.length - b.segments.length);
  const sources: AttributeSource[] = [];
  let i = 0;
  for await (const object of git.objects(listed.map((f) => f.oid))) {
    const file = listed[i++];
    if (object) sources.push({ base: file.segments.slice(0, -1).join('/'), text: object.data.toString('utf8') });
  }
  const atRef = new Attributes([...outside.own, ...sources, ...outside.repository]);

  const byFolder = new Map<string, Attributes>();
  const now = (file: string): Attributes => {
    const folders = file.split('/').slice(0, -1);
    const key = folders.join('/');
    let attributes = byFolder.get(key);
    if (!attributes) {
      const here: AttributeSource[] = [];
      for (let depth = 0; depth <= folders.length; depth++) {
        const text = readRegular(path.join(opts.workTop, ...folders.slice(0, depth), '.gitattributes'));
        if (text !== undefined) here.push({ base: folders.slice(0, depth).join('/'), text });
      }
      byFolder.set(key, (attributes = new Attributes([...outside.own, ...here, ...outside.repository])));
    }
    return attributes;
  };
  // "filter=lfs" is left to the pointer itself: a file committed without LFS compares as usual.
  return (file) => atRef.stored(file) === 'filter' || now(file).stored(file) === 'filter';
}

/**
 * Errors that mean "this name cannot exist here" (two names differing only in case, a name too long). win32
 * answers ENOENT for a name it cannot hold ('"', "?", or too long).
 */
const CANNOT_EXIST = new Set(['EEXIST', 'ENOTDIR', 'EISDIR', 'EINVAL', 'ENAMETOOLONG', ...(process.platform === 'win32' ? ['ENOENT'] : [])]);

export interface MaterializeOptions {
  /** The repository's working tree, read to match line endings and to stand in for filtered files. */
  workTop: string;
  /** The repository's common git directory, read for info/attributes. */
  commonDir: string;
  /** The work tree's index file, read for what a sparse checkout leaves out. */
  indexFile: string;
  warn: (message: string) => void;
  /** Throws when the run was interrupted. */
  check: () => void;
}

function isThere(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

/** The files of the ref that the working tree is meant to have: a sparse checkout lacks the rest on purpose. */
function checkedOut(files: TreeFile[], sha: string, opts: MaterializeOptions): TreeFile[] {
  let outside: ((file: string) => boolean) | undefined;
  try {
    outside = sparseCheckout(opts.indexFile, sha.length / 2);
  } catch (err) {
    opts.warn(`could not read the git index (${(err as Error).message}): in a sparse checkout, files that are not checked out show as deleted`);
  }
  const isOutside = outside;
  if (!isOutside) return files;
  // one that is there all the same is compared like any other
  const kept = files.filter((f) => !isOutside(f.path) || isThere(path.join(opts.workTop, ...f.segments)));
  if (kept.length < files.length) opts.warn(`not compared: ${counted(files.length - kept.length, 'file')} outside the sparse checkout`);
  return kept;
}

/** Write every file of `sha` under the empty folder `dest`. */
export async function materialize(git: Git, sha: string, dest: string, opts: MaterializeOptions): Promise<void> {
  const { files, symlinks, submodules } = parseTree(await git.output('ls-tree', '-r', '-z', '--full-tree', sha));
  if (symlinks.length) opts.warn(`skipped ${counted(symlinks.length, 'symbolic link')} at this ref: ${symlinks.join(', ')}`);
  if (submodules.length) opts.warn(`skipped ${counted(submodules.length, 'submodule')} at this ref: ${submodules.join(', ')}`);

  const filtered = await filteredFiles(git, files, opts);
  // left out before the blobs are asked for: a partial clone does not have those
  const wanted = checkedOut(files, sha, opts);
  const notCompared: string[] = [];
  const made = new Set<string>([dest]);
  let i = 0;
  for await (const object of git.objects(wanted.map((f) => f.oid))) {
    opts.check();
    const file = wanted[i++];
    if (!object) {
      throw new GitError(
        `${file.path} at this ref is not in the local repository (object ${file.oid}; a partial clone?). lay never fetches: get it with git first.`,
      );
    }
    if (object.type !== 'blob') throw new GitError(`refusing this ref: ${JSON.stringify(file.path)} is a ${object.type}, not a file`);
    const target = path.join(dest, ...file.segments);
    if (!target.startsWith(dest + path.sep)) throw new GitError(`refusing this ref: unsafe path ${JSON.stringify(file.path)}`);
    let data = object.data;
    if (ANALYZED.test(file.path)) {
      const work = readWork(path.join(opts.workTop, ...file.segments));
      if (SOURCE_FILE.test(file.path)) data = alignLineEndings(data, work);
      if (!work || !sameText(work, data)) {
        const oid = lfsOid(object.data);
        if (oid && work && createHash('sha256').update(work).digest('hex') === oid) data = work;
        // A file deleted since the ref is still compared when what is stored is text.
        else if (oid || (filtered(file.path) && (work || data.includes(0)))) {
          notCompared.push(file.path);
          // no working copy to stand in: it is on neither side
          if (!work) continue;
          data = work;
        }
      }
    }
    try {
      const parent = path.dirname(target);
      if (!made.has(parent)) {
        await fsp.mkdir(parent, { recursive: true });
        made.add(parent);
      }
      await fsp.writeFile(target, data, { flag: 'wx' });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!CANNOT_EXIST.has(code)) throw err;
      opts.warn(`skipped ${file.path}: this file system cannot hold that name (${code})`);
    }
  }
  if (notCompared.length) {
    opts.warn(
      `not compared (git stores them through a filter such as LFS or git-crypt, which lay does not run), so changes in them are not shown: ${notCompared.join(', ')}`,
    );
  }
}
