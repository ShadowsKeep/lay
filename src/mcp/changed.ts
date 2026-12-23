/**
 * Which of the files a result names were written after the scan it came from: their line numbers may have
 * moved. Only modification times are read, and only of files inside the project.
 */
import { statSync } from 'node:fs';
import path from 'node:path';
import { compareStrings } from '../model/types.js';
import { segmentsBelow } from '../store/outdir.js';

const MAX_LISTED = 20;

export function changedSince(root: string, scannedAt: string, files: Iterable<string>): string[] {
  const scanned = Date.parse(scannedAt);
  let isProject = false;
  try {
    isProject = statSync(root).isDirectory();
  } catch {
    // a saved scan of a folder that has gone
  }
  if (Number.isNaN(scanned) || !isProject) return [];
  const changed: string[] = [];
  for (const file of new Set(files)) {
    // a path from the model is text from the scanned code: one that leads elsewhere is never looked at
    if (path.isAbsolute(file) || !segmentsBelow(root, path.resolve(root, file))) continue;
    try {
      const stat = statSync(path.resolve(root, file));
      if (stat.isFile() && stat.mtimeMs > scanned) changed.push(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') changed.push(file);
    }
  }
  return changed.sort(compareStrings).slice(0, MAX_LISTED);
}
