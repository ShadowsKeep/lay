/**
 * <outDir>/system.json: the last System scan, written next to the code model. It is scan OUTPUT for
 * other tools to read. lay itself always recomputes the System model from the repo's current files; only the
 * page of `lay serve` shows this one, marked as being updated, until that is done.
 */
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import * as path from 'node:path';
import { FileBusy, assertPlainFile, assertUnmoved, ensureDir } from '../store/outdir.js';
import { SYSTEM_VERSION, type SystemModel } from './types.js';

export const SYSTEM_FILE = 'system.json';

export function systemPath(outDir: string): string {
  return path.join(path.resolve(outDir), SYSTEM_FILE);
}

/** rename() with retries: Windows refuses it while a reader still holds the target open. `last` can stop it before each. */
export async function renameWithRetry(from: string, to: string, last?: () => Promise<void>): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    await last?.();
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(code) || attempt >= 8) throw err;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

/** The whole file or nothing: through a temp file next to it and a rename, and never through a link. `last` can still stop it right before the rename. */
export async function writeFileAtomic(file: string, data: string, last?: () => Promise<void>): Promise<void> {
  assertPlainFile(file);
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(tmp, data, { encoding: 'utf8', flag: 'wx' });
    await renameWithRetry(tmp, file, last);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** A lock older than this was left behind by a lay that was cut off. */
const LOCK_OLD_MS = 10_000;
/** How long a folder may refuse a lock although none is there. Windows does so for a moment after one was deleted; after that, lay may not write there. */
const REFUSED_MS = 1000;

/**
 * Runs `work` while no other lay does so for the same file: one that reads it, changes it and writes it again.
 * `isStillMine` throws `FileBusy` when another lay took the lock over, because this one stood still for too long:
 * ask it right before anything is written, and then do all of it again.
 */
export async function withLock<T>(file: string, work: (isStillMine: () => Promise<void>) => Promise<T>, waitMs = LOCK_OLD_MS + 5000): Promise<T> {
  const lock = `${file}.lock`;
  const id = randomBytes(8).toString('hex');
  const start = performance.now();
  let refused: number | undefined;
  for (;;) {
    let problem: unknown;
    try {
      await fsp.writeFile(lock, id, { flag: 'wx' });
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      // Windows refuses a file that is just being deleted with one of the others
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(code)) throw err;
      problem = code === 'EEXIST' ? new Error(`another lay is writing ${path.basename(file)}. Try again`) : err;
      const age = await fsp.stat(lock).then((s) => Math.abs(Date.now() - s.mtimeMs), () => undefined);
      const now = performance.now();
      if (age !== undefined || code === 'EEXIST') refused = undefined;
      else if (now - (refused ??= now) > REFUSED_MS) throw err;
      // moved first: of two that find it, one gets it. A new one that was taken by mistake is missed by its owner in time
      if (age !== undefined && age > LOCK_OLD_MS) await fsp.rename(lock, `${lock}.${id}.tmp`).then(() => fsp.rm(`${lock}.${id}.tmp`, { force: true })).catch(() => undefined);
    }
    if (performance.now() - start >= waitMs) throw problem;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const isMine = async (): Promise<boolean> => (await fsp.readFile(lock, 'utf8').catch(() => '')) === id;
  try {
    return await work(async () => {
      if (!(await isMine())) throw new FileBusy(`another lay took over writing ${path.basename(file)}`);
    });
  } finally {
    if (await isMine()) await fsp.rm(lock, { force: true, maxRetries: 5 }).catch(() => undefined);
  }
}

/** Atomic write; a folder created here gets a ".gitignore", like the model store does. */
export async function saveSystem(outDir: string, system: SystemModel): Promise<string> {
  const dir = path.resolve(outDir);
  assertUnmoved(dir);
  await ensureDir(dir);
  const target = path.join(dir, SYSTEM_FILE);
  assertPlainFile(target);
  const tmp = path.join(dir, `.${SYSTEM_FILE}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`);
  try {
    await fsp.writeFile(tmp, JSON.stringify(system, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    await renameWithRetry(tmp, target);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  return target;
}

/** The saved System model, or undefined when there is none (or it is damaged, or from another format version). */
export async function loadSystem(outDir: string): Promise<SystemModel | undefined> {
  let text: string;
  try {
    text = await fsp.readFile(systemPath(outDir), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  const system = JSON.parse(text) as SystemModel;
  return system?.version === SYSTEM_VERSION && isWhole(system) ? system : undefined;
}

/** Whether every row has what the pages and tools read from it: one bad row would make all of them fail. */
function isWhole({ nodes, links, packs, issues, styles }: SystemModel): boolean {
  const all = (rows: unknown, names: readonly string[]): boolean =>
    Array.isArray(rows) && rows.every((row: Record<string, unknown> | null) => typeof row === 'object' && !!row && names.every((name) => typeof row[name] === 'string'));
  return (
    all(nodes, ['id', 'kind', 'name', 'pack']) &&
    all(links, ['id', 'kind', 'from', 'to']) &&
    links.every((l) => Array.isArray(l.evidence)) &&
    all(packs, ['name']) &&
    all(issues, ['id', 'kind', 'message', 'file']) &&
    !!styles?.nodes &&
    !!styles.links
  );
}
