/**
 * Runs the incremental analyzer on its own thread.
 *
 * The TypeScript compiler works in one long stretch without letting anything else run, so analysing in
 * the server's own thread freezes it: a page asked for while a scan is running waits until the scan ends.
 * On a thread of its own the server keeps answering (and can show the scan saved earlier) while the
 * analysis runs. The model comes back as a structured clone, the same data `saveModel` writes.
 *
 * The thread starts on the first request, and requests run one after another, as the analyzer expects.
 *
 * A memory ceiling guards the computer: while the thread runs, the memory of the whole process is watched, and the
 * thread is stopped, with a message that says what to do, when it goes over (see src/guards.ts for the ceiling).
 */
import { getHeapStatistics } from 'node:v8';
import { Worker } from 'node:worker_threads';
import type { Model } from '../model/types.js';
import type { AnalyzeOptions } from './incremental.js';

export type WorkerRequest = { id: number; op: 'init' } | { id: number; op: 'update'; paths: string[] };

export type WorkerReply =
  | { type: 'progress'; message: string }
  | { type: 'done'; id: number; result: unknown }
  | { type: 'failed'; id: number; message: string };

/** What the thread needs from the analyzer it wraps. */
export interface AnalyzerCore {
  init(): Promise<Model>;
  update(changedAbsPaths: string[]): Promise<{ model: Model; changedFiles: string[] }>;
  dispose(): void;
}

/** The thread's side: one request in, one reply out. An error becomes a `failed` reply. */
export async function answer(core: AnalyzerCore, req: WorkerRequest): Promise<WorkerReply> {
  try {
    const result = req.op === 'init' ? await core.init() : await core.update(req.paths);
    return { type: 'done', id: req.id, result };
  } catch (err) {
    return { type: 'failed', id: req.id, message: err instanceof Error ? err.message : String(err) };
  }
}

/** The one thing the main thread asks of the analyzer without waiting: is this path worth an update? */
export interface RelevanceTest {
  isRelevant(absPath: string): boolean;
}

export interface ThreadedOptions {
  /** The file the thread runs (src/analyze/worker.js). */
  entry: URL;
  /** The most memory, in MB, the process may use while the thread runs. Unset = no ceiling. */
  memoryLimitMb?: number;
  /** Test hook: the memory the process uses now, in MB. Default: its resident set size. */
  rssMb?: () => number;
  /** How often the memory is looked at, in ms. Default 250. */
  pollMs?: number;
  /** The program waits for the thread. Without it, a program that has nothing else to do ends. */
  hold?: boolean;
}

/**
 * The compiler goes a few calls deeper for every import it follows, so some 1,500 files that import each other in one
 * line end an ordinary stack. This much was measured to read a line of 10,500 with room to spare, and costs nothing
 * until it is used.
 */
const STACK_MB = 64;

const MB = 1024 * 1024;

/** What to tell the person when the thread had to stop for memory. */
export function overMemoryMessage(limitMb: number): string {
  return (
    `lay stopped reading the code because it used more than the ${limitMb} MB it may use. ` +
    `Narrow what is scanned with "include" or "exclude" in lay.config.json, or raise the ceiling with the LAY_MAX_MEMORY_MB setting.`
  );
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export class ThreadedAnalyzer {
  private worker: Worker | undefined;
  private watching: ReturnType<typeof setInterval> | undefined;
  private broken: Error | undefined;
  private disposed = false;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  /** The request being run; the next one starts when it settles. */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly options: AnalyzeOptions,
    private readonly relevance: RelevanceTest,
    private readonly threaded: ThreadedOptions,
  ) {}

  isRelevant(absPath: string): boolean {
    return this.relevance.isRelevant(absPath);
  }

  init(): Promise<Model> {
    return this.ask<Model>({ op: 'init' });
  }

  update(changedAbsPaths: string[]): Promise<{ model: Model; changedFiles: string[] }> {
    return this.ask({ op: 'update', paths: changedAbsPaths });
  }

  dispose(): void {
    this.disposed = true;
    this.stopWatching();
    const worker = this.worker;
    this.worker = undefined;
    if (worker) void worker.terminate();
    this.fail(new Error('the analysis thread was closed'));
  }

  private ask<T>(request: { op: 'init' } | { op: 'update'; paths: string[] }): Promise<T> {
    const run = (): Promise<T> => {
      if (this.broken) return Promise.reject(this.broken);
      if (this.disposed) return Promise.reject(new Error('the analysis thread was closed'));
      const worker = this.start();
      const id = ++this.nextId;
      return new Promise<T>((resolve, reject) => {
        this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
        worker.postMessage({ id, ...request } as WorkerRequest);
      });
    };
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const { onProgress, ...plain } = this.options;
    const limit = this.threaded.memoryLimitMb;
    // The thread may use as much as this one: the TypeScript programs of a large project are big. Not more than the ceiling.
    const heapMb = Math.floor(getHeapStatistics().heap_size_limit / MB);
    const worker = new Worker(this.threaded.entry, {
      workerData: { options: plain, limitMb: limit },
      resourceLimits: { maxOldGenerationSizeMb: limit !== undefined ? Math.min(heapMb, limit) : heapMb, stackSizeMb: STACK_MB },
    });
    if (!this.threaded.hold) worker.unref();
    worker.on('message', (reply: WorkerReply) => {
      if (reply.type === 'progress') {
        try {
          onProgress?.(reply.message);
        } catch {
          /* a progress callback must not stop the analysis */
        }
        return;
      }
      const waiting = this.pending.get(reply.id);
      if (!waiting) return;
      this.pending.delete(reply.id);
      if (reply.type === 'done') waiting.resolve(reply.result);
      else waiting.reject(new Error(reply.message));
    });
    worker.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY' && limit !== undefined) this.overMemory(worker, limit);
      else this.stopped(worker, err instanceof Error ? err.message : String(err));
    });
    worker.on('exit', (code) => this.stopped(worker, `it exited with code ${code}`));
    this.worker = worker;
    if (limit !== undefined) this.watch(worker, limit);
    return worker;
  }

  /** Look at the memory of the process while the thread runs; stop the thread when it is over the ceiling. */
  private watch(worker: Worker, limitMb: number): void {
    const rssMb = this.threaded.rssMb ?? ((): number => process.memoryUsage.rss() / MB);
    this.watching = setInterval(() => {
      let used: number;
      try {
        used = rssMb();
      } catch {
        return; // not being able to look is not a reason to stop
      }
      if (used > limitMb) this.overMemory(worker, limitMb);
    }, this.threaded.pollMs ?? 250);
    this.watching.unref();
  }

  private stopWatching(): void {
    if (this.watching) clearInterval(this.watching);
    this.watching = undefined;
  }

  /** The thread went over the ceiling: end it, and answer everything that waits (now and later) with why. */
  private overMemory(worker: Worker, limitMb: number): void {
    if (this.worker !== worker) return;
    this.worker = undefined;
    this.stopWatching();
    this.broken = new Error(overMemoryMessage(limitMb));
    this.fail(this.broken);
    void worker.terminate();
  }

  /** The thread ended on its own: nothing it was asked can be answered any more. */
  private stopped(worker: Worker, why: string): void {
    if (this.worker !== worker) return; // closed on purpose
    this.worker = undefined;
    this.stopWatching();
    this.broken = new Error(`the analysis thread stopped: ${why}`);
    this.fail(this.broken);
  }

  private fail(error: Error): void {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) p.reject(error);
  }
}
