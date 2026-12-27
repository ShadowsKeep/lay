/** How much memory reading the code takes, how much there is, and what to do when that is little. */
import * as os from 'node:os';
import { getHeapStatistics, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

const MB = 1024 * 1024;

/** The memory this thread uses, in MB. */
export const usedMb = (): number => getHeapStatistics().used_heap_size / MB;

let told = Infinity;

/** For a thread: how much lay may use, in MB. Node says there how much the whole program may, whatever limit the thread has. */
export function mayUse(mb: number | undefined): void {
  told = mb ?? Infinity;
}

/** The most this thread may use, in MB. */
export const limitMb = (): number => Math.min(told, getHeapStatistics().heap_size_limit / MB);

/** What the computer (or the container) has left, in MB. A Mac counts what it keeps ready as used: there it is not known. */
export function freeMb(): number {
  if (process.platform === 'darwin') return Infinity;
  return (process.availableMemory?.() ?? os.freemem()) / MB;
}

/** With less than this left, the computer puts memory on its disk and everything on it becomes slow. */
const LEAST_FREE_MB = 1024;
/** What takes less than this is not worth reading again. */
export const SMALL_MB = 400;

/** Do the programs take too much to hold them all? `share`: what they may take when there is enough. */
export function tooMuch({ used, share, free }: { used: number; share: number; free: number }): boolean {
  if (used > share) return true;
  return share !== Infinity && used >= SMALL_MB && free < LEAST_FREE_MB;
}

let collect: (() => void) | undefined;

/**
 * Takes away what nothing holds any more. Node does that by itself, but late: it knows how much this program may use, and
 * not how little the computer has left.
 */
export function clearRubbish(): void {
  if (!collect) {
    setFlagsFromString('--expose-gc');
    collect = runInNewContext('gc') as () => void;
  }
  collect();
}
