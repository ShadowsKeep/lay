/**
 * Files that import each other in one long line: the TypeScript compiler goes one level deeper for each, and the
 * stack of the main thread ends somewhere between 1,200 and 1,500. Runs the built program, because the thread with more room
 * is a file of the build (npm run build; CI builds before it tests), and is skipped where nothing is built.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
const FILES = 1500;

let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(path.join(process.env.LAY_TEST_TMP || os.tmpdir(), 'lay-chain-'));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));

describe.skipIf(!existsSync(CLI))('built lay scan', () => {
  it(`reads ${FILES} files that import each other in one line`, () => {
    const root = path.join(tmp, 'chain');
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(path.join(root, 'package.json'), '{"name":"chain"}');
    writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler', noLib: true, types: [] }, include: ['src'] }));
    for (let i = 0; i < FILES; i++) {
      const last = i === FILES - 1;
      writeFileSync(path.join(root, 'src', `f${i}.ts`), last ? `export const a${i} = 1;\n` : `import { a${i + 1} } from './f${i + 1}';\nexport const a${i} = a${i + 1};\n`);
    }
    const run = spawnSync(process.execPath, [CLI, 'scan', root, '--json', '--out', path.join(tmp, 'out')], { encoding: 'utf8', env: { ...process.env, LAY_NO_RESPAWN: '1' }, timeout: 80_000 });
    expect(run.stderr).not.toContain('lay: ');
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/"files": 1500\b/);
  }, 90_000);
});
