/**
 * Opening files before TypeScript asks for them.
 *
 * A virus scanner looks at every file that is opened for the first time in a while: on Windows about 15 ms, ten times
 * what lay does with the file. TypeScript asks for one file after the other and waits each time. The scanner can look
 * at many at once, so a second thread opens those that will be asked for soon and throws away what it reads. When
 * TypeScript comes to them they open at once. The packs, which read the same files later, use it too.
 *
 * Nothing depends on it: what the helper misses, or gets wrong, is read as it always was.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';

/** A file opens slowly from here (ms). Without a scanner it is a tenth of this. */
const SLOW_MS = 2;
/** Whether files open slowly is known by so many, one after the other. */
const FIRST = 40;

/**
 * For a lay that is about to be started: how many files Node may have open at once. It has four threads for that, and
 * only its environment can change it. The desktop app (main.rs) and the VS Code extension (server.ts) say it themselves.
 */
export function manyAtOnce(env: NodeJS.ProcessEnv): { UV_THREADPOOL_SIZE: string } {
  return { UV_THREADPOOL_SIZE: env.UV_THREADPOOL_SIZE || '16' };
}

const NAMED = /(?:\bfrom|\bimport|\brequire|\bpath)\s*[(=]?\s*["'](\.{1,2}\/[^"'\n]*)["']/g;

/** The files beside `file` that `text` names, wherever TypeScript would look for them. Some of them are not there. */
export function follow(file: string, text: string): string[] {
  const out: string[] = [];
  const inPackage = file.includes('/node_modules/');
  for (const [, name] of text.matchAll(NAMED)) {
    const to = path.posix.join(path.posix.dirname(file), name);
    const js = /\.([cm]?)jsx?$/.exec(to);
    const bare = js ? to.slice(0, js.index) : to;
    if (/\.([cm]?ts|tsx)$/.test(to)) out.push(to);
    else if (js?.[1]) out.push(...(inPackage ? [] : [`${bare}.${js[1]}ts`]), `${bare}.d.${js[1]}ts`);
    else if (!js && /\.(css|scss|less|json|svg|png|jpe?g|gif|webp|html|md|vue|svelte)$/.test(to)) continue;
    else for (const end of inPackage ? ['.d.ts', '/index.d.ts'] : ['.ts', '.tsx', '.d.ts', '/index.ts', '/index.tsx', '/index.d.ts']) out.push(bare + end);
  }
  return out;
}

/** What is larger is read when it is asked for: a few of them would fill the helper's memory. */
export const MOST_BYTES = 4 * 1024 * 1024;

/**
 * Opens a file, and returns its text for the names in it. `alone`: not where a link goes, because a link with any name
 * can lead to a file that holds secrets.
 */
export async function readForNames(name: string, alone = false): Promise<string> {
  const facts = await (alone ? fs.lstat(name) : fs.stat(name));
  return facts.isFile() && facts.size <= MOST_BYTES ? fs.readFile(name, 'latin1') : '';
}

/** So many names are kept. More of them would fill the helper's memory, which can take all of lay down with it. */
const MOST_NAMES = 200_000;

/**
 * Opens files, `most` at the same time, and those they name. The last ones it hears of come first: they are needed first.
 * With `names` of them it opens only what it is told, until it forgets. Of those that wait it lets go of the first ones.
 */
export function openAll(most: number, read: (name: string) => Promise<string>, named = follow, names = MOST_NAMES): { add(names: readonly string[]): void; forget(): void; done(): Promise<void> } {
  const seen = new Set<string>();
  const waiting: string[] = [];
  const idle: Array<() => void> = [];
  let busy = 0;
  const add = (more: readonly string[], told = true): void => {
    for (let i = more.length - 1; i >= 0; i--) {
      if (seen.has(more[i])) continue;
      if (seen.size < names) seen.add(more[i]);
      else if (!told) continue;
      waiting.push(more[i]);
    }
    if (waiting.length > names) waiting.splice(0, waiting.length - Math.ceil(names / 2));
    next();
  };
  const next = (): void => {
    while (busy < most && waiting.length) {
      const name = waiting.pop() as string;
      busy++;
      read(name)
        .then(
          (text) => add(named(name, text), false),
          () => undefined,
        )
        .finally(() => {
          busy--;
          next();
        });
    }
    if (!busy) for (const tell of idle.splice(0)) tell();
  };
  const forget = (): void => {
    seen.clear();
    waiting.length = 0;
  };
  return { add: (more) => add(more), forget, done: () => new Promise((resolve) => (busy ? idle.push(resolve) : resolve())) };
}

export interface Helper {
  send(names: string[]): void;
  close(): void;
}

/** The second thread (ahead-worker.ts). `alone`: only the files it is told, not those they name. */
export function startHelper(alone = false): Helper {
  const worker = new Worker(new URL('./ahead-worker.js', import.meta.url), { workerData: { alone }, resourceLimits: { maxOldGenerationSizeMb: 96 } });
  worker.unref();
  let gone = false;
  worker.on('error', () => (gone = true));
  return {
    send: (names) => {
      if (!gone) worker.postMessage(names);
    },
    close: () => {
      gone = true;
      void worker.terminate();
    },
  };
}

/** Says which files will be asked for soon, as long as files open slowly. */
export class ReadAhead {
  private helper: Helper | undefined;
  private off = false;
  /** Named, and neither read nor sent yet. */
  private readonly waiting = new Set<string>();
  private read = 0;
  private ms = 0;

  constructor(
    private readonly start: () => Helper = () => startHelper(),
    private readonly when = { slowMs: SLOW_MS, first: FIRST },
  ) {}

  /** Files open slowly, and the helper is there. */
  get running(): boolean {
    return !!this.helper;
  }

  soon(names: Iterable<string>): void {
    if (this.off) return;
    if (this.helper) this.helper.send([...names]);
    else for (const name of names) this.waiting.add(name);
  }

  /** Files that were read before are read once more. The scanner may have forgotten them. */
  again(names: Iterable<string>): void {
    this.helper?.send([]);
    this.soon(names);
  }

  /** A file was read, in so many ms. */
  took(name: string, ms: number): void {
    if (this.off || this.helper) return;
    this.waiting.delete(name);
    this.read++;
    this.ms += ms;
    if (this.read < this.when.first) return;
    const slow = this.ms / this.read >= this.when.slowMs;
    this.read = this.ms = 0;
    if (!slow) return;
    try {
      this.helper = this.start();
    } catch {
      this.close();
      return;
    }
    if (this.waiting.size) this.helper.send([...this.waiting]);
    this.waiting.clear();
  }

  close(): void {
    this.off = true;
    this.waiting.clear();
    this.helper?.close();
    this.helper = undefined;
  }
}

/** Windows remembers some ten thousand files that it looked at, and forgets the first ones then. */
const NEAR = 1000;

/**
 * Files that are read in a known order, once or several times: `ahead` hears of those that come next, and of no more.
 * Where the reading jumps it hears of nothing, until it goes on from there.
 */
export class InOrder {
  private order: string[] | undefined;
  private readonly place = new Map<string, number>();
  /** Up to here they were told. */
  private told = 0;
  /** The one that was read last. */
  private last = -1;

  /** `names` is asked for when files turn out to open slowly, and not before. */
  constructor(
    private readonly ahead: ReadAhead,
    private readonly names: () => Iterable<string>,
    private readonly near = NEAR,
  ) {}

  /** The helper hears of other files now: tell it these again when the reading comes back to them. */
  pause(): void {
    this.told = 0;
    this.last = -1;
  }

  /** `name` was read now. Does the reading go on with it? */
  at(name: string): boolean {
    if (!this.ahead.running) return false;
    if (!this.order) {
      this.order = [...new Set(this.names())];
      this.order.forEach((each, i) => this.place.set(each, i));
    }
    const place = this.place.get(name);
    if (place === undefined) return false;
    const step = place - this.last;
    this.last = place;
    if (step < 1 || step > this.near) return false;
    this.tell(this.order, place + 1);
    return true;
  }

  private tell(order: readonly string[], next: number): void {
    const end = Math.min(next + this.near, order.length);
    if (next > this.told || end < this.told) this.ahead.again(order.slice(next, end));
    else if (this.told - next <= this.near / 2 && end > this.told) this.ahead.soon(order.slice(this.told, end));
    else return;
    this.told = end;
  }
}
