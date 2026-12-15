/**
 * Guards against lay overloading the computer: a memory ceiling, a lower priority while it reads the code,
 * and a limit on how many source files one scan reads.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { analyze } from '../src/analyze/index.js';
import { lowerPriority, memoryCeilingMb } from '../src/guards.js';
import { loadConfigDetailed } from '../src/system/runtime/config.js';
import { loadProject } from '../src/system/project.js';
import { scanScopeOf } from '../src/system/scan-scope.js';

const GB = 1024 ** 3;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-guards-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(tmp, 'p-'));
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

describe('memoryCeilingMb', () => {
  it('is half of this computer\'s memory', () => {
    expect(memoryCeilingMb({ env: {}, totalMemBytes: 16 * GB })).toBe(8192);
    expect(memoryCeilingMb({ env: {}, totalMemBytes: 64 * GB })).toBe(32768);
  });

  it('follows a container limit when it is lower', () => {
    expect(memoryCeilingMb({ env: {}, totalMemBytes: 16 * GB, constrainedMemBytes: 4 * GB })).toBe(2048);
    expect(memoryCeilingMb({ env: {}, totalMemBytes: 16 * GB, constrainedMemBytes: 0 })).toBe(8192); // 0: no limit
  });

  it('never goes below 1.5 GB, so a small computer can still scan a small project', () => {
    expect(memoryCeilingMb({ env: {}, totalMemBytes: 2 * GB })).toBe(1536);
  });

  it('is what LAY_MAX_MEMORY_MB says, when that is a number of at least 256', () => {
    expect(memoryCeilingMb({ env: { LAY_MAX_MEMORY_MB: '3000' }, totalMemBytes: 16 * GB })).toBe(3000);
    expect(memoryCeilingMb({ env: { LAY_MAX_MEMORY_MB: '64' }, totalMemBytes: 16 * GB })).toBe(256);
    expect(memoryCeilingMb({ env: { LAY_MAX_MEMORY_MB: 'lots' }, totalMemBytes: 16 * GB })).toBe(8192);
    expect(memoryCeilingMb({ env: { LAY_MAX_MEMORY_MB: '' }, totalMemBytes: 16 * GB })).toBe(8192);
  });
});

describe('lowerPriority', () => {
  it('asks the system for a below-normal priority for this process', () => {
    const calls: Array<[number, number]> = [];
    expect(lowerPriority({ env: {}, setPriority: (pid, priority) => void calls.push([pid, priority]) })).toBe(true);
    expect(calls).toEqual([[0, os.constants.priority.PRIORITY_BELOW_NORMAL]]);
  });

  it('leaves the priority alone when LAY_PRIORITY is normal', () => {
    let called = false;
    expect(lowerPriority({ env: { LAY_PRIORITY: 'normal' }, setPriority: () => void (called = true) })).toBe(false);
    expect(called).toBe(false);
  });

  it('carries on when the system refuses', () => {
    expect(
      lowerPriority({
        env: {},
        setPriority: () => {
          throw new Error('EACCES');
        },
      }),
    ).toBe(false);
  });
});

describe('the file limit', () => {
  const files = { 'package.json': '{ "name": "p" }', 'tsconfig.json': '{ "include": ["src"] }', 'src/a.ts': 'export const a = 1;\n', 'src/b.ts': 'export const b = 2;\n', 'src/c.ts': 'export const c = 3;\n' };

  it('stops a scan that has more source files than the limit, and says what to do', async () => {
    const root = project(files);
    await expect(analyze({ root, maxFiles: 2 })).rejects.toThrow(/3 source files, more than the 2 lay reads at once.*"include" or "exclude".*"maxFiles"/s);
  });

  it('reads a project that is within the limit, or when the limit is 0', async () => {
    const root = project(files);
    expect((await analyze({ root, maxFiles: 3 })).entities.filter((e) => e.kind === 'file')).toHaveLength(3);
    expect((await analyze({ root, maxFiles: 0 })).entities.filter((e) => e.kind === 'file')).toHaveLength(3);
  });

  it('has a default that a normal project is far below', async () => {
    const root = project(files);
    expect((await analyze({ root })).entities.filter((e) => e.kind === 'file')).toHaveLength(3);
  });

  it('is read from lay.config.json as "maxFiles"', () => {
    const root = project({ 'lay.config.json': '{ "maxFiles": 500 }' });
    expect(loadConfigDetailed(root).config.maxFiles).toBe(500);
    expect(loadProject({ root }).analyzeScope.maxFiles).toBe(500);
  });

  it('is dropped with a warning when it is not a whole number', () => {
    for (const bad of ['"many"', '-1', '2.5']) {
      const root = project({ 'lay.config.json': `{ "maxFiles": ${bad} }` });
      const loaded = loadConfigDetailed(root);
      expect(loaded.config.maxFiles).toBeUndefined();
      expect(loaded.warnings.join('\n')).toContain('maxFiles');
    }
  });

  it('does not ask for a new scan when it changes: a scan within the limit is the same scan', () => {
    expect(scanScopeOf({ maxFiles: 10 } as never)).toEqual(scanScopeOf({}));
  });
});
