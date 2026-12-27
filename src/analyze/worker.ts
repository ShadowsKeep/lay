/**
 * The thread ThreadedAnalyzer starts: one IncrementalAnalyzer, answering the requests it is sent.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { type AnalyzeOptions, IncrementalAnalyzer } from './incremental.js';
import { mayUse } from './memory.js';
import { type WorkerRequest, answer } from './threaded.js';

if (!parentPort) throw new Error('src/analyze/worker.ts runs only as a worker thread');
const port = parentPort;
const { options, limitMb } = workerData as { options: AnalyzeOptions; limitMb?: number };
mayUse(limitMb);
const core = new IncrementalAnalyzer({ ...options, onProgress: (message: string) => port.postMessage({ type: 'progress', message }) });
port.on('message', (request: WorkerRequest) => {
  void answer(core, request).then((reply) => port.postMessage(reply));
});
