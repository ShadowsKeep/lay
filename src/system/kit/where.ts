/**
 * Where the installed kits are. Light on purpose: src/live asks too, without loading the kit format.
 */
import { existsSync } from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import { isFullPath, isSameOrInside, layHome, realPath } from '../../store/outdir.js';

export const packsDir = (): string => path.join(layHome(), 'packs');

/**
 * True when `file` is a file of the installed kits, however a path or a link spells it. lay runs those as
 * installed packs only, after "lay kit trust": never because a project or its config names them.
 */
export function isStoreFile(file: string): boolean {
  const stores: string[] = [];
  try {
    stores.push(packsDir());
  } catch {
    // a LAY_HOME lay refuses: nothing is installed through it
  }
  // another LAY_HOME for one run does not make the kits under the home folder any less installed
  const home = os.homedir();
  if (isFullPath(home)) stores.push(path.join(home, '.lay', 'packs'));
  return stores.some((dir) => {
    if (!existsSync(dir)) return false;
    try {
      return isSameOrInside(realPath(file), realPath(dir));
    } catch {
      return true;
    }
  });
}
