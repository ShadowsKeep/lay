/**
 * The System scan reads and parses every file of the project in one long synchronous stretch. In the
 * server's own thread that froze it: the first page asked for after "serving ... at" waited until the scan
 * ended (tens of seconds on a project of thousands of files). The scan runs on a thread of its own, so the
 * server keeps answering. These tests use a stand-in worker that speaks the same messages as
 * src/system/worker.ts and blocks on purpose.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runServe } from '../src/cli.js';
import type { Model } from '../src/model/types.js';
import { SystemSession } from '../src/system/session.js';
import { type SystemScanner, ThreadedScanner } from '../src/system/threaded.js';
import { loadProject } from '../src/system/project.js';
import { SYSTEM_VERSION, type SystemModel } from '../src/system/types.js';
import { sampleModel } from './helpers/sample-model.js';

const TMP_BASE = process.env.LAY_TEST_TMP || os.tmpdir();
let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(TMP_BASE, 'lay-system-threaded-'));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const system = (rootName = 'r'): SystemModel => ({
  version: SYSTEM_VERSION,
  generatedAt: '2026-01-01T00:00:00.000Z',
  root: tmp,
  rootName,
  packs: [],
  nodes: [],
  links: [],
  issues: [],
  styles: { nodes: {}, links: {} },
});

/** A worker that behaves like src/system/worker.ts around a fake scan. `kept` is the last model it was sent. */
function standIn(body: string): URL {
  const file = path.join(tmp, `worker-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(
    file,
    `import fs from 'node:fs';
import { parentPort } from 'node:worker_threads';
const busy = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };
const sys = (rootName) => ({ ...${JSON.stringify(system())}, rootName });
let kept;
parentPort.on('message', (req) => {
  const say = (message) => parentPort.postMessage({ type: 'progress', message });
  const done = (result) => parentPort.postMessage({ type: 'done', id: req.id, result });
  try {
    if (req.model) kept = req.model;
    ${body}
  } catch (err) {
    parentPort.postMessage({ type: 'failed', id: req.id, message: String(err.message) });
  }
});
`,
  );
  return pathToFileURL(file);
}

const project = () => loadProject({ root: tmp });
const model = (rootName: string): Model => ({ ...sampleModel(), rootName });

describe('ThreadedScanner', () => {
  it('keeps the main thread free while the scan runs, and passes on progress', async () => {
    const entry = standIn(`say('reading'); busy(700); done(sys('slow'));`);
    const progress: string[] = [];
    const scanner = new ThreadedScanner({ entry });
    let ticks = 0;
    const timer = setInterval(() => ticks++, 25);
    try {
      const result = await scanner.scan(project(), model('a'), (m) => progress.push(m));
      expect(result.rootName).toBe('slow');
      expect(ticks).toBeGreaterThan(8); // a blocked main thread would have counted none
      expect(progress).toEqual(['reading']);
    } finally {
      clearInterval(timer);
      scanner.dispose();
    }
  });

  it('sends the model only when it is a new one', async () => {
    const entry = standIn(`done(sys(kept.rootName + (req.model ? ':sent' : ':kept')));`);
    const scanner = new ThreadedScanner({ entry });
    try {
      const a = model('a');
      expect((await scanner.scan(project(), a, () => undefined)).rootName).toBe('a:sent');
      expect((await scanner.scan(project(), a, () => undefined)).rootName).toBe('a:kept');
      expect((await scanner.scan(project(), model('b'), () => undefined)).rootName).toBe('b:sent');
    } finally {
      scanner.dispose();
    }
  });

  it('passes on an error from the scan, and keeps working afterwards', async () => {
    const entry = standIn(`if (kept.rootName === 'bad') throw new Error('pack exploded'); done(sys(kept.rootName));`);
    const scanner = new ThreadedScanner({ entry });
    try {
      await expect(scanner.scan(project(), model('bad'), () => undefined)).rejects.toThrow('pack exploded');
      expect((await scanner.scan(project(), model('good'), () => undefined)).rootName).toBe('good');
    } finally {
      scanner.dispose();
    }
  });

  it('says why when the thread dies, and starts a new one (with the model again) for the next scan', async () => {
    const marker = path.join(tmp, `died-${Math.random().toString(36).slice(2)}`);
    const entry = standIn(`if (!fs.existsSync(${JSON.stringify(marker)})) { fs.writeFileSync(${JSON.stringify(marker)}, '1'); process.exit(3); } done(sys(kept.rootName));`);
    const scanner = new ThreadedScanner({ entry });
    try {
      const same = model('same');
      await expect(scanner.scan(project(), same, () => undefined)).rejects.toThrow(/System scan thread stopped/);
      expect((await scanner.scan(project(), same, () => undefined)).rootName).toBe('same'); // the same model object, sent again
    } finally {
      scanner.dispose();
    }
  });

  it('stops a scan that is running when it is disposed, without waiting for it', async () => {
    const entry = standIn(`busy(5000); done(sys('late'));`);
    const scanner = new ThreadedScanner({ entry });
    const asked = scanner.scan(project(), model('a'), () => undefined);
    asked.catch(() => undefined);
    await sleep(150);
    const started = Date.now();
    scanner.dispose();
    await expect(asked).rejects.toThrow(/closed/);
    expect(Date.now() - started).toBeLessThan(2000);
    await expect(scanner.scan(project(), model('a'), () => undefined)).rejects.toThrow(/closed/);
  });
});

describe('SystemSession with a scan thread', () => {
  it('serves the result of a scan that blocks its thread, while this thread keeps running', async () => {
    const entry = standIn(`busy(700); done(sys('threaded'));`);
    const outDir = path.join(tmp, 'session out');
    const lines: string[] = [];
    const session = new SystemSession({ root: tmp, outDir, log: (l) => lines.push(l), scanner: new ThreadedScanner({ entry }) });
    let ticks = 0;
    const timer = setInterval(() => ticks++, 25);
    try {
      void session.refresh(model('a'));
      expect((await session.get())?.rootName).toBe('threaded');
      expect(ticks).toBeGreaterThan(8);
      expect(lines.some((l) => l.startsWith('system: 0 nodes'))).toBe(true);
      expect(fs.existsSync(path.join(outDir, 'system.json'))).toBe(true);
    } finally {
      clearInterval(timer);
      await session.close();
    }
  });

  it('logs a failed scan, keeps the last good model, and scans again on the next refresh', async () => {
    const entry = standIn(`if (kept.rootName === 'bad') throw new Error('pack exploded'); done(sys(kept.rootName));`);
    const lines: string[] = [];
    const session = new SystemSession({ root: tmp, outDir: path.join(tmp, 'session out 2'), log: (l) => lines.push(l), scanner: new ThreadedScanner({ entry }) });
    try {
      await session.refresh(model('good'));
      await session.refresh(model('bad'));
      expect((await session.get())?.rootName).toBe('good');
      expect(lines.some((l) => l.includes('system scan failed: pack exploded'))).toBe(true);
      await session.refresh(model('better'));
      expect((await session.get())?.rootName).toBe('better');
    } finally {
      await session.close();
    }
  });

  it('closing does not wait for a scan that is running, and says nothing about it', async () => {
    const entry = standIn(`busy(5000); done(sys('late'));`);
    const lines: string[] = [];
    const session = new SystemSession({ root: tmp, outDir: path.join(tmp, 'session out 3'), log: (l) => lines.push(l), scanner: new ThreadedScanner({ entry }) });
    void session.refresh(model('a'));
    await sleep(200);
    const started = Date.now();
    await session.close();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(lines.filter((l) => l.includes('failed'))).toEqual([]);
  });
});

describe('lay serve with a System scan that takes seconds', () => {
  const SLOW_MS = 2500;
  const busy = (ms: number): void => {
    const end = Date.now() + ms;
    while (Date.now() < end);
  };

  async function firstPageAfterReady(scanner: SystemScanner): Promise<{ ms: number; rootName: string | undefined }> {
    const root = path.join(tmp, `serve root ${Math.random().toString(36).slice(2, 8)}`);
    fs.mkdirSync(root, { recursive: true });
    const uiDir = path.join(tmp, 'ui');
    fs.mkdirSync(uiDir, { recursive: true });
    fs.writeFileSync(path.join(uiDir, 'index.html'), '<!doctype html><title>lay</title>');
    const session = await runServe({
      root,
      outDir: path.join(tmp, `serve out ${Math.random().toString(36).slice(2, 8)}`),
      uiDir,
      port: 0,
      log: () => undefined,
      analyzer: { analyze: async () => sampleModel(), IncrementalAnalyzer: class {} as never },
      systemScanner: scanner,
    });
    try {
      const started = performance.now();
      const res = await fetch(session.url + '/');
      await res.text();
      const ms = performance.now() - started;
      expect(res.status).toBe(200);
      // the page's own data still arrives once the scan is done
      return { ms, rootName: (await session.system())?.rootName };
    } finally {
      await session.stop();
    }
  }

  it('control: a scan in the server thread holds the first page back until it ends', async () => {
    const inThread: SystemScanner = {
      scan: async () => {
        busy(SLOW_MS);
        return system('in-thread');
      },
      dispose: () => undefined,
    };
    const { ms, rootName } = await firstPageAfterReady(inThread);
    expect(ms).toBeGreaterThan(SLOW_MS * 0.6);
    expect(rootName).toBe('in-thread');
  });

  it('answers the first page within a second or two while the scan runs on its thread', async () => {
    const entry = standIn(`busy(${SLOW_MS}); done(sys('threaded'));`);
    const { ms, rootName } = await firstPageAfterReady(new ThreadedScanner({ entry }));
    expect(ms).toBeLessThan(1500);
    expect(rootName).toBe('threaded');
  });
});
