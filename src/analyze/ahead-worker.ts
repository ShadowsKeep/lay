/** The thread that opens files before they are asked for: see ahead.ts. A message is a list of names, or an empty one: forget the others. */
import { parentPort, workerData } from 'node:worker_threads';
import { openAll, readForNames } from './ahead.js';

/** One of libuv's threads stays free for the rest of lay. */
const most = Math.max(2, (Number(process.env.UV_THREADPOOL_SIZE) || 4) - 1);
const alone = !!(workerData as { alone?: boolean } | null)?.alone;
const open = openAll(most, (name) => readForNames(name, alone), alone ? () => [] : undefined);

/** A scan that failed does not say that it is over. */
const REST_MS = 10 * 60_000;
const rest = setTimeout(() => parentPort?.close(), REST_MS);

parentPort?.on('message', (names: string[]) => {
  rest.refresh();
  if (names.length) open.add(names);
  else open.forget();
});
