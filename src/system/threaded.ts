/**
 * Runs the System scan on its own thread.
 *
 * A scan reads and parses every file of the project in one long synchronous stretch (tens of seconds on a
 * project of thousands of files), and a thread that is busy like that answers nothing. Started in the server's own thread
 * right after "serving ... at", it held the first page back until it ended. On a thread of its own the server
 * keeps answering, and the System part of the page fills in when the scan is done.
 *
 * One thread is kept for the session and holds the last model it was sent, so a scan asked for because a
 * compose file changed does not send the model again. A model is sent only when it is a different object
 * than the one the thread already has (sending costs the server a moment: it is copied).
 *
 * Scans run one after another. A thread that stops (out of memory, a crash) fails the scan it was running
 * and says why; the next scan starts a new thread.
 */
import { getHeapStatistics } from 'node:v8';
import { Worker } from 'node:worker_threads';
import type { Model } from '../model/types.js';
import { type Project, scanSystem } from './project.js';
import type { SystemModel } from './types.js';

/** What the session needs from whatever runs its scans. */
export interface SystemScanner {
  scan(project: Project, model: Model, onProgress: (message: string) => void): Promise<SystemModel>;
  /** Stop for good; a scan that is running fails. */
  dispose(): void;
}

/** The scan in the calling thread: where the thread's file is not there (running from source, tests). */
export const inThreadScanner: SystemScanner = {
  scan: (project, model, onProgress) => scanSystem(project, model, { onProgress }),
  dispose: () => undefined,
};

/** `model` is present when the thread does not have this one yet. */
export interface ScanRequest {
  id: number;
  project: Project;
  model?: Model;
}

export type ScanReply =
  | { type: 'progress'; message: string }
  | { type: 'done'; id: number; result: SystemModel }
  | { type: 'failed'; id: number; message: string };

/** The thread's side: one request in, one reply out. An error becomes a `failed` reply. */
export async function answerScan(state: { model?: Model }, req: ScanRequest, onProgress: (message: string) => void): Promise<ScanReply> {
  try {
    if (req.model) state.model = req.model;
    if (!state.model) throw new Error('no model to scan was sent');
    return { type: 'done', id: req.id, result: await scanSystem(req.project, state.model, { onProgress }) };
  } catch (err) {
    return { type: 'failed', id: req.id, message: err instanceof Error ? err.message : String(err) };
  }
}

export interface ThreadedScannerOptions {
  /** The file the thread runs (src/system/worker.js). */
  entry: URL;
  /** The most memory, in MB, the thread's heap may use. Unset = as much as this thread's heap may. */
  memoryLimitMb?: number;
}

const MB = 1024 * 1024;
const CLOSED = 'the System scan thread was closed';

interface Running {
  id: number;
  resolve(value: SystemModel): void;
  reject(error: Error): void;
  onProgress(message: string): void;
}

export class ThreadedScanner implements SystemScanner {
  private worker: Worker | undefined;
  /** The model the running thread holds. */
  private sent: Model | undefined;
  private disposed = false;
  private nextId = 0;
  private running: Running | undefined;
  /** The scan being run; the next one starts when it settles. */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: ThreadedScannerOptions) {}

  scan(project: Project, model: Model, onProgress: (message: string) => void): Promise<SystemModel> {
    const run = (): Promise<SystemModel> => {
      if (this.disposed) return Promise.reject(new Error(CLOSED));
      const worker = this.start();
      const id = ++this.nextId;
      const request: ScanRequest = this.sent === model ? { id, project } : { id, project, model };
      return new Promise<SystemModel>((resolve, reject) => {
        this.running = { id, resolve, reject, onProgress };
        try {
          worker.postMessage(request);
          this.sent = model;
        } catch (err) {
          this.running = undefined;
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    };
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => undefined);
    return result;
  }

  dispose(): void {
    this.disposed = true;
    const worker = this.worker;
    this.worker = undefined;
    this.sent = undefined;
    if (worker) void worker.terminate();
    this.fail(new Error(CLOSED));
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const limit = this.options.memoryLimitMb;
    // The scan may use as much as the main thread's heap, not more than the ceiling.
    const heapMb = Math.floor(getHeapStatistics().heap_size_limit / MB);
    const worker = new Worker(this.options.entry, { workerData: { limitMb: limit }, resourceLimits: { maxOldGenerationSizeMb: limit !== undefined ? Math.min(heapMb, limit) : heapMb } });
    worker.unref();
    worker.on('message', (reply: ScanReply) => {
      const running = this.running;
      if (this.worker !== worker || !running) return;
      if (reply.type === 'progress') {
        try {
          running.onProgress(reply.message);
        } catch {
          /* a progress callback must not stop the scan */
        }
        return;
      }
      if (reply.id !== running.id) return;
      this.running = undefined;
      if (reply.type === 'done') running.resolve(reply.result);
      else running.reject(new Error(reply.message));
    });
    worker.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY') this.stopped(worker, outOfMemory(limit ?? heapMb));
      else this.stopped(worker, err instanceof Error ? err.message : String(err));
    });
    worker.on('exit', (code) => this.stopped(worker, `it exited with code ${code}`));
    this.worker = worker;
    this.sent = undefined;
    return worker;
  }

  /** The thread ended on its own: the scan it was running fails, and the next one starts a new thread. */
  private stopped(worker: Worker, why: string): void {
    if (this.worker !== worker) return; // closed on purpose, or already reported
    this.worker = undefined;
    this.sent = undefined;
    this.fail(new Error(`the System scan thread stopped: ${why}`));
  }

  private fail(error: Error): void {
    const running = this.running;
    this.running = undefined;
    running?.reject(error);
  }
}

function outOfMemory(limitMb: number): string {
  return (
    `it used more than the ${limitMb} MB it may use. ` +
    `Narrow what is scanned with "include" or "exclude" in lay.config.json, or raise the ceiling with the LAY_MAX_MEMORY_MB setting.`
  );
}
