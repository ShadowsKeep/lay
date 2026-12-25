/**
 * <outDir>/system.json: the last System scan, written next to the code model. It is scan OUTPUT for
 * other tools to read. lay itself always recomputes the System model from the repo's current files; only the
 * page of `lay serve` shows this one, marked as being updated, until that is done.
 */
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import * as path from 'node:path';
import { assertPlainFile, assertUnmoved, ensureDir } from '../store/outdir.js';
import { SYSTEM_VERSION, type SystemModel } from './types.js';

export const SYSTEM_FILE = 'system.json';

export function systemPath(outDir: string): string {
  return path.join(path.resolve(outDir), SYSTEM_FILE);
}

/** rename() with retries: Windows refuses it while a reader still holds the target open. */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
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

/** The whole file or nothing: through a temp file next to it and a rename, and never through a link. */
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
