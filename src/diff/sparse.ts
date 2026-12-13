/**
 * What a sparse checkout leaves out: files that are tracked but not in the working tree, so a ref's copy of
 * them would read as deleted. Taken from the index file itself: the git commands that read the index can run
 * the program named in core.fsmonitor, and lay runs nothing a repository names.
 */
import { readFileSync } from 'node:fs';

export interface IndexEntry {
  path: string;
  /** skip-worktree: git does not expect the file in the working tree. */
  skip: boolean;
  /** A folder a sparse index keeps as one entry. */
  folder: boolean;
}

const EXTENDED = 0x4000;
const SKIP_WORKTREE = 0x4000;
const FOLDER_MODE = 0o040000;
/** ctime, mtime, dev, ino, mode, uid, gid and size. */
const STAT_BYTES = 40;

/** The entries of a git index, versions 2 to 4. Throws on anything else, a split index included. */
export function parseIndex(data: Buffer, hashBytes: number): IndexEntry[] {
  const bad = (why: string): never => {
    throw new Error(why);
  };
  if (data.length < 12 + hashBytes || data.toString('latin1', 0, 4) !== 'DIRC') bad('not a git index');
  const version = data.readUInt32BE(4);
  if (version < 2 || version > 4) bad(`index version ${version}`);
  const entries: IndexEntry[] = [];
  const end = data.length - hashBytes;
  let at = 12;
  let previous: Buffer = Buffer.alloc(0);
  for (let left = data.readUInt32BE(8); left > 0; left--) {
    const start = at;
    const mode = data.readUInt32BE(start + 24);
    const flags = data.readUInt16BE(start + STAT_BYTES + hashBytes);
    at = start + STAT_BYTES + hashBytes + 2;
    let extended = 0;
    if (flags & EXTENDED) {
      extended = data.readUInt16BE(at);
      at += 2;
    }
    let strip = 0;
    if (version === 4) {
      // how many bytes to cut from the previous name, in git's variable-width form
      let byte = data[at++];
      strip = byte & 127;
      while (byte & 128) {
        byte = data[at++];
        strip = (strip + 1) * 128 + (byte & 127);
      }
    }
    const zero = data.indexOf(0, at);
    if (zero < 0 || zero >= end || strip > previous.length) bad('damaged index');
    const rest = data.subarray(at, zero);
    const name = version === 4 ? Buffer.concat([previous.subarray(0, previous.length - strip), rest]) : rest;
    previous = name;
    // before version 4 an entry is padded with 1 to 8 zeros to a multiple of 8 bytes
    at = version === 4 ? zero + 1 : start + ((zero - start + 8) & ~7);
    entries.push({ path: name.toString('utf8'), skip: (extended & SKIP_WORKTREE) !== 0, folder: mode === FOLDER_MODE });
  }
  while (at + 8 <= end) {
    // a split index keeps most entries in another file
    if (data.toString('latin1', at, at + 4) === 'link') bad('a split index');
    at += 8 + data.readUInt32BE(at + 4);
  }
  return entries;
}

/** The folders above a "/" path, nearest first, ending with '' (the top). */
function* above(file: string): Generator<string> {
  for (let cut = file.lastIndexOf('/'); cut > 0; cut = file.lastIndexOf('/', cut - 1)) yield file.slice(0, cut);
  yield '';
}

/**
 * True for a path (of any ref) that the sparse checkout leaves out: marked so in the index, or, when the index
 * no longer has it, in a folder whose every entry is. Undefined when nothing at all is left out.
 */
export function leftOut(entries: readonly IndexEntry[]): ((file: string) => boolean) | undefined {
  if (!entries.some((e) => e.skip)) return undefined;
  const files = new Map<string, boolean>();
  const wholeFolders = new Set<string>();
  /** folder -> every index entry below it is skip-worktree */
  const allSkipped = new Map<string, boolean>();
  for (const { path, skip, folder } of entries) {
    const name = folder ? path.replace(/\/+$/, '') : path;
    if (folder && skip) wholeFolders.add(name);
    else files.set(name, skip);
    for (const dir of above(name)) allSkipped.set(dir, skip && (allSkipped.get(dir) ?? true));
  }
  return (file) => {
    const listed = files.get(file);
    if (listed !== undefined) return listed;
    for (const dir of above(file)) {
      if (wholeFolders.has(dir)) return true;
      const all = allSkipped.get(dir);
      if (all !== undefined) return all;
    }
    return false;
  };
}

/** What the index file leaves out, if anything. A repository with no index yet leaves out nothing. */
export function sparseCheckout(indexFile: string, hashBytes: number): ((file: string) => boolean) | undefined {
  let data: Buffer;
  try {
    data = readFileSync(indexFile);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  return leftOut(parseIndex(data, hashBytes));
}
