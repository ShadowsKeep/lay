/**
 * Was a file written, or only read? Windows can keep the time at which a file was last read, and tells a watcher of that as
 * of any other change, about once an hour for each file. lay reads every file itself: it would hear of its own reading, and
 * read them all again.
 */
import { statSync } from 'node:fs';

interface Facts {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
}

export interface WritesOptions {
  platform?: NodeJS.Platform;
  now?: () => number;
  stat?: (file: string) => Facts;
}

/** So far can the clock of the computer that holds the files be behind. What was written shortly before counts as written. */
const CLOCKS_MS = 10 * 60_000;
/** Some disks keep the time of a file in steps of two seconds: two saves within them look like one. */
const STEP_MS = 5_000;

/** Ask the answer for each event of a watcher that starts now, with the event's name and the whole path. */
export function writes({ platform = process.platform, now = Date.now, stat = statSync }: WritesOptions = {}): (event: string, file: string) => boolean {
  if (platform !== 'win32') return () => true;
  const since = now() - CLOCKS_MS;
  /** The files that were written, as they were when that was heard. */
  const heard = new Map<string, string>();
  return (event, file) => {
    if (event !== 'change') return true;
    let facts: Facts;
    try {
      facts = stat(file);
    } catch {
      return true; // it is gone
    }
    const written = Math.max(facts.mtimeMs, facts.ctimeMs);
    if (written < since) return false;
    const like = `${facts.mtimeMs} ${facts.ctimeMs} ${facts.size}`;
    if (heard.get(file) === like && Math.abs(now() - written) > STEP_MS) return false;
    heard.set(file, like);
    return true;
  };
}
