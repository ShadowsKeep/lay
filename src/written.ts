/**
 * Was a file written, or only read? Windows can keep the time at which a file was last read, and tells a watcher of that as
 * of any other change, about once an hour for each file. lay reads every file itself: it would hear of its own reading, and
 * read them all again. So it notes how the files are when it begins. What is still like that was only read.
 */
import { promises as fs, statSync } from 'node:fs';
import * as path from 'node:path';

interface Facts {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
}

/** Two saves of a file differ in this. So does a copy put in its place, which can have the times of an older file. */
export const factsOf = (facts: Facts): string => `${facts.mtimeMs} ${facts.ctimeMs} ${facts.size}`;

export interface AsItWas {
  /** `factsOf` a file when lay began. Undefined when it was not there, was left out, or was not looked at yet. */
  get(file: string): string | undefined;
  /** Every file was looked at. */
  done: Promise<void>;
  stop(): void;
}

/** So many folders at the same time, and so many files of each. */
const [FOLDERS, FILES] = [8, 32];

/**
 * How the files of a folder are now, without the folders that `skip` leaves out. They are looked at in the background and
 * none is opened: 60,000 take a few seconds. Only on Windows, because the others do not tell of reading.
 */
export function asItWas(root: string, skip: (dir: string) => boolean, platform: NodeJS.Platform = process.platform): AsItWas {
  const files = new Map<string, string>();
  // Windows does not mind how a name is written
  const key = (file: string): string => file.toLowerCase();
  let stopped = platform !== 'win32';
  const look = async (file: string): Promise<void> => {
    try {
      files.set(key(file), factsOf(await fs.stat(file)));
    } catch {
      /* it is gone */
    }
  };
  let folders = [path.resolve(root)];
  const inside = async (dir: string): Promise<string[]> => {
    const entries = stopped ? [] : await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    const own = entries.filter((entry) => entry.isFile()).map((entry) => path.join(dir, entry.name));
    for (let i = 0; i < own.length && !stopped; i += FILES) await Promise.all(own.slice(i, i + FILES).map(look));
    return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name)).filter((each) => !skip(each));
  };
  const done = (async () => {
    while (folders.length && !stopped) folders = [...(await Promise.all(folders.splice(0, FOLDERS).map(inside))).flat(), ...folders];
  })();
  return {
    get: (file) => files.get(key(file)),
    done,
    stop: () => {
      stopped = true;
      files.clear();
    },
  };
}

export interface WritesOptions {
  /** How a file was when lay began: `asItWas(...).get`. */
  before?: (file: string) => string | undefined;
  platform?: NodeJS.Platform;
  now?: () => number;
  stat?: (file: string) => Facts;
}

/** Where it is not known how a file was, it was written when that was after lay began, or shortly before by another clock. */
const CLOCKS_MS = 10 * 60_000;
/** Some disks keep the time of a file in steps of two seconds: two saves within them look like one. */
const STEP_MS = 5_000;

/** Ask the answer for each event of a watcher that starts now, with the event's name and the whole path. */
export function writes({ before, platform = process.platform, now = Date.now, stat = statSync }: WritesOptions = {}): (event: string, file: string) => boolean {
  if (platform !== 'win32') return () => true;
  const since = now() - CLOCKS_MS;
  /** The files that this watcher heard of, as they were then. */
  const heard = new Map<string, string>();
  return (event, file) => {
    let facts: Facts;
    try {
      facts = stat(file);
    } catch {
      heard.delete(file);
      return true; // it is gone
    }
    const like = factsOf(facts);
    const known = heard.get(file) ?? before?.(file);
    const written = Math.max(facts.mtimeMs, facts.ctimeMs);
    const same = known === undefined ? written < since : known === like && Math.abs(now() - written) > STEP_MS;
    if (event === 'change' && same) return false;
    heard.set(file, like);
    return true;
  };
}
