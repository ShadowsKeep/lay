/**
 * The pack store: <LAY_HOME or ~/.lay>/packs, next to projects/ and never inside a scanned project.
 *
 *   packs/trust.json          {"v":1,"trusted":{"<kit>/<pack>":"<sha256 of the code>"}}
 *   packs/<kit>/kit.json      the kit as imported
 *   packs/<kit>/<pack>.mjs    its code packs, inert until trusted
 *
 * Reading creates nothing. Writing goes through a temp file and a rename, and never into a repository.
 */
import { randomBytes } from 'node:crypto';
import { type Dirent, lstatSync, readdirSync, readFileSync, promises as fsp } from 'node:fs';
import * as path from 'node:path';
import { compareStrings } from '../../model/types.js';
import { assertPlainFile, ensureDir, gitRepoAround, isHomeWorkTree, realPath } from '../../store/outdir.js';
import { renameWithRetry } from '../persist.js';
import { isRecord } from '../runtime/util.js';
import { type Kit, KitError, MAX_KIT_BYTES, assertName, parseKit, sha256 } from './format.js';

export const TRUST_FILE = 'trust.json';
export const KIT_FILE = 'kit.json';

export { packsDir } from './where.js';

export interface InstalledCode {
  /** The bytes the hash is of: a scan loads these, not whatever the file holds by then. */
  bytes: Buffer;
  source: string;
  sha256: string;
}

export interface InstalledKit {
  kit: Kit;
  /** The code packs whose file is there, by pack name. */
  code: Map<string, InstalledCode>;
}

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? '';

function readStored(file: string): Buffer {
  const stat = lstatSync(file);
  if (!stat.isFile()) throw new KitError('invalid', `${path.basename(file)} is not a plain file`);
  if (stat.size > MAX_KIT_BYTES) throw new KitError('invalid', `${path.basename(file)} is larger than 2 MiB`);
  return readFileSync(file);
}

/** The code of an installed pack as it is on disk now, which is what a scan would run. */
export function readCode(dir: string, kit: string, pack: string): InstalledCode | undefined {
  const file = path.join(dir, kit, `${pack}.mjs`);
  try {
    const bytes = readStored(file);
    return { bytes, source: bytes.toString('utf8'), sha256: sha256(bytes) };
  } catch {
    return undefined;
  }
}

export function kitExists(dir: string, name: string): boolean {
  assertName(name, 'kit');
  try {
    lstatSync(path.join(dir, name));
    return true;
  } catch {
    return false;
  }
}

export const notInstalled = (name: string): KitError => new KitError('not-found', `no kit named ${name} is installed`);

export function readKit(dir: string, name: string): InstalledKit {
  if (!kitExists(dir, name)) throw notInstalled(name);
  let kit: Kit;
  try {
    const folder = path.join(dir, name);
    if (!lstatSync(folder).isDirectory()) throw new KitError('invalid', 'its folder is a file or a link');
    kit = parseKit(readStored(path.join(folder, KIT_FILE)).toString('utf8'));
    if (kit.name !== name) throw new KitError('invalid', `${KIT_FILE} names it "${kit.name}"`);
  } catch (err) {
    const why = err instanceof KitError ? err.message : `${KIT_FILE} cannot be read (${codeOf(err) || 'error'})`;
    throw new KitError('invalid', `kit ${name}: ${why}`);
  }
  const code = new Map<string, InstalledCode>();
  for (const pack of kit.packs) {
    const found = pack.type === 'code' ? readCode(dir, name, pack.name) : undefined;
    if (found) code.set(pack.name, found);
  }
  return { kit, code };
}

/** Every installed kit, sorted by name. A broken one becomes a problem line. */
export function readKits(dir: string): { kits: InstalledKit[]; problems: string[] } {
  const kits: InstalledKit[] = [];
  const problems: string[] = [];
  let entries: Dirent[] = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (codeOf(err) !== 'ENOENT') problems.push(`the pack store cannot be read (${codeOf(err) || 'error'})`);
  }
  for (const entry of entries.sort((a, b) => compareStrings(a.name, b.name))) {
    if (entry.name.startsWith('.') || entry.isFile()) continue;
    try {
      kits.push(readKit(dir, entry.name));
    } catch (err) {
      problems.push((err as Error).message);
    }
  }
  return { kits, problems };
}

// ---------------------------------------------------------------------------------------------
// trust
// ---------------------------------------------------------------------------------------------

/** "<kit>/<pack>" -> the hash the person allowed. An unreadable file allows nothing. */
export function readTrust(dir: string): { trusted: Map<string, string>; problem?: string } {
  const trusted = new Map<string, string>();
  try {
    const raw = JSON.parse(readStored(path.join(dir, TRUST_FILE)).toString('utf8')) as unknown;
    if (!isRecord(raw) || raw.v !== 1 || !isRecord(raw.trusted)) throw new Error('unknown shape');
    for (const [id, hash] of Object.entries(raw.trusted)) if (typeof hash === 'string') trusted.set(id, hash);
  } catch (err) {
    if (codeOf(err) !== 'ENOENT') return { trusted: new Map(), problem: `${TRUST_FILE} cannot be read, so no installed code is allowed` };
  }
  return { trusted };
}

// ---------------------------------------------------------------------------------------------
// writing
// ---------------------------------------------------------------------------------------------

export function assertStore(dir: string): void {
  const real = realPath(dir);
  const repo = gitRepoAround(real);
  if (repo && !isHomeWorkTree(repo)) {
    throw new KitError('refused', `the pack store ${real} is inside the git repository ${repo}, and lay does not write into repositories; set LAY_HOME to a folder outside it`);
  }
}

export async function writeFileAtomic(file: string, data: string): Promise<void> {
  assertPlainFile(file);
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(tmp, data, { encoding: 'utf8', flag: 'wx' });
    await renameWithRetry(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function writeTrust(dir: string, trusted: Map<string, string>): Promise<void> {
  const sorted = Object.fromEntries(Array.from(trusted).sort((a, b) => compareStrings(a[0], b[0])));
  await ensureDir(dir);
  await writeFileAtomic(path.join(dir, TRUST_FILE), JSON.stringify({ v: 1, trusted: sorted }, null, 2) + '\n');
}

/** The permissions, to change them. An unreadable file is not an empty one: "switched off" has to be true. */
function trustToChange(dir: string): Map<string, string> {
  const { trusted, problem } = readTrust(dir);
  if (problem) {
    throw new KitError('refused', `${path.join(dir, TRUST_FILE)} cannot be read, so lay changes nothing; delete it (that switches off all installed code) and try again`);
  }
  return trusted;
}

/** Allow this hash for "<kit>/<pack>", or (without one) nothing. */
export async function setTrust(dir: string, id: string, hash: string | undefined): Promise<void> {
  assertStore(dir);
  const trusted = trustToChange(dir);
  if (hash !== undefined) trusted.set(id, hash);
  else if (!trusted.delete(id)) return;
  await writeTrust(dir, trusted);
}

/** Forget what was allowed for a kit's packs, except where `keep` holds the very same code. */
async function dropTrust(dir: string, kit: string, keep: ReadonlyMap<string, string> = new Map()): Promise<void> {
  const trusted = trustToChange(dir);
  const stale = Array.from(trusted).filter(([id, hash]) => id.startsWith(`${kit}/`) && keep.get(id) !== hash);
  for (const [id] of stale) trusted.delete(id);
  if (stale.length) await writeTrust(dir, trusted);
}

/** Write `text` (the kit file) and its code into packs/<name>, replacing a kit of that name. */
export async function installKit(dir: string, kit: Kit, text: string): Promise<void> {
  assertStore(dir);
  const target = path.join(dir, kit.name);
  const replacing = kitExists(dir, kit.name);
  if (replacing && !lstatSync(target).isDirectory()) throw new KitError('refused', `${target} is a file or a link, so lay does not replace it`);
  await ensureDir(dir);
  const tag = `${process.pid}.${randomBytes(4).toString('hex')}`;
  const staging = path.join(dir, `.new-${tag}`);
  const old = path.join(dir, `.old-${tag}`);
  await fsp.mkdir(staging);
  try {
    await fsp.writeFile(path.join(staging, KIT_FILE), text, { encoding: 'utf8', flag: 'wx' });
    const same = new Map<string, string>();
    for (const pack of kit.packs) {
      if (pack.type !== 'code') continue;
      await fsp.writeFile(path.join(staging, `${pack.name}.mjs`), pack.source, { encoding: 'utf8', flag: 'wx' });
      same.set(`${kit.name}/${pack.name}`, sha256(pack.source));
    }
    // before the new files are in place: a new kit starts with nothing allowed
    await dropTrust(dir, kit.name, replacing ? same : undefined);
    if (replacing) await renameWithRetry(target, old);
    try {
      await renameWithRetry(staging, target);
    } catch (err) {
      if (replacing) await renameWithRetry(old, target);
      throw err;
    }
    await fsp.rm(old, { recursive: true, force: true }).catch(() => undefined);
  } finally {
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function removeKit(dir: string, name: string): Promise<void> {
  if (!kitExists(dir, name)) throw notInstalled(name);
  assertStore(dir);
  await dropTrust(dir, name);
  await fsp.rm(path.join(dir, name), { recursive: true, force: true, maxRetries: 3 });
}
