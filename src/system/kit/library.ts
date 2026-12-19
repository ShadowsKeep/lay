/**
 * The library: the packs lay ships ready to import, one file each in library/. Listing and adding them
 * reads those files only, so it works without a network, and nothing runs until it is allowed.
 */
import { readdirSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareStrings } from '../../model/types.js';
import { type Kit, KitError, type KitPack, readImport, sha256 } from './format.js';
import type { InstalledKit } from './store.js';

export const LIBRARY_DIR = fileURLToPath(new URL('../../../library/', import.meta.url));

export interface LibraryKit {
  kit: Kit;
  /** What gets stored, as importing the file would store it. */
  text: string;
}

export function readLibrary(dir = LIBRARY_DIR): { kits: LibraryKit[]; problems: string[] } {
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((name) => /\.(mjs|json)$/i.test(name));
  } catch {
    return { kits: [], problems: ['this lay has no library folder'] };
  }
  const kits: LibraryKit[] = [];
  const problems: string[] = [];
  for (const name of names.sort(compareStrings)) {
    try {
      kits.push(readImport(path.join(dir, name)));
    } catch (err) {
      if (!(err instanceof KitError)) throw err;
      problems.push(`${name}: ${err.message}`);
    }
  }
  return { kits, problems };
}

export function libraryKit(name: string, dir = LIBRARY_DIR): LibraryKit {
  const found = readLibrary(dir).kits.find((entry) => entry.kit.name === name);
  if (!found) throw new KitError('not-found', `the library has no pack named ${name} (lay kit library lists it)`);
  return found;
}

const fingerprint = (pack: KitPack): string => `${pack.name} ${pack.type} ${sha256(pack.type === 'code' ? pack.source : JSON.stringify(pack.definition))}`;

/** How an installed kit of the same name compares with the library's copy, by what is on disk now. */
export function libraryState(entry: LibraryKit, installed: InstalledKit | undefined): 'not-added' | 'added' | 'differs' {
  if (!installed) return 'not-added';
  const theirs = entry.kit.packs.map(fingerprint).sort(compareStrings);
  const ours = installed.kit.packs
    .map((pack) => {
      if (pack.type !== 'code') return fingerprint(pack);
      const code = installed.code.get(pack.name);
      return code ? `${pack.name} code ${code.sha256}` : pack.name;
    })
    .sort(compareStrings);
  return theirs.join('\n') === ours.join('\n') ? 'added' : 'differs';
}
