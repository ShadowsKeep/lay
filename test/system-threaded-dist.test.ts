/**
 * The built `lay serve --watch` answers the first page straight after "serving ... at", even though its System
 * scan takes seconds: the scan runs on the thread dist/system/worker.js, not in the server's thread. Runs the
 * built program (npm run build; CI builds before it tests) with a project pack that blocks on purpose, and is
 * skipped where nothing is built.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SystemModel } from '../src/system/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '..', 'dist', 'cli.js');
const FIXTURE = path.resolve(HERE, 'fixtures', 'sample-app');
const TMP_BASE = process.env.LAY_TEST_TMP || os.tmpdir();
const BLOCK_MS = 4000;

let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(path.join(TMP_BASE, 'lay-system-dist-'));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));

describe.skipIf(!existsSync(CLI))('built lay serve --watch with a System scan that takes seconds', () => {
  it('answers the first page within 2 seconds of the ready line, and still delivers the scan', async () => {
    // the slow pack and its config live outside the project: lay reads the project and writes nothing into it
    mkdirSync(path.join(tmp, 'packs'), { recursive: true });
    writeFileSync(
      path.join(tmp, 'packs', 'slow.mjs'),
      `export default { name: 'slow', detect: () => true, extract() { const end = Date.now() + ${BLOCK_MS}; while (Date.now() < end); } };\n`,
    );
    writeFileSync(path.join(tmp, 'lay.config.json'), JSON.stringify({ packs: ['./packs'] }));

    const child: ChildProcessWithoutNullStreams = spawn(
      process.execPath,
      [CLI, 'serve', FIXTURE, '--watch', '--local-packs', '--port', '0', '--config', path.join(tmp, 'lay.config.json'), '--out', path.join(tmp, 'out')],
      { env: { ...process.env, LAY_NO_RESPAWN: '1', LAY_EXIT_WITH_PARENT: '1' } },
    );
    let log = '';
    try {
      const url = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no ready line in 50 s; output: ${log}`)), 50000);
        const onData = (buf: Buffer): void => {
          log += buf.toString();
          const m = /serving .* at (http:\/\/\S+)/.exec(log);
          if (m) {
            clearTimeout(timer);
            resolve(m[1]);
          }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.on('exit', (code) => reject(new Error(`exited with ${code} before it was ready; output: ${log}`)));
      });

      const started = performance.now();
      const page = await fetch(url + '/');
      await page.text();
      const ms = performance.now() - started;
      expect(page.status).toBe(200);
      expect(ms, `the first page took ${Math.round(ms)} ms; output: ${log}`).toBeLessThan(2000);

      // the scan is not lost: it arrives when the thread is done, and it ran the project's pack
      const system = (await (await fetch(url + '/api/system')).json()) as SystemModel;
      const slow = system.packs.find((p) => p.name === 'slow');
      expect(slow, log).toMatchObject({ applied: true });
      expect(slow?.error).toBeUndefined();
      expect(log).not.toMatch(/system scan failed/);
    } finally {
      child.stdin.end();
      const gone = child.exitCode !== null ? Promise.resolve() : new Promise<void>((resolve) => child.once('exit', () => resolve()));
      const killer = setTimeout(() => child.kill(), 10000);
      await gone.finally(() => clearTimeout(killer));
    }
  }, 120000);
});
