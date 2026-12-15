/**
 * The thread ThreadedScanner starts: it keeps the last model it was sent and runs one System scan per request.
 */
import { parentPort } from 'node:worker_threads';
import type { Model } from '../model/types.js';
import { type ScanRequest, answerScan } from './threaded.js';

if (!parentPort) throw new Error('src/system/worker.ts runs only as a worker thread');
const port = parentPort;
const state: { model?: Model } = {};
port.on('message', (request: ScanRequest) => {
  void answerScan(state, request, (message) => port.postMessage({ type: 'progress', message })).then((reply) => port.postMessage(reply));
});
