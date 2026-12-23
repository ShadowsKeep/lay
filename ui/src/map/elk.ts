/**
 * ELK runner. Prefers elkjs' own Web Worker (elk-api + elk-worker.min.js, the officially
 * supported setup) so layout stays off the main thread; falls back to the bundled build on
 * the main thread if the worker cannot start. A newer request terminates an in-flight worker
 * layout (its result would be stale anyway).
 */
import type { ELK, ElkNode } from 'elkjs/lib/elk-api';
import { ELK_PATH, loadElk } from '../elk-load';

type ElkConstructor = new (args?: object) => ELK;
const WORKER_URL = `${ELK_PATH}elk-worker.min.js`;

export class LayoutSuperseded extends Error {
  constructor() {
    super('layout superseded');
    this.name = 'LayoutSuperseded';
  }
}

class WorkerBroken extends Error {}

let workerElk: ELK | null = null;
let workerBroken = false;
let inflight: { reject: (e: Error) => void } | null = null;
let mainElk: ELK | null = null;

function createWorkerElk(ElkApi: ElkConstructor, onBroken: () => void): ELK {
  return new ElkApi({
    algorithms: ['layered'],
    workerUrl: WORKER_URL,
    workerFactory: (url?: string) => {
      const w = new Worker(url ?? WORKER_URL);
      w.addEventListener('error', (ev) => {
        ev.preventDefault();
        onBroken();
      });
      return w;
    },
  });
}

function terminateWorker(): void {
  try {
    workerElk?.terminateWorker();
  } catch {
    /* ignore */
  }
  workerElk = null;
}

async function layoutInWorker(graph: ElkNode): Promise<ElkNode> {
  const ElkApi = await loadElk<ElkConstructor>('elk-api.js').catch((e: Error) => {
    throw new WorkerBroken(e.message);
  });
  if (inflight) {
    // Kill the running layout: restarting the worker is cheaper than waiting for a stale result.
    inflight.reject(new LayoutSuperseded());
    inflight = null;
    terminateWorker();
  }
  return new Promise<ElkNode>((resolve, reject) => {
    const me = { reject };
    inflight = me;
    const done = () => {
      if (inflight === me) inflight = null;
    };
    try {
      if (!workerElk) {
        workerElk = createWorkerElk(ElkApi, () => {
          workerBroken = true;
          terminateWorker();
          if (inflight) {
            inflight.reject(new WorkerBroken('elk worker failed to start'));
            inflight = null;
          }
        });
      }
      workerElk.layout(graph).then(
        (res) => {
          done();
          resolve(res as ElkNode);
        },
        (err: unknown) => {
          done();
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    } catch (e) {
      done();
      workerBroken = true;
      reject(new WorkerBroken(e instanceof Error ? e.message : String(e)));
    }
  });
}

async function layoutOnMain(graph: ElkNode): Promise<ElkNode> {
  if (!mainElk) {
    const Ctor = await loadElk<ElkConstructor>('elk.bundled.js');
    mainElk = new Ctor();
  }
  // Let the "laying out…" state paint before the synchronous-ish work starts.
  await new Promise((r) => setTimeout(r, 16));
  return (await mainElk.layout(graph)) as ElkNode;
}

/** Run an ELK layout. Rejects with LayoutSuperseded if a newer call replaced it. */
export async function runElk(graph: ElkNode): Promise<ElkNode> {
  if (!workerBroken && typeof Worker !== 'undefined') {
    try {
      return await layoutInWorker(graph);
    } catch (e) {
      if (!(e instanceof WorkerBroken)) throw e;
    }
  }
  return layoutOnMain(graph);
}
