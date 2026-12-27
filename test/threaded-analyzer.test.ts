/**
 * The analysis runs on its own thread, so a long scan does not freeze the server that is already
 * showing the saved map. These tests use a stand-in worker that speaks the same messages as
 * src/analyze/worker.ts and blocks on purpose.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { type AnalyzerCore, ThreadedAnalyzer, answer } from '../src/analyze/threaded.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-threaded-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A worker that behaves like src/analyze/worker.ts around a fake analyzer. */
function standIn(body: string): URL {
  const file = path.join(tmp, `worker-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(
    file,
    `import { parentPort, workerData } from 'node:worker_threads';
const busy = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };
const options = workerData.options;
const say = (message) => parentPort.postMessage({ type: 'progress', message });
parentPort.on('message', (req) => {
  try {
    ${body}
  } catch (err) {
    parentPort.postMessage({ type: 'failed', id: req.id, message: String(err.message) });
  }
});
`,
  );
  return pathToFileURL(file);
}

const local = { isRelevant: (p: string) => p.endsWith('.ts') };
const options = { root: tmp };

describe('ThreadedAnalyzer', () => {
  it('keeps the main thread free while the worker is busy', async () => {
    const entry = standIn(`
      if (req.op === 'init') { say('reading'); busy(700); parentPort.postMessage({ type: 'done', id: req.id, result: { rootName: 'x', entities: [] } }); }
    `);
    const progress: string[] = [];
    const a = new ThreadedAnalyzer({ ...options, onProgress: (m) => progress.push(m) }, local, { entry });
    let ticks = 0;
    const timer = setInterval(() => ticks++, 25);
    try {
      const model = await a.init();
      expect(model).toEqual({ rootName: 'x', entities: [] });
      expect(ticks).toBeGreaterThan(8); // a blocked main thread would have counted none
      expect(progress).toEqual(['reading']);
    } finally {
      clearInterval(timer);
      a.dispose();
    }
  });

  it('answers update with the changed files and uses the local test for relevance', async () => {
    const entry = standIn(`
      if (req.op === 'init') parentPort.postMessage({ type: 'done', id: req.id, result: { n: 0 } });
      else parentPort.postMessage({ type: 'done', id: req.id, result: { model: { n: req.paths.length }, changedFiles: req.paths } });
    `);
    const a = new ThreadedAnalyzer(options, local, { entry });
    try {
      expect(a.isRelevant('a.ts')).toBe(true);
      expect(a.isRelevant('a.md')).toBe(false);
      await a.init();
      expect(await a.update(['a.ts', 'b.ts'])).toEqual({ model: { n: 2 }, changedFiles: ['a.ts', 'b.ts'] });
    } finally {
      a.dispose();
    }
  });

  it('runs requests one after another, even when asked at the same time', async () => {
    const entry = standIn(`
      const at = Date.now();
      busy(120);
      parentPort.postMessage({ type: 'done', id: req.id, result: req.op === 'init' ? { start: at } : { model: { start: at }, changedFiles: [] } });
    `);
    const a = new ThreadedAnalyzer(options, local, { entry });
    try {
      const first = a.init();
      const second = a.update(['a.ts']);
      const [one, two] = await Promise.all([first, second]);
      expect((two.model as unknown as { start: number }).start).toBeGreaterThanOrEqual((one as unknown as { start: number }).start + 110);
    } finally {
      a.dispose();
    }
  });

  it('passes on an error from the analyzer, and keeps working afterwards', async () => {
    const entry = standIn(`
      if (req.op === 'init') throw new Error('no tsconfig');
      parentPort.postMessage({ type: 'done', id: req.id, result: { model: {}, changedFiles: ['ok.ts'] } });
    `);
    const a = new ThreadedAnalyzer(options, local, { entry });
    try {
      await expect(a.init()).rejects.toThrow('no tsconfig');
      expect((await a.update(['ok.ts'])).changedFiles).toEqual(['ok.ts']);
    } finally {
      a.dispose();
    }
  });

  it('fails the waiting request when the worker dies, and says why', async () => {
    const entry = standIn(`process.exit(3);`);
    const a = new ThreadedAnalyzer(options, local, { entry });
    try {
      await expect(a.init()).rejects.toThrow(/analysis thread stopped/);
    } finally {
      a.dispose();
    }
  });

  it('stops the thread and says why when the process uses more memory than it may', async () => {
    const entry = standIn(`if (req.op === 'init') { busy(2500); parentPort.postMessage({ type: 'done', id: req.id, result: {} }); }`);
    let rss = 100;
    const a = new ThreadedAnalyzer(options, local, { entry, memoryLimitMb: 500, rssMb: () => rss, pollMs: 20 });
    try {
      const asked = a.init();
      asked.catch(() => undefined);
      setTimeout(() => (rss = 900), 150);
      const started = Date.now();
      await expect(asked).rejects.toThrow(/more than the 500 MB it may use.*"include" or "exclude".*LAY_MAX_MEMORY_MB/s);
      expect(Date.now() - started).toBeLessThan(2000); // it did not wait for the thread to finish
      await expect(a.update(['x.ts'])).rejects.toThrow(/more than the 500 MB/); // the thread is gone, and it says why
    } finally {
      a.dispose();
    }
  });

  it('tells the thread how much it may use, so that it lets go of programs in time', async () => {
    const entry = standIn(`parentPort.postMessage({ type: 'done', id: req.id, result: { told: workerData.limitMb } });`);
    const a = new ThreadedAnalyzer(options, local, { entry, memoryLimitMb: 500 });
    try {
      expect(await a.init()).toEqual({ told: 500 });
    } finally {
      a.dispose();
    }
  });

  it('does not stop a thread that stays below its limit', async () => {
    const entry = standIn(`busy(150); parentPort.postMessage({ type: 'done', id: req.id, result: { fine: true } });`);
    const a = new ThreadedAnalyzer(options, local, { entry, memoryLimitMb: 500, rssMb: () => 499, pollMs: 20 });
    try {
      expect(await a.init()).toEqual({ fine: true });
    } finally {
      a.dispose();
    }
  });

  it('has room for imports many thousands deep, which the compiler follows one inside the other', async () => {
    const entry = standIn(`const down = (n) => (n === 0 ? 0 : 1 + down(n - 1)); parentPort.postMessage({ type: 'done', id: req.id, result: down(200000) });`);
    const a = new ThreadedAnalyzer(options, local, { entry });
    try {
      expect(await a.init()).toBe(200000);
    } finally {
      a.dispose();
    }
  });

  it('does not start a thread until it is asked for work, and disposing is safe twice', () => {
    const entry = standIn(`parentPort.postMessage({ type: 'done', id: req.id, result: {} });`);
    const a = new ThreadedAnalyzer(options, local, { entry });
    a.dispose();
    a.dispose();
    expect(a.isRelevant('x.ts')).toBe(true);
  });
});

describe('answer (the worker side)', () => {
  const core = (over: Partial<AnalyzerCore> = {}): AnalyzerCore => ({
    init: async () => ({ rootName: 'r' }) as never,
    update: async (paths) => ({ model: { rootName: 'r' } as never, changedFiles: paths }),
    dispose: () => undefined,
    ...over,
  });

  it('turns each request into one reply that carries its id', async () => {
    expect(await answer(core(), { id: 4, op: 'init' })).toEqual({ type: 'done', id: 4, result: { rootName: 'r' } });
    expect(await answer(core(), { id: 5, op: 'update', paths: ['a.ts'] })).toEqual({
      type: 'done',
      id: 5,
      result: { model: { rootName: 'r' }, changedFiles: ['a.ts'] },
    });
  });

  it('replies with the message of an error instead of throwing', async () => {
    const bad = core({
      init: async () => {
        throw new Error('boom');
      },
    });
    expect(await answer(bad, { id: 1, op: 'init' })).toEqual({ type: 'failed', id: 1, message: 'boom' });
  });
});
